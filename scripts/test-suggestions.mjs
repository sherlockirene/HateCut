import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const dir = mkdtempSync(join(tmpdir(), "hc-suggestions-"));
const cli = process.argv[2] ?? "src-tauri/target/debug/podcastctl";
const project = join(dir, "review.podedit");
const path = join(dir, "request.json");
const run = (...args) => JSON.parse(execFileSync(cli, ["--project", project, ...args], { timeout: 20000 })).result;
function review(body, ...flags) {
  writeFileSync(path, JSON.stringify(body));
  return run("document", "suggestions", "--input", path, ...flags);
}
let host;
try {
  const input = join(dir, "tone.wav");
  const subtitle = join(dir, "tone.srt");
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=12", input]);
  writeFileSync(subtitle, [..."甲乙丙丁戊"].map((c,i) =>
    (i+1) + "\n00:00:0" + (2*i) + ",000 --> 00:00:0" + (2*i+1) + ",000\n" + c).join("\n\n")+"\n");
  writeFileSync(path, JSON.stringify([{input, subtitle}]));
  run("project","create");
  run("project","ingest","--apply","--no-speech","--input",path);
  const list = () => review({op:"list"});
  const {revision, change} = list();
  const submit = {op:"submit", revision, change, batch:"fine-1-2-abc", items:[..."甲乙丙丁乙"].map(quote =>
    ({kind:"filler",operation:{op:"delete",at:{quote},reason:"测试建议"}}))};
  assert.throws(()=>review({...submit,items:[{...submit.items[0],tail:[480,"forged"]}]}));
  assert.equal(list().items.length,0);
  // CLI-only SQLite fixture. The Windows smoke job does not require sqlite3.
  const legacy = process.env.HATECUT_TEST_LEGACY === "1";
  const sql = query => execFileSync("sqlite3",[project,query],{encoding:"utf8"}).trim();
  if (legacy) {
    sql("CREATE TABLE edit_suggestions(id INTEGER PRIMARY KEY,batch TEXT NOT NULL,anchor BLOB NOT NULL,item TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,change_no INTEGER NOT NULL,original TEXT NOT NULL)");
    assert.equal(list().items.length,0);
  }
  review(submit);
  review(submit);
  const rows = list().items;
  assert.equal(review({op:"list",external:true}).items.length,5);
  assert.equal(rows.length,5);
  if (legacy) {
    assert.equal(sql("SELECT count(*) FROM edit_suggestions WHERE generated=0"),"5");
    sql("UPDATE edit_suggestions SET generated=NULL WHERE id=1");
    assert.equal(review({op:"list",external:true}).items.length,4);
    assert.equal(list().items.length,5);
    sql("UPDATE edit_suggestions SET generated=0 WHERE id=1");
  }
  const ids = rows.map(r=>r.id);
  assert.equal(review({op:"preview",revision,change,ids:[ids[0]]},"--output",join(dir,"ab")).changes.length,1);
  host=spawn(cli,["--project",project,"remote","serve"],{timeout:90000});
  const [line]=await once(createInterface({input:host.stdout}),"line",{signal:AbortSignal.timeout(8000)});
  const url = JSON.parse(line).result.url;
  if (process.env.HATECUT_BROWSER_DRIVER) {
    await mobile(url);
  } else {
  const {origin,hash}=new URL(url);
  let key=hash.slice(1);
  const send=(route,body,client="first")=>fetch(origin+"/"+route,{method:"POST",headers:{"x-hatecut":key,"x-client":client,"content-type":"application/json"},body:JSON.stringify(body)});
  key=await (await send("pair",{})).text();
  const remote=async body=>(await send("suggestions",body)).json();
  assert.equal((await send("suggestions",submit)).status,400);
  assert.deepEqual(await remote({op:"list"}),list());
  const preview={op:"preview",revision,change,ids:[ids[0]]};
  const {plan}=await remote(preview);
  for (const edited of [false,true]) {
    const audio=await send("suggestion-audio",{input:preview,edited});
    assert.equal(Buffer.from(await audio.arrayBuffer()).subarray(0,4).toString(),"RIFF");
  }
  const apply={...preview,op:"apply",plan};
  await send("lease","take","second");
  assert.equal((await send("suggestions",{op:"fine",revision,change,fillers:true})).status,423);
  assert.equal((await remote({op:"fine_status"})).phase,"idle");
  assert.equal((await send("suggestions",apply)).status,423);
  await send("lease","take");
  assert.equal((await send("suggestions",{...apply,ids:[ids[1]]})).status,409);
  assert.equal((await send("suggestions",apply)).status,200);
  // Lost response. A reconnect must recover the actual receipt, never apply twice.
  assert.equal((await send("suggestions",apply)).status,409);
  const next=await remote({op:"list"});
  assert.equal(next.items[0].status,"accepted");
  assert.equal(next.items[1].relocated,true);
  assert.equal(next.items[1].status,"pending");
  const batch={op:"preview",revision:next.revision,change:next.change,ids:[ids[1],ids[2]]};
  assert.equal((await send("suggestions",{...batch,ids:[ids[1],ids[4]]})).status,409);
  assert.deepEqual(list(),next);
  const checked=review(batch);
  const accepted=review({...batch,op:"apply",plan:checked.plan});
  assert.equal(run("snapshot","list").filter(s=>s.name==="应用剪辑建议前").length,2);
  const after=list();
  assert.deepEqual(after.items.map(r=>r.status),["accepted","accepted","accepted","pending","stale"]);
  const ignore={op:"dismiss",revision:accepted.revision,change:accepted.change,ids:ids.slice(3)};
  const race=await Promise.all([send("suggestions",ignore),send("suggestions",ignore)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.equal(list().items.filter(r=>r.status==="dismissed").length,2);
  assert.equal((await send("edit",{op:"undo",revision:accepted.revision,operationId:crypto.randomUUID()})).status,200);
  assert.equal(run("timeline","document").words.map(w=>w.text).join(""),"乙丙丁戊");
  const restored=list();
  review({op:"submit",revision:restored.revision,change:restored.change,batch:"guard",items:[
    {kind:"omit_candidate",operation:{op:"delete",at:{quote:"戊"},reason:"模拟过期建议"}}
  ]});
  writeFileSync(path,JSON.stringify({baseRevision:restored.revision,baseChange:restored.change,
    operations:[{op:"add_mark",kind:"keep",at:{quote:"戊"},note:"不可删"}]}));
  run("document","organize","--input",path);
  const protectedList=list();
  assert.equal(protectedList.items.at(-1).status,"stale");
  assert.equal((await send("suggestions",{op:"preview",revision:protectedList.revision,change:protectedList.change,
    ids:[protectedList.items.at(-1).id]})).status,409);
  const latest=()=>{ const {revision,change}=list(); return {revision,change}; };
  const paragraph=run("document","read").paragraphs.find(p=>p.text.includes("丙")).ref;
  assert(paragraph);
  review({op:"submit",...latest(),batch:"scope",items:[
    {kind:"repeated_start",operation:{op:"delete",at:{paragraph,quote:"丙"}}},
    {kind:"compress",operation:{op:"replace",at:{quote:"乙丙"},target:"乙",reason:"保留乙"}},
    {kind:"needs_review",operation:{op:"move",at:{quote:"丁"},before:{quote:"乙"},reason:"把丁放前面"}}
  ]});
  const more=list().items.slice(-3);
  for(const row of more) {
    const p=review({op:"preview",...latest(),ids:[row.id]});
    assert(p.plan && p.changes.length===1);
  }
  const beforeSplit=latest();
  writeFileSync(path,JSON.stringify({baseRevision:beforeSplit.revision,baseChange:beforeSplit.change,
    operations:[{op:"split_paragraph",at:{quote:"丙"}}]}));
  run("document","organize","--input",path);
  assert.equal(list().items.at(-3).relocated,true);
  assert(review({op:"preview",...latest(),ids:[more[0].id]}).plan);
  console.log("建议提交去重、试听、租约、断线重读、版本重定位、冲突回滚、批量撤销通过");
  }
} finally {
  if(host&&host.exitCode===null){host.kill();await once(host,"exit");}
  rmSync(dir,{recursive:true,force:true});
}

async function mobile(url) {
  const { chromium } = await import(process.env.HATECUT_BROWSER_DRIVER);
  const browser = await chromium.launch({channel:"chrome",headless:true});
  try {
    const page = await browser.newPage({viewport:{width:375,height:740},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(9000);
    await page.goto(url);
    await page.locator(".project-name").first().tap();
    const button = (name, parent = page) => parent.getByRole("button",{name,exact:true});
    await button("自动精剪").tap();
    await button("核对外部建议").tap();
    const dialog = page.getByRole("dialog",{name:"核对外部建议"});
    const rows = dialog.locator("article");
    await rows.nth(4).waitFor();
    for (const [width,height] of [[375,740],[740,375],[1200,800]]) {
      await page.setViewportSize({width,height});
      for (const dark of [true,false]) {
        await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
        assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
          el.getBoundingClientRect().bottom<=innerHeight && getComputedStyle(el).backgroundColor!==getComputedStyle(el).color));
      }
    }
    await page.setViewportSize({width:375,height:740});
    for (const name of ["听原音","听试剪"]) {
      const response = page.waitForResponse(r=>r.url().endsWith("/suggestion-audio"));
      await button(name,rows.first()).tap();
      assert.equal((await response).status(),200);
      await button("停止",rows.first()).tap();
    }
    await rows.first().getByRole("checkbox").check();
    await rows.nth(2).getByRole("checkbox").check();
    await button("试剪所选（2）").tap();
    await button("确认应用").waitFor();
    assert.deepEqual(await rows.locator("strong").allTextContents(),["甲","丙"]);
    await page.route("**/suggestions",async route=>{
      if(route.request().postDataJSON().op==="apply"){
        const res=await route.fetch();
        assert.equal(res.status(),200);
        return route.abort("connectionreset");
      }
      return route.continue();
    });
    await button("确认应用").tap();
    await page.waitForFunction(()=>document.querySelectorAll(".suggestion-center article").length===3);
    await button("处理记录").tap();
    assert.equal(await rows.count(),2);
    await page.context().setOffline(true);
    await button("刷新建议").tap();
    await dialog.getByText(/暂时无法读取/).waitFor();
    await page.context().setOffline(false);
    await dialog.getByText(/暂时无法读取/).waitFor({state:"hidden"});
    await button("关闭建议").tap();
    await dialog.waitFor({state:"hidden"});
    assert.equal(run("timeline","document").words.map(w=>w.text).join(""),"乙丁戊");
    console.log("窄屏、横屏、宽屏、对比试听、批量应用丢回执和离线恢复通过");
  } finally { await browser.close(); }
}
