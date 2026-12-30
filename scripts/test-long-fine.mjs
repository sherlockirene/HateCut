// Run against a finished, automatically edited project. Only the temporary
// SQLite backup is writable. Do not print the transcript or the source path.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [source, cli = "src-tauri/target/debug/podcastctl"] = process.argv.slice(2);
assert(source && statSync(source).isFile(), "Specify a finished project");
const dir = mkdtempSync(join(tmpdir(), "hc-verify-"));
const path = join(dir, "verify.podedit");
const file = join(dir, "request.json");
const sql = query => execFileSync("sqlite3", [path, query]).toString().trim();
const run = (...args) => {
  const start = Date.now();
  const output = execFileSync(cli, ["--project", path, ...args], { timeout: 3600000, maxBuffer: 256e6 });
  console.log(args.slice(0,2).join(" "), Date.now() - start, "ms");
  return JSON.parse(output).result;
};
const input = (operation, value, ...args) => {
  writeFileSync(file, JSON.stringify(value));
  return run("document", operation, "--input", file, ...args);
};
const doc = () => run("timeline", "document");
const undo = revision => run("edit", "undo", "--base-revision", String(revision));
const records = () => sql("SELECT id,status,ifnull(error,'') FROM speech_chunks ORDER BY id");
const version = ({revision,change}) => ({baseRevision: revision,baseChange:change});
const key = w => [w.id,w.text,w.sourceStartFrame,w.sourceEndFrame,w.characterTimed];
function verifyKept(before, after) {
  const map = new Map(before.words.map(w => [w.id,key(w)]));
  assert(after.words.every(w => JSON.stringify(map.get(w.id)) === JSON.stringify(key(w))));
}
function quoteFor(words) {
  for (let i=0;i+14<words.length;i++) {
    const section=words.slice(i,i+14);
    if (section.every(w=>w.characterTimed && !w.partial && w.clipId===section[0].clipId)) {
      return { quote:section.map(w=>w.text).join("") };
    }
  }
  throw Error("No aligned sequence");
}
// Also exercise partially transcribed projects without dispatching new speech jobs.
// Run on a single backup so CLI builds see identical revisions, including
// historical occurrence ids. Never include source text in diagnostics.
function compareBuilds(baseline) {
  const read = executable => {
    const started = performance.now();
    const reply = execFileSync(executable, ["--project",path,"timeline","document"],
      { timeout: 180000, maxBuffer: 256e6, stdio: ["ignore","pipe","pipe"] });
    const elapsed = Math.round(performance.now() - started);
    return { value: JSON.parse(reply).result, elapsed };
  };
  function compare() {
    const old = read(baseline), current = read(cli);
    assert(old.value && current.value);
    for (const key of new Set([...Object.keys(old.value), ...Object.keys(current.value)])) {
      assert(JSON.stringify(old.value[key]) === JSON.stringify(current.value[key]), key + " differs");
    }
    console.log("正文对照 ms", old.elapsed, current.elapsed, "痕迹数", current.value.editTraces.length);
    return current.value;
  }
  let current = compare();
  const ids = (process.env.HATECUT_COMPARE_SNAPSHOTS ?? "").split(",").filter(Boolean);
  for (const id of ids) {
    assert(/^\d+$/.test(id));
    run("snapshot","restore","--id",id,"--base-revision",String(current.revision),
      "--base-change",String(current.change));
    current = compare();
  }
  assert.equal(sql("PRAGMA quick_check"),"ok");
}

function verifyHistory() {
  const before = doc(), initial = records();
  const point = run("snapshot","create","--text","验收起点");
  const at = quoteFor(before.words);
  function audio(state,name) {
    const out = join(dir,name+".wav");
    input("export",{...version(state),at},"--output",out);
    const bytes = readFileSync(out);
    assert(bytes.length>44);
    return bytes;
  }
  function same(state,expected) {
    // Avoid printing private text in assertion diffs.
    assert(state.revision>expected.revision);
    assert.equal(state.timeline.revision,state.revision);
    const content = d => JSON.stringify({...d.timeline,revision:undefined});
    assert(content(state)===content(expected),"timeline content changed");
    for (const key of ["words","editTraces","marks","smooth"]) {
      assert(JSON.stringify(state[key])===JSON.stringify(expected[key]),key+" changed");
    }
    assert(records()===initial,"speech records changed");
  }
  const sourceAudio = audio(before,"before");
  const request = {...version(before),operations:[{op:"delete",at,reason:"累积验收"}]};
  const {plan} = input("patch",request,"--brief");
  assert(plan);
  input("patch",request,"--apply-plan",plan);
  const cut = doc();
  assert(cut.words.length < before.words.length);
  verifyKept(before,cut);
  undo(cut.revision);
  const reverted = doc();
  same(reverted,before);
  run("edit","redo","--base-revision",String(reverted.revision));
  const replay = doc();
  same(replay,cut);
  const child = run("snapshot","create","--text","验收剪后");
  assert.equal(child.parentId,point.id);
  run("snapshot","restore","--id",String(point.id),"--base-revision",String(replay.revision),"--base-change",String(replay.change));
  const restored = doc();
  same(restored,before);
  assert(audio(restored,"restored").equals(sourceAudio));
  console.log("真实副本剪辑、撤销、重做、快照、选段音频通过",before.timeline.sampleCount,before.words.length);
}
try {
  const database = existsSync(source+"-wal") ? resolve(source) : pathToFileURL(source).href+"?immutable=1";
  execFileSync("sqlite3", ["-readonly", database, ".backup verify.podedit"], {cwd:dir});
  if (process.env.HATECUT_COMPARE_CLI) compareBuilds(process.env.HATECUT_COMPARE_CLI);
  else if (process.env.HATECUT_HISTORY_ONLY==="1") verifyHistory();
  else verifyFine();
} finally {
  rmSync(dir,{recursive:true,force:true});
}
function verifyFine() {
  const initial=records();
  let plan=run("speech","plan");
  const legacy=plan.phase==="legacy" && process.env.HATECUT_TEST_LEGACY==="1";
  if (legacy) {
    const before=doc();
    const {readiness}=input("suggestions",{op:"fine_status",check:true});
    assert(readiness.vadReady && readiness.enhancement);
    assert.deepEqual(readiness.jobs,run("speech","status"));
    assert.deepEqual(plan.jobs,readiness.jobs);
    assert.equal(records(),initial);
    const fine=input("suggestions",{op:"analyze",automatic:true,revision:before.revision,
      change:before.change,enhance:true,fillers:true,repeats:true,pauses:true,cleanup:"balanced"});
    assert.equal(fine.ticket,input("suggestions",{op:"fine_status"}).ticket);
    assert.equal(fine.enhancement,"active");
    assert.equal(records(),initial);
    verifyKept(before,doc());
    plan={phase:fine.phase,fine};
  }
  assert.equal(plan.phase,"done");
  assert(plan.fine.appliedCount>0);
  const a=doc();
  const report=plan.fine;
  assert.equal(report.outcome,"applied");
  assert.equal(Object.values(report.breakdown).reduce((sum,n)=>sum+n,0),report.appliedCount);
  for (const [kind,n] of Object.entries(report.breakdown)) {
    const frame=report.sampleFrames[kind];
    assert(n>0 && Number.isSafeInteger(frame) && frame>=0 && frame<=a.timeline.sampleCount);
  }
  const at=quoteFor(a.words);
  const change={...version(a),operations:[{op:"delete",at,reason:"自动化粗剪验收"}]};
  const preview=input("patch",change,"--brief");
  assert(preview.plan);
  input("patch",change,"--apply-plan",preview.plan);
  const cut=doc();
  assert(cut.words.length<a.words.length && cut.timeline.sampleCount<a.timeline.sampleCount);
  assert(cut.editTraces.length>=a.editTraces.length);
  verifyKept(a,cut);
  undo(cut.revision);
  const restored=doc();
  assert.deepEqual(restored.words,a.words);
  assert.deepEqual(restored.editTraces,a.editTraces);
  const excerpt=join(dir,"excerpt.wav");
  input("export",{...version(restored),at},"--output",excerpt);
  assert(statSync(excerpt).size>44);
  const trace=restored.editTraces.find(t=>t.text==="呃" && t.canRestore && t.deleteId);
  assert(trace,"Expected at least one restorable hesitation");
  writeFileSync(file, JSON.stringify({op:"restore_delete",deleteId:trace.deleteId}));
  run("timeline","edit","--base-revision",String(restored.revision),"--input",file);
  const b=doc();
  const old=new Set(a.words.map(w=>w.id));
  const recovered=b.words.filter(w=>!old.has(w.id));
  assert(recovered.length);
  const repeat=input("suggestions",{op:"fine",revision:b.revision,change:b.change,cleanup:"balanced",
    enhance:true,fillers:true,repeats:true,pauses:true});
  const c=doc();
  verifyKept(b,c);
  assert(recovered.every(w=>c.words.some(u=>u.id===w.id)));
  assert.equal(repeat.enhancement,"active");
  if(repeat.appliedCount) {
    undo(c.revision);
    const rollback=doc();
    assert.deepEqual(rollback.words,b.words);
    assert.deepEqual(rollback.editTraces,b.editTraces);
  }
  assert.equal(records(),initial);
  const snapshot=run("snapshot","list").find(v=>v.name==="自动精剪前" && v.revision<a.revision);
  assert(snapshot);
  const current=doc();
  const args=["snapshot","restore","--id",String(snapshot.id),"--base-revision",String(current.revision),"--base-change"];
  assert.throws(()=>run(...args,String(current.change+1)));
  assert.deepEqual(doc().words,current.words);
  run(...args,String(current.change));
  const original=doc();
  assert(original.timeline.sampleCount>a.timeline.sampleCount);
  verifyKept(original,a);
  assert.equal(input("suggestions",{op:"fine_status"}).phase,"idle");
  if (legacy) {
    // Replay identical input via the current endpoint, not the legacy alias.
    const replay=input("suggestions",{op:"fine",revision:original.revision,change:original.change,
      enhance:true,fillers:true,repeats:true,pauses:true,cleanup:"balanced"});
    assert.equal(replay.appliedCount,plan.fine.appliedCount);
    assert.equal(replay.savedMs,plan.fine.savedMs);
    assert.equal(replay.enhancement,"active");
    assert.equal(replay.modelInferences,0);
    assert(replay.modelCacheHits>0);
    const compared=doc();
    assert.deepEqual(compared.words.map(key),a.words.map(key));
    assert.equal(compared.timeline.sampleCount,a.timeline.sampleCount);
    console.log("相同输入回放",replay.modelCacheHits,"次模型缓存命中");
  }
  console.log(JSON.stringify({initial:plan.fine,repeat,original:original.words.length,
    kept:a.words.length,frames:a.timeline.sampleCount,restored:recovered.length,traces:a.editTraces.length}));
}
