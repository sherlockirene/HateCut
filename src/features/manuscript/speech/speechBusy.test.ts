import { expect, it, vi } from "vitest";
import { retrySpeechBusy, speechFailure } from "./speechBusy";

it("语音队列在临时锁释放后自动恢复", async () => {
  const run = vi.fn().mockRejectedValueOnce({ code: "PROJECT_BUSY" }).mockResolvedValue("done");
  expect(await retrySpeechBusy(run, () => true)).toBe("done");
  expect(run).toHaveBeenCalledTimes(2);
});

it("切换工程后停止重试，其他错误直接返回", async () => {
  const busy = vi.fn().mockRejectedValue({ code: "PROJECT_BUSY" });
  await expect(retrySpeechBusy(busy, () => false)).rejects.toMatchObject({ code: "PROJECT_BUSY" });
  expect(busy).toHaveBeenCalledTimes(1);
  const failed = vi.fn().mockRejectedValue({ code: "SPEECH_CONFIG" });
  await expect(retrySpeechBusy(failed, () => true)).rejects.toMatchObject({ code: "SPEECH_CONFIG" });
  expect(failed).toHaveBeenCalledTimes(1);
});

it("缺少语音组件时提示可用功能并隐藏本机路径", () => {
  for (const code of ["SPEECH_CONFIG", "SPEECH_WORKER"]) {
    const message = speechFailure({ code, message: "/private/python" }, "失败");
    expect(message).toContain("波形");
    expect(message).toContain("字幕");
    expect(message).not.toContain("/private");
  }
  expect(speechFailure({ code: "SPEECH_TIMEOUT", message: "超时" }, "失败")).toBe("超时");
});

it("Core ML 缺少组件和已选 ONNX 未安装都能打开安装入口，不误报回退", () => {
  for (const code of ["COREML_COMPONENT", "COMPONENT_ASR", "COMPONENT_INVALID"]) {
    const message = speechFailure({ code, message: "请安装所选模型。" }, "失败");
    expect(message).toContain("本地语音组件");
    expect(message).toContain("请安装所选模型");
    expect(message).not.toContain("已回退");
  }
});
