import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { SpeechModelStatus } from "./SpeechModels";

test("配置保留的模型名不代表程序可用，旧主机仍可显示名称", () => {
  const models = { transcribe:"SenseVoiceSmall", align:"align", vad:null, punctuate:null };
  const executable = { transcribe:false, align:false, vad:false, punctuate:false };
  expect(renderToStaticMarkup(<SpeechModelStatus models={{ ...models, executable }} />)).toContain("转写程序不可用");
  expect(renderToStaticMarkup(<SpeechModelStatus models={models} />)).toContain("SenseVoiceSmall");
});
