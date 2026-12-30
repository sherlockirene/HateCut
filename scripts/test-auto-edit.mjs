// Run with a development CLI borrowing installed native models.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";

const direct=process.env.HATECUT_TEST_DIRECT==="1";
const cli=process.argv[2]??"src-tauri/target/debug/podcastctl";
const dir=mkdtempSync(join(tmpdir(),"hc-auto-"));
const project=join(dir,"a.podedit");
const run=(...args)=>JSON.parse(execFileSync(cli,["--project",project,...args],{timeout:240000})).result;
const file=join(dir,"input.json");
const doc=()=>run("timeline","document");
const list=()=>run("document","suggestions");
const act=input=>{
  writeFileSync(file,JSON.stringify(input));
  return run("document","suggestions","--input",file);
};
const wav=name=>{
  const output=join(dir,name+".wav");
  run("timeline","export","--base-revision",String(list().revision),"--output",output);
  return readFileSync(output);
};
try {
  const input=join(dir,"test.wav"),subtitle=join(dir,"test.srt");
  if(process.env.HATECUT_TEST_CLEANUP){
    const source=process.env.HATECUT_TEST_CLEANUP;
    execFileSync("ffmpeg",["-loglevel","error","-i",source,"-map","0:a:0","-ar","48000",input]);
    writeFileSync(file,JSON.stringify([{input}]));
    run("project","create");
    run("project","ingest","--apply","--input",file);
    run("speech","run");
    const before=doc(),raw=wav("original");
    if (process.env.HATECUT_TEST_JOURNEY) {
      const info=run("document","info");
      assert.equal(info.transcriptionState,"ready");
      assert(info.alignment.characterTimedUnits>0);
      console.log("转写就绪，字级单元",info.alignment.characterTimedUnits,"待对齐字符",info.alignment.remainingChars);
    }
    const words=new Map(before.words.map(w=>[w.id,w]));
    const stride=(raw.length-raw.indexOf("data")-8)/before.timeline.sampleCount;
    assert(Number.isInteger(stride)&&stride>0);
    const pcm=(b,w)=>b.subarray(b.indexOf("data")+8+w.startFrame*stride,b.indexOf("data")+8+w.endFrame*stride);
    for(const cleanup of ["balanced","aggressive"]){
      const {revision,change}=list();
      const enhance=process.env.HATECUT_TEST_ENHANCE==="1";
      const req={op:direct?"fine":"analyze",automatic:true,enhance,cleanup,revision,change,fillers:true,repeats:true};
      const result=act(req);
      assert.equal(result.enhancement,enhance?"active":"off");
      assert(Number.isInteger(result.calibratedFillers));
      assert(result.appliedCount>0,JSON.stringify(result));
      const after=doc(),edited=wav(cleanup);
      assert(after.words.length>0&&after.words.length<before.words.length);
      assert.throws(()=>act(req));
      for(const w of after.words){
        const prior=words.get(w.id);
        for(const k of ["sourceStartFrame","sourceEndFrame","text","characterTimed"])assert.equal(w[k],prior[k]);
        assert(pcm(edited,w).equals(pcm(raw,prior)),w.id);
      }
      if(direct){
        if (process.env.HATECUT_TEST_JOURNEY && cleanup==="aggressive") {
          execFileSync(process.execPath,["scripts/test-long-fine.mjs",project,cli],{
            env:{...process.env,HATECUT_HISTORY_ONLY:"1"},stdio:"inherit",timeout:180000,
          });
        }
        assert.equal(list().items.length,0);
        const status=act({op:"fine_status"});
        assert.equal(status.ticket,result.ticket);
        assert.equal(status.phase,"done");
        const trace=after.editTraces.find(t=>t.kind==="delete"&&t.canRestore);
        assert(trace?.reason.startsWith("自动精剪"));
        writeFileSync(file,JSON.stringify({op:"restore_delete",deleteId:trace.deleteId}));
        run("timeline","edit","--base-revision",String(result.revision),"--input",file);
        assert(doc().words.length>after.words.length);
        run("edit","undo","--base-revision",String(doc().revision));
        assert(wav(cleanup+"-redo").equals(edited));
      }
      run("edit","undo","--base-revision",String(doc().revision));
      assert.deepEqual(doc().words,before.words);
      assert(wav(cleanup+"-undo").equals(raw));
      console.log(cleanup,result.appliedCount,"处剪辑，保留字源位置、PCM 和撤销验证通过");
    }
  }else if(process.env.HATECUT_TEST_EDGE){
    // Delay the first tone's tail 400 ms beyond its transcript boundary.
    execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration=5:sample_rate=48000","-af","volume=0:enable='between(t,1.4,4)'",input]);
    writeFileSync(subtitle,"1\n00:00:00,000 --> 00:00:01,000\n我\n\n2\n00:00:04,000 --> 00:00:05,000\n好\n");
    writeFileSync(file,JSON.stringify([{input,subtitle}]));
    run("project","create");
    run("project","ingest","--apply","--no-speech","--input",file);
    const {revision,change}=list();
    const raw=wav("input");
    const result=act({op:"analyze",automatic:true,revision,change});
    assert.equal(result.alignmentChecks,1);
    const after=wav("protected");
    assert(raw.subarray(raw.indexOf("data")+8,raw.indexOf("data")+8+48000*4*1.4)
      .equals(after.subarray(after.indexOf("data")+8,after.indexOf("data")+8+48000*4*1.4)));
    console.log("400 毫秒尾音冲突局部对齐",result);
  }else if(process.env.HATECUT_TEST_SPEECH){
    execFileSync("ffmpeg",["-loglevel","error","-i",process.env.HATECUT_TEST_SPEECH,"-filter_complex",
      "[0:a]asplit=2[a][b];[a]atrim=end=9.05,asetpts=PTS-STARTPTS,apad=pad_dur=3[x];[b]atrim=start=9.05:end=19,asetpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=0:a=1[out]","-map","[out]",input]);
    writeFileSync(file,JSON.stringify([{input}]));
    run("project","create");
    run("project","ingest","--apply","--input",file);
    run("speech","run");
    const before=doc(),raw=wav("original");
    assert(before.words.some(w=>w.characterTimed),JSON.stringify(before.words.slice(0,1)));
    const {revision,change}=list();
    const result=act({op:"analyze",automatic:true,revision,change});
    console.log("真人录音",before.words.length,result);
    assert(result.appliedCount>0);
    const after=doc(),out=wav("edited");
    assert.equal(after.words.length,before.words.length);
    const stride=(raw.length-raw.indexOf("data")-8)/before.timeline.sampleCount;
    assert(Number.isInteger(stride));
    for(const [i,w] of after.words.entries()){
      const prior=before.words[i];
      for(const k of ["id","sourceStartFrame","sourceEndFrame","text","characterTimed"])assert.equal(w[k],prior[k]);
      const at=(b,f)=>b.indexOf("data")+8+f*stride;
      assert(raw.subarray(at(raw,prior.startFrame),at(raw,prior.endFrame)).equals(out.subarray(at(out,w.startFrame),at(out,w.endFrame))));
    }
    run("edit","undo","--base-revision",String(result.revision));
    assert.deepEqual(doc().words,before.words);
    assert(wav("undo").equals(raw));
    console.log("原生转写、对齐、精剪、逐字音频及撤销通过");
  }else{
  const n=102;
  const stamp=n=>new Date(n*1000).toISOString().slice(11,23).replace(".",",");
  execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration="+(3*n)+":sample_rate=48000","-af","volume=0:enable='gt(mod(t,3),1)'",input]);
  writeFileSync(subtitle,Array.from({length:n},(_,i)=>[i+1,stamp(3*i)+" --> "+stamp(3*i+1),String.fromCodePoint(0x4e00+i)].join("\n")).join("\n\n")+"\n");
  writeFileSync(file,JSON.stringify([{input,subtitle}]));
  run("project","create");
  run("project","ingest","--apply","--no-speech","--input",file);
  const before=doc(),raw=wav("before");
  const {revision,change}=list();
  if(direct) assert.equal(act({op:"fine_status",check:true}).readiness.vadReady,true);
  const request={op:direct?"fine":"analyze",revision,change,automatic:true};
  const result=act(request);
  assert.equal(result.vadReady,true);
  assert.equal(result.appliedCount,n-1);
  if(direct) assert.equal(result.breakdown.pause,n-1);
  assert.equal(result.savedMs,(n-1)*1300);
  const after=doc();
  assert.equal(after.timeline.sampleCount,before.timeline.sampleCount-result.savedMs*48);
  assert.equal(after.words.length,n);
  for(const [i,w] of after.words.entries()){
    assert.equal(w.startFrame,i*1700*48);
    assert.equal(w.endFrame,w.startFrame+48000);
    for(const k of ["id","wordId","sourceId","sourceStartFrame","sourceEndFrame","text"])
      assert.equal(w[k],before.words[i][k]);
  }
  const edited=wav("auto");
  const stride=(raw.length-raw.indexOf("data")-8)/before.timeline.sampleCount;
  assert(Number.isInteger(stride));
  for(let i=0;i<n;i++){
    const original=raw.indexOf("data")+8+stride*i*3*48000;
    const start=edited.indexOf("data")+8+stride*i*1700*48;
    assert(edited.subarray(start,start+stride*48000).equals(raw.subarray(original,original+stride*48000)));
  }
  assert.throws(()=>act(request));
  if(direct){
    const gap=after.editTraces.find(t=>t.deleteId && t.kind==="delete_partial");
    assert(gap);
    writeFileSync(file,JSON.stringify({op:"restore_delete",deleteId:gap.deleteId}));
    run("timeline","edit","--base-revision",String(result.revision),"--input",file);
    assert.equal(doc().timeline.sampleCount,after.timeline.sampleCount+1300*48);
    run("edit","undo","--base-revision",String(doc().revision));
    assert(wav("gap-undo").equals(edited));
  }
  const base=doc();
  const smooth=act({op:"smooth",enabled:true,revision:base.revision,change:base.change});
  assert.deepEqual(doc().words,after.words);
  run("edit","undo","--base-revision",String(smooth.revision));
  assert(wav("unsmooth").equals(edited));
  const edit=op=>{
    writeFileSync(file,JSON.stringify(op));
    run("timeline","edit","--base-revision",String(list().revision),"--input",file);
  };
  const w=after.words[60];
  edit({op:"delete_ranges",ranges:[{start:w.startFrame,end:w.endFrame}]});
  const deleted=doc();
  assert.equal(deleted.words.length,n-1);
  const old=new Set(after.editTraces.map(t=>t.deleteId));
  const trace=deleted.editTraces.find(t=>t.deleteId&&!old.has(t.deleteId));
  edit({op:"restore_delete",deleteId:trace.deleteId});
  assert.equal(doc().words.length,n);
  assert(wav("restored").equals(edited));
  for(let i=0;i<2;i++)run("edit","undo","--base-revision",String(list().revision));
  run("edit","undo","--base-revision",String(list().revision));
  assert.deepEqual(doc().words,before.words);
  assert(wav("undo").equals(raw));
  if (direct && process.env.HATECUT_TEST_MUTE==="1") {
    // Simulate a saved main sequence carrying an inherited mute. Wave edits
    // alone would only affect the separate source sequence after import.
    execFileSync("sqlite3",[project,`UPDATE project SET state=json_set(state,
      '$.current.draft.main_sequence.mutes',
      json('[{"source":{"start":72000,"end":115200},"stream":0,"keepStreams":[]}]'))`]);
    const muted=doc();
    const baseline=wav("muted");
    const guarded=act({...request,revision:muted.revision,change:muted.change});
    assert.equal(guarded.skippedMuted,1);
    assert.equal(guarded.appliedCount,n-2);
    assert.equal(doc().words[1].startFrame,muted.words[1].startFrame);
    run("edit","undo","--base-revision",String(guarded.revision));
    assert(wav("muted-undo").equals(baseline));
    console.log("主序列局部静音保护、区外精剪、撤销音频一致");
  }
  console.log("101 处原生 VAD 停顿、逐字 PCM、旧版本拒绝、整批撤销通过");
  }
} finally {rmSync(dir,{recursive:true,force:true});}
