import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";

export function generate(seed,count) {
  const next = () => seed = (Math.imul(seed,1664525)+1013904223)>>>0;
  const choices = ["move","delete","move","restore","undo","snapshot","delete","branch","insert","move","delete"];
  return Array.from({length:count},()=>({op:choices[next()%choices.length],a:next(),b:next(),c:next()}));
}

// Delta debugging: finish with single-step removals, preserving the failure signature.
export async function reduceFailure(steps,reproduces,save) {
  let size=Math.ceil(steps.length/2);
  while(size>0) {
    for(let i=0;i<steps.length;) {
      const candidate=steps.slice(0,i).concat(steps.slice(i+size));
      if(candidate.length && await reproduces(candidate)) {
        steps=candidate;
        save(steps);
        i=0;
      } else i+=size;
    }
    size=Math.floor(size/2);
  }
  return steps;
}

export function failureSignature(stage,error) {
  const location=error.stack?.match(/(?:random-history|test-cumulative-edit)\.mjs:\d+:\d+/)?.[0];
  const code=error.stdout?.toString().match(/"code"\s*:\s*"([^"]+)"/)?.[1];
  return [stage,error.name,error.code,error.operator,location,code].join("|");
}

export async function stress(factory) {
  const env=process.env;
  const replay=env.HC_REPLAY && JSON.parse(readFileSync(env.HC_REPLAY,"utf8"));
  const seed=replay?.seed ?? Number(env.HC_SEED ?? randomBytes(4).readUInt32LE());
  const count=Number(env.HC_STEPS ?? 300);
  assert(Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff);
  assert(Number.isInteger(count)&&count>0&&count<=10000);
  const steps=replay?.steps ?? generate(seed,count);
  if(replay?.browser) assert(env.HATECUT_BROWSER_DRIVER,"Browser replay requires HATECUT_BROWSER_DRIVER");
  assert(Array.isArray(steps)&&steps.length<=10000);
  for(const {op,a,b,c} of steps) {
    assert(["move","delete","restore","undo","snapshot","branch","insert"].includes(op));
    assert([a,b,c].every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff));
  }
  console.log("seed",seed,"steps",steps.length);
  let index=0, stage="setup";
  async function execute(list, browser=Boolean(env.HATECUT_BROWSER_DRIVER)) {
    stage="setup";
    index=0;
    const fixture=factory();
    try {
      const {run,write,ingest,original,frames,check,snapshot,restore,history,browserCheck}=fixture;
      ingest();
      let order=original.slice(), d=check(order,true);
      const versions=[];
      const stats={};
      function save() {
        const node=snapshot("随机版本 "+versions.length);
        const v={node,order:order.slice(),traces:d.editTraces};
        versions.push(v);
        return v;
      }
      function apply(op) {
        run("timeline","edit","--base-revision",String(d.revision),"--input",write(op));
      }
      function load(v) {
        restore(v.node.id,d);
        order=v.order.slice();
        d=check(order,true);
        assert.deepEqual(d.editTraces,v.traces,"branch traces");
        assert.deepEqual(run("snapshot","list").filter(x=>x.active).map(x=>x.id),[v.node.id],"branch head");
      }
      save();
      stage="edit";
      for (const step of list) {
        index++;
        let {op,a,b,c}=step;
        const n=order.length;
        if (op==="insert" && n>80) op="delete";
        if (n<10 && op!=="branch") op="insert";
        stats[op]=(stats[op]??0)+1;
        const start=a%(n-4), length=1+b%3, end=start+length;
        const prior=d;
        if (op==="snapshot") {
          save();
        } else if (op==="branch") {
          load(versions[a%versions.length]);
        } else if (op==="insert") {
          const at=a%(n+1);
          apply({op:"insert_asset",assetId:"asset-1",atFrame:at*frames});
          order.splice(at,0,...original);
        } else if (op==="move") {
          const before=end+1+c%(n-end);
          apply({op:"move_range",start:start*frames,end:end*frames,before:before*frames});
          const moved=order.splice(start,length);
          order.splice(before-length,0,...moved);
        } else {
          const saved=order.slice();
          apply({op:"delete_ranges",ranges:[{start:start*frames,end:end*frames}]});
          const removed=order.splice(start,length);
          if (op!=="delete") {
            d=check(order);
            if (op==="undo") {
              const cut=d;
              history("undo",d);
              d=check(saved);
              assert.deepEqual(d.editTraces,prior.editTraces,"undo traces");
              history("redo",d);
              d=check(order);
              assert.deepEqual(d.editTraces,cut.editTraces,"redo traces");
            } else {
              const ids=new Set(prior.editTraces.map(t=>t.deleteId));
              const trace=d.editTraces.find(t=>t.deleteId&&!ids.has(t.deleteId)&&t.canRestore);
              assert(trace,"new deletion not restorable");
              apply({op:"restore_delete",deleteId:trace.deleteId});
              order.splice(start,0,...removed);
            }
          }
        }
        d=check(order,index%12===0 || index===list.length);
        if (!replay && list===steps && index%50===0) console.log("step",index,stats);
      }
      if (browser) {
        stage="browser";
        const fork=save();
        apply({op:"delete_ranges",ranges:[{start:0,end:frames}]});
        order.shift();
        d=check(order);
        const tip=save();
        load(fork);
        const alternate=save();
        await browserCheck(order,alternate.node,tip.node,fork.node,tip.order);
        assert.deepEqual(check(tip.order,true).editTraces,tip.traces,"browser traces");
      }
      return stats;
    } finally {fixture.close();}
  }
  const signature=e=>failureSignature(stage,e);
  try {console.log("passed",await execute(steps,replay?.browser));}
  catch(error) {
    if (replay) throw error;
    const dir=mkdtempSync(join(tmpdir(),"hc-failure-"));
    const failure=signature(error);
    const browser=stage==="browser";
    const save=(name,xs)=>writeFileSync(join(dir,name+".json"),JSON.stringify({seed,failure,index,browser,steps:xs},null,2));
    const prefix=steps.slice(0,index);
    save("original",prefix);
    console.error(dir,failure);
    if(index && env.HC_SHRINK!=="0") {
      const reproduce=async xs=>{
        try {await execute(xs,browser);return false;} catch(e) {return signature(e)===failure;}
      };
      if(await reproduce(prefix)) {
        save("reduced",prefix);
        await reduceFailure(prefix,reproduce,xs=>save("reduced",xs));
      }
    }
    throw error;
  }
}
