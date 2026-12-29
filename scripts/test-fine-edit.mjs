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
    host=spawn(cli,["--project",project,"remote","serve"],{timeout:90000});
    const [line]=await once(createInterface({input:host.stdout}),"line",{signal:AbortSignal.timeout(8000)});
    const {chromium}=await import(process.env.HATECUT_BROWSER_DRIVER);
    const browser=await chromium.launch({channel:"chrome",headless:true});
    try {
      const page=await browser.newPage({viewport:{width:375,height:740},isMobile:true,hasTouch:true});
      page.setDefaultTimeout(10000);
      await page.goto(JSON.parse(line).result.url);
      await page.locator(".project-name").first().tap();
      await page.getByRole("button",{name:"剪辑建议",exact:true}).tap();
      await page.locator(".fine-edit summary").tap();
      const model=page.getByLabel("模型辅助识别口癖");
      assert(!(await model.isChecked()));
      await model.check();
      const cleanup=page.getByLabel("口语清理强度");
      assert.equal(await cleanup.inputValue(),"balanced");
      assert(await page.getByLabel("语气词与口癖").isChecked());
      assert(await page.getByLabel("结巴与重录").isChecked());
      await cleanup.selectOption("conservative");
      assert(await model.isDisabled());
      await cleanup.selectOption("aggressive");
      const style=page.getByLabel("精剪风格");
      const start=page.getByRole("button",{name:"开始分析"});
      await page.getByRole("button",{name:"一键精剪",exact:true}).tap();
      await page.getByText(/未启用原生语音检测/).waitFor();
      await page.getByText(/口癖模型不可用/).waitFor();
      assert.deepEqual(version(),initial);
      await style.selectOption("custom");
      await page.locator(".fine-edit input[type=number]").first().fill("200");
      assert(await start.isDisabled());
      await style.selectOption("natural");
      assert.equal(await cleanup.inputValue(),"aggressive");
      await start.tap();
      await page.locator(".suggestion-center article").nth(2).waitFor();
      assert.equal(list().items.length,3);
      await page.getByLabel("筛选建议").selectOption("pause");
      await page.locator(".suggestion-center article").getByRole("button",{name:"试剪",exact:true}).tap();
      await page.getByText(/缩短 2.30 秒/).waitFor();
      await page.getByRole("button",{name:"返回",exact:true}).last().tap();
      assert(await page.locator(".suggestion-center").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert(await start.isVisible());
      await page.getByLabel("剪口平滑",{exact:true}).tap();
      await page.waitForFunction(()=>document.querySelector(".fine-edit input[name=smooth]")?.checked);
      assert.equal(list().smooth,true);
      console.log("手机精剪、自定义参数、停顿试剪和平滑开关通过");
    } finally {await browser.close();}
  }else{
  const baseline=run("timeline","document");
  act({...scan,cleanup:"balanced"});
  const fallback=act({...scan,enhance:true});
  assert.equal(fallback.enhancement,"unavailable");
  const safe=act({...scan,automatic:true});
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
