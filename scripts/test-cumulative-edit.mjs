// Deterministic, independent edit oracle. Each unique character owns 12000 PCM frames.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";

const cli = process.argv[2] ?? "src-tauri/target/debug/podcastctl";
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "hc-history-"));
  const project = join(dir, "history.podedit");
  const file = join(dir, "input.json");
  const args = ["--project", project];
  const run = (...cmd) => JSON.parse(execFileSync(cli, [...args, ...cmd], {timeout: 60000, maxBuffer: 16e6})).result;
  const doc = () => run("timeline", "document");
  const write = value => { writeFileSync(file, JSON.stringify(value)); return file; };
  const frames = 12000;
  const original = Array.from({length: 64}, (_, i) => String.fromCharCode(0x4e00 + i));
  const source = Buffer.alloc(frames * original.length * 4);
  let seed = 1771;
  function random(limit) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  }
  for (let i = 0; i < source.length; i += 2) source.writeInt16LE(random(48000) - 24000, i);
  const stamp = i => new Date(i * 250).toISOString().slice(11,23).replace(".", ",");
  function ingest() {
    const input = join(dir, "source.wav"), subtitle = join(dir, "source.srt");
    execFileSync("ffmpeg", ["-v","error","-f","s16le","-ar","48000","-ac","2","-i","pipe:0",input], {input: source});
    writeFileSync(subtitle, original.map((text,i) => [i+1,stamp(i)+" --> "+stamp(i+1),text].join("\n")).join("\n\n")+"\n");
    run("project","create");
    run("project","ingest","--apply","--no-speech","--input",write([{input,subtitle}]));
  }
  let checks = 0, exports = 0;
  function check(order, render = false) {
    const d = doc();
    checks++;
    assert.equal(d.words.map(w => w.text).join(""), order.join(""), "text at step "+checks);
    assert.equal(d.timeline.sampleCount, frames * order.length);
    for (const [i,w] of d.words.entries()) {
      const index = original.indexOf(order[i]);
      assert.deepEqual([w.startFrame,w.endFrame,w.sourceStartFrame,w.sourceEndFrame],
        [i,i+1,index,index+1].map(n => n * frames));
    }
    if (render) {
      const output = join(dir, ++exports+".wav");
      run("timeline","export","--base-revision",String(d.revision),"--output",output);
      const pcm = execFileSync("ffmpeg",["-v","error","-i",output,"-ac","2","-ar","48000","-f","s16le","pipe:1"],{maxBuffer:order.length*frames*4+65536});
      assert.equal(pcm.length, order.length * frames * 4);
      for (const [i,text] of order.entries()) {
        const start = original.indexOf(text) * frames * 4;
        assert(pcm.subarray(i*frames*4,(i+1)*frames*4).equals(source.subarray(start,start+frames*4)), "PCM step "+checks+" unit "+i);
      }
    }
    return d;
  }
  const snapshot = name => run("snapshot","create","--text",name);
  const restore = (id,d) => run("snapshot","restore","--id",String(id),"--base-revision",String(d.revision),"--base-change",String(d.change));
  const history = (action,d) => run("edit",action,"--base-revision",String(d.revision));
  const traces = d => d.editTraces;
  function edit(order,d,n) {
    const next = order.slice();
    const start = random(next.length - 4);
    const length = random(3)+1;
    const end = start+length;
    if (n % 2 === 0) {
      const before = end + 1 + random(next.length-end);
      run("timeline","edit","--base-revision",String(d.revision),"--input",
        write({op:"move_range",start:start*frames,end:end*frames,before:before*frames}));
      const moved = next.splice(start,length);
      next.splice(before-length,0,...moved);
    } else {
      const operations = [{op:"delete",at:{quote:next.splice(start,length).join("")},reason:"删减"}];
      if (n % 4 === 3) {
        operations.push({op:"move",at:{quote:next[0]},before:null,reason:"调整顺序"});
        next.push(next.shift());
      }
      const input = write({baseRevision:d.revision,baseChange:d.change,operations});
      const preview = run("document","patch","--input",input,"--brief");
      assert(preview.plan);
      assert.deepEqual(doc(),d);
      const cmd = ["document","patch","--input",input,"--apply-plan",preview.plan];
      run(...cmd);
      const stale = spawnSync(cli,[...args,...cmd],{encoding:"utf8",timeout:30000});
      assert.notEqual(stale.status,0);
      assert.equal(JSON.parse(stale.stdout || stale.stderr).error.code,"VERSION_CONFLICT");
    }
    return next;
  }
  async function browserCheck(branch,alternate,tip,fork,expected) {
    const {chromium} = await import(process.env.HATECUT_BROWSER_DRIVER);
    const host = spawn(cli,[...args,"remote","serve"],{timeout:90000});
    let browser;
    try {
      const [line] = await once(createInterface({input:host.stdout}),"line",{signal:AbortSignal.timeout(10000)});
      const response = JSON.parse(line);
      assert(response.ok, response.error?.code);
      browser = await chromium.launch({channel:"chrome",headless:true});
      const page = await browser.newPage({viewport:{width:375,height:780},isMobile:true,hasTouch:true});
      const errors = [];
      page.on("pageerror",error => errors.push(error.message));
      page.setDefaultTimeout(12000);
      await page.goto(response.result.url);
      await page.locator(".project-name").first().tap();
      const verify = async order => {
        await page.locator(".ProseMirror").first().waitFor();
        await page.waitForFunction(value => Array.from(document.querySelectorAll(".ProseMirror .piece .alignment-cue"),
          el => el.textContent).join("") === value,order.join(""));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };
      const versions = page.locator(".project-snapshots-panel");
      const card = id => versions.locator('[data-version="'+id+'"]');
      for (const width of [375,1200]) {
        await page.setViewportSize({width,height:780});
        await page.emulateMedia({colorScheme:width===375?"dark":"light"});
        await verify(branch);
        await page.getByRole("button",{name:"工程版本",exact:true}).tap();
        for (const node of [tip,alternate]) {
          await card(node.id).waitFor();
          assert.equal(await card(node.id).getAttribute("data-parent"),String(fork.id));
        }
        assert.equal(await card(0).getAttribute("data-parent"),String(alternate.id));
        if (width===375) await versions.getByLabel("关闭版本管理").tap();
      }
      await versions.getByLabel("搜索快照").fill("#"+tip.id);
      await card(tip.id).tap();
      await versions.getByRole("button",{name:"恢复",exact:true}).tap();
      await page.getByRole("button",{name:"恢复快照",exact:true}).tap();
      await page.waitForFunction(id => document.querySelector('[data-version="0"]')?.dataset.parent===id,String(tip.id));
      await versions.getByLabel("关闭版本管理").tap();
      await verify(expected);
      assert.deepEqual(errors,[]);
      console.log("浏览器正文、双分支、当前工作区、跨分支恢复通过");
    } finally {
      host.kill();
      await browser?.close();
    }
  }
  const close=()=>rmSync(dir,{recursive:true,force:true});
  return {run,write,ingest,original,frames,check,snapshot,restore,history,browserCheck,close,fixed};
  async function fixed() {
    try {
      ingest();
      const states = [original];
      let current = check(original,true);
      const log = [traces(current)];
      const root = snapshot("原稿");
      let fork;
      for (let n=0;n<32;n++) {
        const next = edit(states[n],current,n);
        current = check(next,n%4===3);
        states.push(next);
        log.push(traces(current));
        if (n===15) fork = snapshot("中途");
      }
      for (const action of ["undo","redo"]) {
        for (let i=1;i<=12;i++) {
          const index = action==="undo" ? 32-i : 20+i;
          history(action,current);
          current = check(states[index],i===12);
          assert.deepEqual(traces(current),log[index]);
        }
      }
      const tip = snapshot("精剪");
      assert.equal(tip.parentId,fork.id);
      assert.equal(fork.parentId,root.id);
      restore(fork.id,current);
      current = check(states[16],true);
      assert.deepEqual(traces(current),log[16]);
      const branch = edit(states[16],current,1);
      current = check(branch,true);
      const alternate = snapshot("另一版");
      assert.equal(alternate.parentId,fork.id);
      for (const [target,order,expected] of [[root,original,log[0]],[tip,states[32],log[32]],[alternate,branch,traces(current)]]) {
        restore(target.id,current);
        current = check(order,true);
        assert.deepEqual(traces(current),expected);
        assert.deepEqual(run("snapshot","list").filter(s=>s.active).map(s=>s.id),[target.id]);
      }
      if (process.env.HATECUT_BROWSER_DRIVER) {
        await browserCheck(branch,alternate,tip,fork,states[32]);
        assert.deepEqual(traces(check(states[32],true)),log[32]);
      }
      console.log({checks,exports});
    } finally { close(); }
  }
}

if (process.env.HC_STEPS || process.env.HC_REPLAY || process.env.HC_SEED) {
  const {stress}=await import("./random-history.mjs");
  await stress(fixture);
} else await fixture().fixed();
