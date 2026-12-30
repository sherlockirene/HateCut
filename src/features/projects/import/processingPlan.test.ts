import { expect, test } from "vitest";
import { defaults, toggle } from "../../../shared/processingPlan";

test("关闭转写联动，开启停顿恢复所需能力",()=>{
  const off = toggle(defaults,"transcribe");
  expect(Object.values(off).some(Boolean)).toBe(false);
  expect(toggle(off,"pauses")).toEqual({...off,transcribe:true,align:true,pauses:true});
  expect(toggle(off,"enhance")).toEqual({...off,transcribe:true,align:true,fillers:true,enhance:true});
  expect(toggle(defaults,"align").punctuate).toBe(true);
});
