import {expect,it} from "vitest";
import {generate,reduceFailure,failureSignature} from "./random-history.mjs";

it("replays deterministic edit choices",()=>{
  expect(generate(11,32)).toEqual(generate(11,32));
  expect(generate(11,32)).not.toEqual(generate(12,32));
  expect(new Set(generate(11,300).map(step=>step.op)).size).toBe(7);
});
it("shrinks only the original failure, retaining order and dependencies",async()=>{
  const fail = steps => steps.includes(2) && steps.includes(6) ? "pcm" : "other";
  const saved=[];
  const minimal=await reduceFailure([1,2,3,4,5,6,7],async xs=>fail(xs)==="pcm",xs=>saved.push(xs));
  expect(minimal).toEqual([2,6]);
  expect(saved.at(-1)).toEqual(minimal);
});

it("distinguishes failures at separate checks outside the repository",()=>{
  const error = line => ({code:"ERR_ASSERTION",stack:"at check (file:///tmp/test-cumulative-edit.mjs:"+line+":7)"});
  expect(failureSignature("edit",error(8))).not.toEqual(failureSignature("edit",error(9)));
  expect(failureSignature("edit",error(8))).not.toEqual(failureSignature("browser",error(8)));
});
