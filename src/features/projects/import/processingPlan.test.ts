import { expect, test } from "vitest";
import { defaults, toggle } from "../../../shared/processingPlan";

test("关闭转写联动，开启停顿恢复所需能力",()=>{
  const off = toggle(defaults,"transcribe");
  expect(Object.values(off).some(Boolean)).toBe(false);
  expect(toggle(off,"pauses")).toEqual({...off,transcribe:true,align:true,pauses:true});
  expect(toggle(off,"enhance")).toEqual({...off,transcribe:true,align:true,fillers:true,enhance:true});
  expect(toggle(defaults,"align").punctuate).toBe(true);
});

test("首页优先显示正在执行的精剪，结束后仍提示失败片段", async () => {
  const { describeProcessing } = await import("../recent/useProcessingProgress");
  const jobs = [{ failed: 1 }] as import("../../../shared/speechQueue").SpeechJob[];
  expect(describeProcessing({phase:"speech",jobs,fine:{phase:"scan",processed:2,total:4}})).toContain("50%");
  expect(describeProcessing({phase:"done",jobs})).toContain("失败");
});
