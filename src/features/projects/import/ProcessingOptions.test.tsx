import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ProcessingOptions } from "./ProcessingOptions";
import { defaults, speechOnly } from "./processingPlan";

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
