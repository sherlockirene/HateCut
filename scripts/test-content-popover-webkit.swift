// Run against the local Storybook: swift scripts/test-content-popover-webkit.swift [port]
// The tests render production components in nonpersistent WebKit, without showing a window.
import AppKit
import WebKit

let port = CommandLine.arguments.dropFirst().first.flatMap { UInt16($0) } ?? 6006
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
let web = WKWebView(frame: .zero, configuration: configuration)
let window = NSWindow(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web

let check = """
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function rendered(selector) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const element = document.querySelector(selector);
    if (element) return element;
    await wait(50);
  }
  throw new Error('missing ' + selector);
}
await rendered('.codex-guide-trigger');
await wait(160);
document.documentElement.classList.toggle('dark', theme === 'dark');

async function probe(button, popover, dense = false, settled = '') {
  const trigger = await rendered(button);
  trigger.click();
  const card = await rendered(popover + ':popover-open');
  if (settled) await rendered(settled);
  await wait(100);
  const rect = card.getBoundingClientRect();
  if (!card.classList.contains('content-popover') ||
      rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight ||
      rect.height < 28) throw new Error('invalid bounds for ' + popover + ': ' + rect.height);
  if (dense) {
    card.scrollTop = card.scrollHeight;
    if (card.scrollTop <= 0) throw new Error('long Agent history must scroll');
  }
  card.hidePopover();
  return rect.height;
}
const trigger = await rendered('.codex-guide-trigger');
trigger.click();
const card = await rendered('.codex-guide-card:popover-open');
await wait(150);
const rect = card.getBoundingClientRect();
const anchor = trigger.getBoundingClientRect();
const range = document.createRange();
range.selectNodeContents(card.querySelector('.codex-guide-prompt'));
const headingBottom = card.querySelector('h2').getBoundingClientRect().bottom;
const body = range.getBoundingClientRect();
const footerTop = card.querySelector('.codex-guide-bottom').getBoundingClientRect().top;
const result = {
  viewport: innerWidth, theme: getComputedStyle(document.documentElement).colorScheme,
  height: rect.height, left: rect.left, right: rect.right, anchorGap: rect.top - anchor.bottom,
  headingGap: body.top - headingBottom, footerGap: footerTop - body.bottom,
  stage: card.querySelector('.codex-guide-stage').textContent,
  otherPanels: [],
};
const expected = {
  home: ['新录音', '用 $podcast-edit，我准备剪一期播客，录音在【音频路径】，帮我建个 HateCut 项目。'],
  manuscript: ['文稿就绪', '用 $podcast-edit，帮我通读这期文稿，理出大纲，标出值得保留的金句。'],
  outline: ['准备粗剪', '用 $podcast-edit，按大纲帮我粗剪一版，删掉重复和跑题，保留金句和必要的上下文。'],
  transcribing: ['转写中', 'HateCut 正在转写，完成后就可以请 Codex 帮你理大纲。'],
  paused: ['转写已暂停'],
  failed: ['转写失败'],
};
const [stage, prompt] = expected[scene];
if (result.stage !== '阶段：' + stage || (prompt && range.toString() !== prompt))
  throw new Error('wrong guide card: ' + result.stage);

async function checkCopy(text) {
  const internals = window.__TAURI_INTERNALS__;
  const original = internals.invoke;
  const tauri = window.isTauri;
  let copied;
  // Inspect only what the real button sends to the plugin, never use or read
  // the system clipboard from this non-persistent WebKit test.
  window.isTauri = true;
  internals.invoke = (command, args, options) => {
    if (command !== 'plugin:clipboard-manager|write_text') return original(command, args, options);
    copied = args.text;
    return Promise.resolve();
  };
  try {
    const button = await rendered('.codex-guide-card:popover-open .codex-guide-copy');
    button.click();
    await wait(70);
    if (copied !== text || button.textContent !== '已复制') throw new Error('wrong clipboard payload');
  } finally {
    internals.invoke = original;
    window.isTauri = tauri;
  }
}
if (['transcribing', 'paused', 'failed'].includes(scene)) {
  if (card.querySelector('.codex-guide-copy')) throw new Error('status must not be copyable');
  card.querySelector('[aria-label="下一阶段"]').click();
  await checkCopy(expected.manuscript[1]);
  card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  await wait(70);
  if (card.querySelector('.codex-guide-copy') || card.querySelector('.codex-guide-stage').textContent !== result.stage)
    throw new Error('the original non-copyable status must return on keyboard navigation');
} else {
  await checkCopy(prompt);
}
card.hidePopover();
if (scene === 'home') {
  const diagnostics = await probe('.project-more', '.project-diagnostics');
  if (diagnostics > 165) throw new Error('sparse home diagnostics stretched: ' + diagnostics);
  result.otherPanels.push(diagnostics);
}
if (scene === 'manuscript' || scene === 'outline') {
  const long = scene === 'outline';
  const agent = await probe('[aria-label="开发"].speech-model-toggle', '.agent-debug-panel', long,
    long ? '.agent-debug-name' : '.agent-debug-sessions small');
  if (!long && agent > 165) throw new Error('empty Agent popover stretched: ' + agent);
  result.otherPanels.push(agent);
}
if (scene === 'manuscript') {
  result.otherPanels.push(await probe('[title="工程版本"]', '.project-snapshots-panel', false, '.version-entry'));
  result.otherPanels.push(await probe('[title="查看当前语音模型"]', '[aria-label="当前语音模型"].speech-model-panel'));
}
if (scene === 'transcribing') {
  result.otherPanels.push(await probe('.speech-progress-toggle', '.speech-progress-panel'));
}
return JSON.stringify(result);
"""

struct Geometry: Decodable {
    let viewport: Int
    let theme: String
    let height, left, right, anchorGap, headingGap, footerGap: Double
}

@MainActor final class LayoutCheck: NSObject, WKNavigationDelegate {
    private let scenarios = [480, 960].flatMap { width in
        ["light", "dark"].flatMap { theme in
            ["home", "manuscript", "outline", "transcribing", "paused", "failed"].map { scene in (width, theme, scene) }
        }
    }
    private var index = 0

    func load() {
        let (width, _, scene) = scenarios[index]
        window.setContentSize(NSSize(width: width, height: 660))
        web.load(URLRequest(url: URL(string:
            "http://localhost:\(port)/iframe.html?id=codex-guide-preview--\(scene)&viewMode=story"
        )!))
    }

    func webView(_ view: WKWebView, didFinish _: WKNavigation!) {
        Task { @MainActor in
            let (width, theme, scene) = scenarios[index]
            let label = "\(width)px \(theme) \(scene)"
            do {
                let reply = try await view.callAsyncJavaScript(check, arguments: ["theme": theme, "scene": scene], in: nil, contentWorld: .page)
                guard let result = reply as? String else { throw CocoaError(.fileReadCorruptFile) }
                let card = try JSONDecoder().decode(Geometry.self, from: Data(result.utf8))
                print("\(label) \(result)")
                guard card.viewport == width, card.theme == theme,
                      90...190 ~= card.height, card.left >= 0, card.right <= Double(width),
                      7...9 ~= card.anchorGap, 0...18 ~= card.headingGap, 0...18 ~= card.footerGap else {
                    fputs("Invalid guide geometry (\(label))\n", stderr)
                    exit(1)
                }
                index += 1
                if index == scenarios.count { exit(0) }
                load()
            } catch {
                fputs("Guide probe failed (\(label)): \(error)\n", stderr)
                exit(2)
            }
        }
    }
}

let runner = MainActor.assumeIsolated { LayoutCheck() }
web.navigationDelegate = runner
DispatchQueue.main.async { runner.load() }
DispatchQueue.main.asyncAfter(deadline: .now() + 95) {
    fputs("Content popover probe did not complete; is the local Storybook running?\n", stderr)
    exit(3)
}
app.run()
