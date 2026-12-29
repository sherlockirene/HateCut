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
  const submit = {op:"submit", revision, change, batch:"first", items:[..."甲乙丙丁乙"].map(quote =>
    ({kind:"filler",operation:{op:"delete",at:{quote},reason:"测试建议"}}))};
  review(submit);
  review(submit);
  const rows = list().items;
  assert.equal(rows.length,5);
  const ids = rows.map(r=>r.id);
  assert.equal(review({op:"preview",revision,change,ids:[ids[0]]},"--output",join(dir,"ab")).changes.length,1);
  host=spawn(cli,["--project",project,"remote","serve"],{timeout:90000});
  const [line]=await once(createInterface({input:host.stdout}),"line",{signal:AbortSignal.timeout(8000)});
  const {origin,hash}=new URL(JSON.parse(line).result.url);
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
  const after=list();
  assert.deepEqual(after.items.map(r=>r.status),["accepted","accepted","accepted","pending","stale"]);
  const ignore={op:"dismiss",revision:accepted.revision,change:accepted.change,ids:ids.slice(3)};
  const race=await Promise.all([send("suggestions",ignore),send("suggestions",ignore)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.equal(list().items.filter(r=>r.status==="dismissed").length,2);
  assert.equal((await send("edit",{op:"undo",revision:accepted.revision,operationId:crypto.randomUUID()})).status,200);
  assert.equal(run("timeline","document").words.map(w=>w.text).join(""),"乙丙丁戊");
  console.log("建议提交去重、试听、租约、断线重读、版本重定位、冲突回滚、批量撤销通过");
} finally {
  if(host&&host.exitCode===null){host.kill();await once(host,"exit");}
  rmSync(dir,{recursive:true,force:true});
}
