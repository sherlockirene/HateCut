import { HostContext, hostCapabilities } from "../../platform/hostCapabilities";
import { menuIndex, menuPlacement, positionProjectMenu } from "./recent/projectMenu";
import { RecentProjectsView } from "./recent/RecentProjectsView";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import ProjectHome from "./ProjectHome";
import App from "../editor/App";

test("首页展示历史项目与管理入口，删除须明确确认", () => {
  const html = renderToStaticMarkup(<ProjectHome projects={[{ id: "a", name: "访谈 A", updated: 0, cacheBytes: 1536 }]}
    onImport={() => {}} onPick={async () => {}} onOpen={async () => {}} onManage={async () => {}} />);
  expect(html).toContain("访谈 A");
  expect(html).toContain("新建项目");
  expect(html).toContain("打开项目");
  expect(html).toMatch(/title="打开项目 \((Ctrl\+|⌘)O\)"/);
  expect(html).toContain("1.5 KB");
  expect(html).not.toContain("清空缓存");
  expect(html).not.toContain("删除项目文件");
  expect(html).not.toContain("复制启动记录");
  expect(html).not.toContain("确认删除");
  expect(renderToStaticMarkup(<App onHome={() => {}} />)).toContain("返回首页");
});

test("首页将项目操作放在工具栏，项目列表保留日期和缓存", () => {
  const html = renderToStaticMarkup(<ProjectHome projects={[{ id: "a", name: "街区访谈", updated: 1797033600000, cacheBytes: 1536 }]}
    onImport={() => {}} onPick={async () => {}} onConnectCodex={async () => ""} onOpen={async () => {}} onManage={async () => {}} />);
  const toolbar = html.match(/<header[^>]*>([\s\S]*?)<\/header>/)?.[1];
  expect(toolbar).toContain("新建项目");
  expect(toolbar).toContain("打开项目");
  expect(toolbar).toContain("连接 Codex");
  expect(toolbar).toContain("模型与组件");
  expect(html).toMatch(/最近项目<\/h1>.*?更多<\/button>.*?popover="auto".*?诊断.*?复制启动记录<\/button>/);
  expect(html).not.toContain("打开或新建项目时采集性能");
  expect(html).toMatch(/<ul[^>]*aria-label="最近项目列表"/);
  expect(html).toMatch(/<time[^>]*dateTime="[^"]+"[^>]*>[^<]+<\/time>/);
  expect(html).toContain('aria-label="街区访谈 的缓存 1.5 KB"');
});

test("有内置示例时才展示主动体验入口，打开新建项目时停用", () => {
  const props = { projects: [], onImport: () => {}, onOpen: async () => {}, onManage: async () => {} };
  const example = async () => { throw new Error("不能在渲染首页时打开示例"); };
  expect(renderToStaticMarkup(<ProjectHome {...props} />)).not.toContain("体验示例");
  expect(renderToStaticMarkup(<ProjectHome {...props} onTryExample={example} />)).toContain("体验示例");
  expect(renderToStaticMarkup(<ProjectHome {...props} onTryExample={example} creating />))
    .toMatch(/<button[^>]*disabled[^>]*打开一份可自由剪辑和导出的虚构访谈/);
});

test("整目录确认明确说明路径与文件范围，共享目录不误报", async () => {
  const { deletePrompt } = await import("./ProjectHome");
  const target = "/合成/访谈 A";
  const folder = deletePrompt("访谈 A", { directory: true, target, token: "a" });
  expect(folder.description).toContain(target);
  expect(folder.description).toContain("原始录音");
  expect(folder.description).toContain("导出");
  expect(folder.description).toContain("文件夹外");
  expect(folder.label).toContain("废纸篓");
  const file = deletePrompt("访谈 A", { directory: false, target: target + "/访谈 A.podedit", token: "b" });
  expect(file.description).toContain("访谈 A.podedit");
  expect(file.description).toContain("保留所在文件夹");
  expect(deletePrompt("本地", undefined).description).not.toContain("废纸篓");
});

test("原生项目只用同一删除确认说明如何停止后台任务，浏览器项目不误报", async () => {
  const { deletePrompt } = await import("./ProjectHome");
  for (const directory of [false, true]) {
    const prompt = deletePrompt("合成项目", { directory, target: "/合成目录", token: "test" });
    expect(prompt.description).toContain("先停止本项目的后台音频处理");
    expect(prompt.description).toContain("废纸篓");
  }
  expect(deletePrompt("浏览器项目").description).not.toContain("后台音频处理");
});

test("Windows 首页提供缓存清理和模型管理，加载共享更新入口", () => {
  const page = (host: string) => renderToStaticMarkup(
    <HostContext.Provider value={hostCapabilities(true, host)}>
      <ProjectHome projects={[]} onImport={() => {}} onConnectCodex={async () => ""}
        onOpen={async () => {}} onManage={async () => {}} />
    </HostContext.Provider>);
  expect(page("Win32")).toContain("存储用量与缓存清理");
  expect(page("Win32")).toContain("模型与组件");
  expect(page("Win32")).toContain("检查更新");
  expect(page("Win32")).not.toContain("存储与卸载");
  expect(page("MacIntel")).toContain("检查更新");
  expect(page("MacIntel")).toContain("存储与卸载");
});

test("只读宿主保留最近项目移除、另存和定位，浏览器数据可独立删除", () => {
  const menu = (linked: boolean, menu: string) => {
    const noop = () => {};
    return renderToStaticMarkup(<RecentProjectsView canTrash={false} canClearCache={false}
      projects={[{ id: "a", name: "访谈", updated: 0, linked, cacheBytes: 10, cacheAvailable: true }]}
      busy={false} dateId="date" nameValue="" menu={menu} onOpen={noop} onAction={noop}
      onConfirmAction={noop} onToggleMenu={noop} onStartRename={noop} onSubmitRename={noop}
      onNameChange={noop} onCancelRename={noop} />);
  };
  expect(menu(true, "a")).not.toContain("删除项目");
  for (const label of ["从最近项目移除", "另存为", "在文件管理器显示"]) expect(menu(true, "a")).toContain(label);
  expect(menu(true, "a-cache")).not.toContain("清空缓存");
  expect(menu(true, "a-cache")).toContain("打开缓存位置");
  expect(menu(false, "a")).toContain("删除项目");
  expect(menu(false, "a-cache")).toContain("清空缓存");
});

test("Windows 与 macOS 复用删除范围和确认步骤，保留路径原文", async () => {
  const { deletePrompt } = await import("./ProjectHome");
  for (const directory of [true, false]) {
    const target = "D:/访谈/废纸篓样本" + (directory ? "" : "/节目.podedit");
    const preview = { directory, target, token: "confirmed" };
    const mac = deletePrompt("节目", preview);
    const win = deletePrompt("节目", preview, "回收站");
    expect(win.label).toBe(mac.label.replace("废纸篓", "回收站"));
    expect(win.description).toContain(target);
    expect(win.description).toContain("回收站");
    expect(win.description).toContain(directory ? "其他内容都会一起移动" : "保留所在文件夹");
  }
});

test("项目菜单在工具栏下方和窗口底部之间选择可见空间", () => {
  expect(menuPlacement(110, 142, 80, 600, 200)).toEqual({ above: false, height: 446 });
  expect(menuPlacement(490, 522, 80, 540, 200)).toEqual({ above: true, height: 398 });
  expect(menuPlacement(135, 167, 120, 270, 200)).toEqual({ above: false, height: 91 });
  expect(menuPlacement(350, 382, 60, 500, 80).above).toBe(false);
});

test("项目操作键盘导航可从触发器进入并在可用项之间循环", () => {
  expect(menuIndex("ArrowDown", -1, 3)).toBe(0);
  expect(menuIndex("ArrowUp", -1, 3)).toBe(2);
  expect(menuIndex("ArrowDown", 2, 3)).toBe(0);
  expect(menuIndex("ArrowUp", 0, 3)).toBe(2);
  expect(menuIndex("Home", 2, 3)).toBe(0);
  expect(menuIndex("End", 0, 3)).toBe(2);
  expect(menuIndex("Tab", 0, 3)).toBeUndefined();
  expect(menuIndex("ArrowDown", -1, 0)).toBeUndefined();
});

test("焦点落在固定工具栏下方时，项目菜单展开前先滚动到可见位置", () => {
  const view = Object.assign(new EventTarget(), { innerHeight: 400 });
  let top = 0;
  const trigger = {
    ownerDocument: { defaultView: view },
    closest: () => ({ querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 64 }) }) }),
    getBoundingClientRect: () => ({ top, bottom: top + 32 }),
    scrollIntoView: () => { top = 180; },
  };
  const panel = { style: { maxHeight: "" }, toggleAttribute: vi.fn(), scrollHeight: 170 };
  const release = positionProjectMenu(trigger as unknown as HTMLButtonElement, panel as unknown as HTMLElement);
  expect(top).toBe(180);
  expect(panel.style.maxHeight).toBe("176px");
  top = 350;
  view.dispatchEvent(new Event("resize"));
  expect(panel.toggleAttribute).toHaveBeenLastCalledWith("data-above", true);
  release?.();
  view.dispatchEvent(new Event("scroll"));
  expect(panel.toggleAttribute).toHaveBeenCalledTimes(2);
});
