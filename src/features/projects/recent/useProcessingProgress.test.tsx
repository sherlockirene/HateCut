import { act } from "react";
import { expect, test, vi } from "vitest";
import { mountPanelFixture } from "../../../platform/nativePanelFixture";
import { speechRequest } from "../../../platform/nativeSpeechQueue";
import { sourcePrefix } from "./recentProjects";
import { describeProcessing, useProcessingProgress } from "./useProcessingProgress";

vi.mock("../../../platform/nativeSpeechQueue", () => ({ speechRequest: vi.fn() }));

test("首页优先显示正在执行的精剪，结束后仍提示失败片段", () => {
  const jobs = [{ failed: 1 }] as import("../../../shared/speechQueue").SpeechJob[];
  expect(describeProcessing({phase:"speech",jobs,fine:{phase:"scan",processed:2,total:4}})).toContain("50%");
  expect(describeProcessing({phase:"done",jobs})).toContain("失败");
});

test("进度读取断线后重试，精剪期间持续跟踪，结束后停止请求", async () => {
  const projects = [{id: sourcePrefix+"test", name:"test", updated:0}];
  const request = vi.mocked(speechRequest);
  request.mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({phase:"done",fine:{phase:"scan",processed:1,total:4}})
    .mockResolvedValueOnce({phase:"done",fine:{phase:"done"}});
  function Home() {
    const labels = useProcessingProgress(projects);
    return <span>{labels[projects[0].id]}</span>;
  }
  vi.useFakeTimers();
  const panel = mountPanelFixture();
  try {
    await panel.render(<Home />);
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(3500); });
    await tick();
    expect(panel.element.allText).toContain("25%");
    await tick();
    expect(panel.element.allText).toContain("处理完成");
    await tick();
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    await panel.unmount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("旧工程暂停时展示实际覆盖率，转写结束后区分核对与补标点失败", () => {
  const job = { paused:true, failed:1, transcribedUs:3194701000, transcriptionTotalUs:18976366000,
    punctuation:{failed:1} } as import("../../../shared/speechQueue").SpeechJob;
  expect(describeProcessing({phase:"legacy", jobs:[job]})).toContain("16.8%");
  expect(describeProcessing({phase:"legacy", jobs:[{...job, paused:false}]})).toContain("补标点失败");
  expect(describeProcessing({phase:"done", jobs:[{...job, paused:false, failed:0, review:2}]})).toContain("待核对");
});

test("恢复快照后不沿用旧精剪结果", () => {
  expect(describeProcessing({phase:"restored", fine:{phase:"idle"}})).toContain("已恢复");
});
