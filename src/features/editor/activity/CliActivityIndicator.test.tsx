import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentIntakeFeedback } from "../../projects/AgentIntakeFeedback";

it("公开消息按纯文本展示，阶段驱动光效，操作数据独立于主文案", () => {
  const message = "访谈主线 <b>回到家乡</b>";
  const html = renderToStaticMarkup(<AgentIntakeFeedback notice={{
    id: "job", working: true, codex: true, stage: "analysis", message, detail: "本批已读 400 字",
  }} />);
  expect(html).toContain('data-stage="analysis"');
  expect(html).toContain('title="访谈主线 &lt;b&gt;回到家乡&lt;/b&gt;"');
  expect(html).toContain("本批已读 400 字");
  expect(html).not.toContain("<code>");
});

it("通知让开播放控件，同时给紧凑窗口留出顶部空间", async () => {
  const { receiptBottom } = await import("./CliActivityIndicator");
  expect(receiptBottom(700, 580, 80)).toBe(132);
  expect(receiptBottom(400, 80, 90)).toBe(250);
  expect(receiptBottom(700, 699, 80)).toBe(35);
});
