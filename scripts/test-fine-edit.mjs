import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {once} from "node:events";
import {createInterface} from "node:readline";
const cli=process.argv[2]??"src-tauri/target/debug/podcastctl";
const dir=mkdtempSync(join(tmpdir(),"hc-fine-"));
const project=join(dir,"a.podedit");
const run=(...args)=>JSON.parse(execFileSync(cli,["--project",project,...args],{timeout:30000})).result;
const file=join(dir,"input.json");
const list=()=>run("document","suggestions");
const act=(input,...args)=>{
  writeFileSync(file,JSON.stringify(input));
  return run("document","suggestions","--input",file,...args);
};
const version=()=>{const {revision,change}=list();return {revision,change};};
let host;
try {
  const input=join(dir,"test.wav"), subtitle=join(dir,"a.srt");
  execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","sine=frequency=421:duration=12:sample_rate=48000","-af","volume=0:enable='between(t,2,5)'",input]);
  const units=[["我",0,.5],["我",.5,1],["觉得",1,2],["今天",5,6],["呃",6,6.5],["很好",6.5,7],["结束",10,11]];
  const stamp=n=>new Date(n*1000).toISOString().slice(11,23).replace(".",",");
  writeFileSync(subtitle,units.map(([text,a,b],i)=>[i+1,stamp(a)+" --> "+stamp(b),text].join("\n")).join("\n\n")+"\n");
  if(process.env.HATECUT_TEST_ADJACENT){
    const sample="他呃我我觉得她呃喜欢他我我说话";
    writeFileSync(subtitle,[...sample].map((text,i)=>[i+1,stamp(i*.4)+" --> "+stamp((i+1)*.4),text].join("\n")).join("\n\n")+"\n");
  }
  writeFileSync(file,JSON.stringify([{input,subtitle}]));
  run("project","create");
  run("project","ingest","--apply","--no-speech","--input",file);
  const initial=version();
  assert.equal(act({op:"fine_status"}).phase,"idle");
  const scan={op:"analyze",...initial,style:"natural"};
  if(process.env.HATECUT_TEST_ADJACENT){
    act(scan);
    const rows=list().items.filter(i=>i.kind!=="pause").sort((a,b)=>b.frame-a.frame);
    assert.equal(rows.length,4);
    const batch={...initial,ids:rows.map(i=>i.id)};
    const preview=act({...batch,op:"preview"});
    act({...batch,op:"apply",plan:preview.plan});
    assert.equal(run("timeline","document").words.map(w=>w.text).join(""),"他我觉得她喜欢他我说话");
    console.log("相邻语气词、重复字与上下文重定位通过");
  }else if(process.env.HATECUT_BROWSER_DRIVER){
    for(let i=1;i<=16;i++) run("snapshot","create","--text",i===16?"自动精剪前 · 访谈初剪":i===15?"补录备份".repeat(23):"访谈 · 第 "+i+" 版");
    // This scenario verifies a host missing its VAD component even on a developer Mac.
    host=spawn(cli,["--project",project,"remote","serve"],{
      timeout:90000,env:{...process.env,HOME:dir,USERPROFILE:dir},
    });
    const [line]=await once(createInterface({input:host.stdout}),"line",{signal:AbortSignal.timeout(8000)});
    const {chromium}=await import(process.env.HATECUT_BROWSER_DRIVER);
    const browser=await chromium.launch({channel:"chrome",headless:true});
    try {
      const page=await browser.newPage({viewport:{width:375,height:740},isMobile:true,hasTouch:true});
      page.setDefaultTimeout(10000);
      await page.goto(JSON.parse(line).result.url);
      await page.locator(".project-name").first().tap();
      const versions=page.locator(".project-snapshots-panel");
      await page.getByRole("button",{name:"工程版本",exact:true}).tap();
      const card=id=>versions.locator('[data-version="'+id+'"]');
      await card(0).waitFor();
      assert.equal(await card(0).getAttribute("data-parent"),"16");
      assert.equal(await versions.locator('[data-kind="fold"]').count(),1);
      const stage=versions.locator(".version-stage");
      const wheel=async (ctrlKey,deltaY)=>stage.evaluate((el,args)=>{
        const box=el.getBoundingClientRect();
        el.dispatchEvent(new WheelEvent("wheel",{...args,bubbles:true,cancelable:true,
          clientX:box.x+100,clientY:box.y+100}));
        return new DOMMatrix(getComputedStyle(el.firstElementChild).transform).a;
      },{ctrlKey,deltaY});
      const plain=await wheel(false,-20);
      const baseline=await wheel(false,20);
      assert(Math.abs(plain-baseline-.02)<.001);
      assert(Math.abs(await wheel(true,-20)-baseline-.04)<.001);
      assert(Math.abs(await wheel(true,20)-baseline)<.001);
      // Emulate WebKit's scale events on fine and coarse pointers separately.
      const gesture=async fine=>stage.evaluate((el,fine)=>{
        const original=window.matchMedia;
        const send=(type,scale)=>el.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),{scale}));
        try {
          window.matchMedia=q=>q==="(pointer: fine)"?{matches:fine}:original(q);
          send("gesturestart",1);
          send("gesturechange",1.05);
          send("gestureend",1.05);
          return new DOMMatrix(getComputedStyle(el.firstElementChild).transform).a;
        } finally {window.matchMedia=original;}
      },fine);
      assert(Math.abs(await gesture(false)-baseline)<.001);
      assert(Math.abs(await gesture(true)-baseline-.1)<.001);
      await versions.getByLabel("适应画布").tap();
      await page.waitForFunction(()=>{
        const box=document.querySelector(".version-canvas").getBoundingClientRect();
        return [...document.querySelectorAll(".map-card")].every(el=>{
          const card=el.getBoundingClientRect();
          return card.x>=box.x-1 && card.right<=box.right+1 && card.y>=box.y-1 && card.bottom<=box.bottom+1;
        });
      });
      await versions.getByText("展开全部",{exact:true}).tap();
      assert.equal(await versions.locator(".map-card").count(),17);
      await versions.getByText("收起",{exact:true}).tap();
      await versions.getByLabel("搜索快照").fill("#8");
      await card(8).tap();
      await versions.locator(".map-detail").waitFor();
      await versions.getByLabel("搜索快照").fill("#9");
      assert.equal(await versions.locator(".map-detail").count(),0);
      await card(9).tap();
      await page.setViewportSize({width:375,height:740});
      await versions.getByLabel("关闭版本详情").tap();
      await versions.getByLabel("搜索快照").fill("");
      assert.equal(await versions.getByText("时间列表").count(),0);
      await versions.getByText("展开全部",{exact:true}).tap();
      await versions.getByLabel("搜索快照").fill("#16");
      await card(16).tap();
      assert.equal(await versions.locator('[data-kind="saved"]').count(),16);
      await versions.locator(".map-detail").getByText(/保存于/).waitFor();
      for(const width of [320,375,1100]){
        await page.setViewportSize({width,height:740});
        await page.emulateMedia({colorScheme:width===375?"dark":"light"});
        assert(await versions.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
          el.getBoundingClientRect().bottom<=innerHeight &&
          [...el.querySelectorAll(".map-detail, .map-card")].every(row=>row.scrollWidth<=row.clientWidth+1)));
        if(process.env.HATECUT_SNAPSHOT_PREVIEW) await versions.screenshot({path:join(process.env.HATECUT_SNAPSHOT_PREVIEW,width+".png")});
      }
      await page.setViewportSize({width:375,height:740});
      await versions.getByLabel("关闭版本详情").tap();
      await versions.getByLabel("搜索快照").fill("#15");
      await card(15).tap();
      await versions.getByRole("button",{name:"重命名"}).tap();
      await versions.getByLabel("新的快照名称").fill("保留原音");
      await versions.getByRole("button",{name:"保存",exact:true}).tap();
      await versions.getByText("保留原音",{exact:true}).waitFor();
      await versions.getByRole("button",{name:"关闭版本管理"}).tap();
      const calls=[];
      page.on("request",req=>{if(req.url().endsWith("/suggestions"))calls.push(req.postDataJSON().op)});
      const open=()=>page.getByRole("button",{name:"自动精剪",exact:true}).tap();
      await open();
      await page.getByText("调整设置",{exact:true}).tap();
      const model=page.getByLabel("模型辅助识别口癖");
      assert(!(await model.isChecked()));
      await model.check();
      const cleanup=page.getByRole("group",{name:"口语清理强度"});
      assert.equal(await cleanup.locator("[aria-pressed=true]").textContent(),"均衡");
      assert(await page.getByLabel("语气词与口癖").isChecked());
      assert(await page.getByLabel("结巴与重录").isChecked());
      await cleanup.getByText("保守").tap();
      assert(await model.isDisabled());
      await cleanup.getByText("积极").tap();
      const style=page.getByLabel("精剪风格");
      const start=page.getByRole("button",{name:"开始精剪"});
      await page.getByText(/未启用原生语音检测/).waitFor();
      assert(await start.isDisabled());
      assert(!calls.includes("fine"));
      assert(!calls.includes("list"));
      await page.getByRole("button",{name:"重新检查"}).tap();
      await page.getByText(/未启用原生语音检测/).waitFor();
      assert.deepEqual(version(),initial);
      await style.selectOption("custom");
      await page.locator(".fine-edit input[type=number]").first().fill("200");
      assert(await start.isDisabled());
      await style.selectOption("natural");
      assert.equal(await cleanup.locator("[aria-pressed=true]").textContent(),"积极");
      assert(await start.isVisible());
      assert.equal(list().items.length,0);
      assert(!calls.includes("list"));
      await page.getByText("工程音频",{exact:true}).tap();
      await page.getByLabel("剪口平滑",{exact:true}).tap();
      await page.waitForFunction(()=>document.querySelector(".direct-fine input[name=smooth]")?.checked);
      assert.equal(list().smooth,true);
      let running=true;
      await page.route("**/suggestions", async route=>{
        const op=route.request().postDataJSON().op;
        const status={ticket:"sample",phase:running?"scan":"stopped",total:1000,processed:460,count:12};
        if(op==="fine_status") return route.fulfill({json:status});
        if(op==="fine_stop"){running=false;return route.fulfill({json:{...status,phase:"stopped"}})}
        return route.continue();
      });
      await page.getByRole("button",{name:"关闭精剪"}).tap();
      await open();
      await page.getByText(/已找到 12 处/).waitFor();
      await page.getByRole("button",{name:"收起到状态栏"}).tap();
      await page.locator(".editor-status .fine-status").filter({hasText:"46%"}).tap();
      for(const width of [320,390,1024]) {
        await page.setViewportSize({width,height:720});
        for(const dark of [true,false]){
          await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
          assert(await page.locator(".direct-fine").evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().bottom<=innerHeight));
        }
      }
      await page.getByRole("button",{name:"停止精剪"}).tap();
      await page.getByText(/已停止，音频未改变/).waitFor();
      assert(!calls.includes("list"));
      await page.getByRole("button",{name:"关闭精剪"}).tap();
      await page.unroute("**/suggestions");
      await page.getByRole("button",{name:"工程版本",exact:true}).tap();
      await versions.getByLabel("搜索快照").fill("#15");
      await card(15).tap();
      await versions.getByRole("button",{name:"恢复",exact:true}).tap();
      assert.match(await page.getByRole("alertdialog").innerText(), /#15[\s\S]*当前工作区/);
      await page.getByRole("button",{name:"恢复快照",exact:true}).tap();
      await versions.locator("[data-active=true]").filter({hasText:"保留原音"}).waitFor();
      assert.equal(list().smooth,false);
      await versions.getByLabel("快照名称",{exact:true}).fill("新分支");
      await versions.getByRole("button",{name:"保存快照",exact:true}).tap();
      await versions.getByText("新分支",{exact:true}).waitFor();
      assert.equal(await versions.locator('.map-card[data-parent="15"]').count(),2);
      await versions.getByText("展开全部",{exact:true}).tap();
      await versions.getByLabel("搜索快照").fill("#18");
      await card(18).tap();
      await versions.locator("[data-related=true]").first().waitFor();
      assert.equal(await versions.locator("[data-related=true]").count(),16);
      for(const width of [375,1100]){
        await page.setViewportSize({width,height:740});
        await page.emulateMedia({colorScheme:width===375?"dark":"light"});
        if(process.env.HATECUT_SNAPSHOT_PREVIEW) await versions.screenshot({path:join(process.env.HATECUT_SNAPSHOT_PREVIEW,"branch-"+width+".png")});
      }
      await page.setViewportSize({width:375,height:740});
      await versions.getByRole("button",{name:"当前分支"}).tap();
      assert.equal(await versions.getByText("自动精剪前 · 访谈初剪",{exact:true}).count(),0);
      assert.equal(await versions.getByText("保留原音",{exact:true}).count(),1);
      await versions.locator(".map-detail").waitFor();
      await versions.getByRole("button",{name:"删除",exact:true}).tap();
      await page.getByRole("button",{name:"删除快照",exact:true}).tap();
      await versions.getByText("新分支",{exact:true}).waitFor({state:"detached"});
      assert(!run("snapshot","list").some(item=>item.name==="新分支"));
      console.log("手机直剪、零列表请求、自定义参数、平滑开关、版本搜索、恢复、分支和删除通过");
    } finally {await browser.close();}
  }else{
  const direct=act({...scan,op:"fine",fillers:true,repeats:true});
  assert.equal(direct.appliedCount,0);
  assert.equal(direct.vadReady,false);
  assert.equal(direct.outcome,"unavailable");
  assert.equal(act({op:"fine_status",check:true}).readiness.vadReady,false);
  for(const key of ["modelCacheHits","modelInferences","candidateCount","skippedTrack","skippedTiming","skippedRestored","untimedCount"]) {
    assert(Number.isSafeInteger(direct[key]) && direct[key]>=0,key);
  }
  assert.equal(act({op:"fine_status"}).phase,"done");
  assert.equal(list().items.length,0);
  assert.deepEqual(initial,version());
  const baseline=run("timeline","document");
  act({...scan,fillers:false,repeats:false,pauses:false});
  assert.equal(list().items.filter(row=>row.status==="pending").length,0);
  assert.equal(list().items.length,0);
  act({...scan,cleanup:"balanced"});
  const fallback=act({...scan,enhance:true});
  assert.equal(fallback.enhancement,"unavailable");
  const safe=act({...scan,automatic:true});
  assert.equal(safe.phase,"done");
  assert.equal(safe.ticket,act({op:"fine_status"}).ticket);
  assert.equal(safe.appliedCount,0);
  assert.equal(safe.vadReady,false);
  assert.deepEqual(run("timeline","document").words,baseline.words);
  act(scan);
  act(scan);
  assert.deepEqual(version(),initial);
  const {items}=list();
  assert.deepEqual(items.map(i=>i.kind).sort(),["filler","pause","repeated_start"]);
  act({...scan,style:"compact"});
  assert.equal(list().items.filter(i=>i.kind==="pause").length,1);
  assert.equal(list().items.find(i=>i.kind==="pause").operation.keep,450*48);
  act({...scan,style:"custom",minMs:1200,keepMs:600});
  assert.equal(list().items.find(i=>i.kind==="pause").operation.keep,600*48);
  act(scan);
  const pause=list().items.find(i=>i.kind==="pause");
  const batch={...initial,ids:[pause.id]};
  const preview=act({...batch,op:"preview"});
  assert.equal(preview.beforeMs-preview.afterMs,2300);
  act({...batch,op:"apply",plan:preview.plan});
  const doc=()=>run("timeline","document");
  assert.equal(doc().words.map(w=>w.text).join(""),"我我觉得今天呃很好结束");
  assert.equal(doc().timeline.sampleCount,9700*48);
  const left=list().items.filter(i=>i.status==="pending");
  const edit={...version(),ids:left.map(i=>i.id)};
  const checked=act({...edit,op:"preview"});
  act({...edit,op:"apply",plan:checked.plan});
  assert.equal(doc().words.map(w=>w.text).join(""),"我觉得今天很好结束");
  const wav=name=>{
    const output=join(dir,name+".wav");
    run("timeline","export","--base-revision",String(version().revision),"--output",output);
    return readFileSync(output);
  };
  const before=wav("raw");
  const original=doc();
  assert.equal(list().smooth,false);
  act({...version(),op:"smooth",enabled:true});
  assert.equal(list().smooth,true);
  assert.deepEqual(doc().words,original.words);
  assert.equal(doc().timeline.sampleCount,original.timeline.sampleCount);
  const after=wav("smooth");
  assert.equal(before.length,after.length);
  assert.notDeepEqual(before,after);
  assert.notEqual(original.audioRevision,doc().audioRevision);
  act({...version(),op:"smooth",enabled:false});
  assert.deepEqual(before,wav("reverted"));
  console.log("停顿与有声间隔、起句、口语、对齐、开关前后导出通过");
  }
}finally{
  if(host&&host.exitCode===null){host.kill();await once(host,"exit");}
  rmSync(dir,{recursive:true,force:true});
}
