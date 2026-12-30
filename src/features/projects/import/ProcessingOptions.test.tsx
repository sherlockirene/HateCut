import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ProcessingOptions } from "./ProcessingOptions";
import { defaults, speechOnly } from "../../../shared/processingPlan";

test("新建默认全部开启，多轨实际提交与界面一致", () => {
  const options = { value: defaults, change: () => {} };
  const full = renderToStaticMarkup(<ProcessingOptions options={options} />);
  expect(full.match(/aria-checked="true"/g)).toHaveLength(7);
  expect(full).not.toContain("checkbox");
  const limited = renderToStaticMarkup(<ProcessingOptions limited options={options} />);
  expect(limited.match(/aria-checked="true"/g)).toHaveLength(3);
  expect(limited.match(/disabled=""/g)).toHaveLength(4);
  expect(Object.values(speechOnly(defaults)).filter(Boolean)).toHaveLength(3);
});

test("按语音与精剪分组并逐行解释", () => {
  const html = renderToStaticMarkup(<ProcessingOptions options={{value: defaults, change: () => {}}} />);
  expect(html).toContain("语音处理");
  expect(html).toContain("自动精剪");
  expect(html.match(/<small/g)).toHaveLength(7);
});

test("混合导入允许可处理的音轨精剪并提示范围", () => {
  const html = renderToStaticMarkup(<ProcessingOptions partial options={{value:defaults, change:()=>{}}} />);
  expect(html).toContain("仅精剪单轨");
  expect(html.match(/aria-checked="true"/g)).toHaveLength(7);
});
