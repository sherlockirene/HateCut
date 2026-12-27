const $ = id => document.getElementById(id);
const status = $("status");
const words = $("words");
const seek = $("seek");
let key = sessionStorage.getItem("session");
let doc;
let busy = false;
let offline = false;
let context;
let playing;
let cursor;
let selected = [];
let cutAt;
let generation = 0;

async function request(path, data, signal = AbortSignal.timeout(25000)) {
  const response = await fetch("/" + path, {
    signal, headers: { "x-hatecut": key, "content-type": "application/json" },
    method: data === undefined ? "GET" : "POST", body: JSON.stringify(data),
  });
  if (response.status === 401 || response.status === 410) {
    stop();
    $("project").hidden = true;
    words.replaceChildren();
    doc = undefined;
    throw Error("请在桌面重新配对");
  }
  if (response.status === 422) throw Error("缺少准确音频边界，未删除");
  if (response.status === 409) throw Error("版本变化或操作不可用，请刷新");
  if (!response.ok) throw Error("请求失败，请刷新");
  return response;
}
function report(error) {
  status.textContent = error.message;
}
function clock(seconds) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}
function position(seconds) {
  seek.value = String(seconds);
  $("time").textContent = clock(+seek.value) + " / " + clock(+seek.max);
  const frame = seconds * doc.timeline.sampleRate;
  let low = 0, high = doc.words.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (doc.words[mid].endFrame <= frame) low = mid + 1;
    else high = mid;
  }
  const next = doc.words[low]?.startFrame <= frame ? words.children[low] : null;
  if (next === cursor) return;
  cursor?.classList.remove("active");
  cursor = next;
  cursor?.classList.add("active");
  if (cursor && playing && !selected.length) {
    const rect = cursor.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > innerHeight - 165) cursor.scrollIntoView({ block: "center" });
  }
}
function stop() {
  playing?.abort();
  playing = null;
  $("play").textContent = "播放";
}
async function play(from, until = +seek.max) {
  stop();
  const controller = new AbortController();
  playing = controller;
  const signal = controller.signal;
  const { revision } = doc;
  $("play").textContent = "暂停";
  try {
    context ??= new AudioContext();
    await context.resume();
    let at = 0;
    while (from < until && !signal.aborted) {
      const end = Math.min(until, from + 8);
      const response = await request("preview", {
        revision, start: Math.round(from * 1e6), end: Math.round(end * 1e6),
      }, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      if (signal.aborted) return;
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      const start = Math.max(at, context.currentTime);
      const base = from;
      node.start(start);
      const cancel = () => node.stop();
      signal.addEventListener("abort", cancel, { once: true });
      node.onended = () => signal.removeEventListener("abort", cancel);
      at = start + buffer.duration;
      const tick = () => {
        if (signal.aborted) return;
        const delta = context.currentTime - start;
        if (delta >= 0) position(Math.min(until, base + Math.min(delta, buffer.duration)));
        if (delta < buffer.duration) requestAnimationFrame(tick);
      };
      tick();
      from = end;
      while (!signal.aborted && context.currentTime < at - (from < until ? 4 : 0)) {
        await new Promise(resolve => setTimeout(resolve, 80));
      }
    }
  } catch (error) {
    if (!signal.aborted) report(error);
  } finally {
    if (playing === controller) stop();
  }
}
function render(next) {
  stop();
  doc = next;
  selected = [];
  $("remove").disabled = true;
  $("project").hidden = false;
  $("undo").disabled = !(doc.desktopCanUndo ?? doc.canUndo);
  $("redo").disabled = !(doc.desktopCanRedo ?? doc.canRedo);
  seek.max = String(doc.timeline.sampleCount / doc.timeline.sampleRate);
  $("play").disabled = !+seek.max;
  $("review").disabled = cutAt == null;
  const fragment = document.createDocumentFragment();
  doc.words.forEach((word, index) => {
    const span = document.createElement("span");
    span.textContent = word.text;
    span.dataset.index = index;
    if (word.paragraphStart && index) span.className = "paragraph";
    fragment.appendChild(span);
  });
  words.replaceChildren(fragment);
  $("hint").textContent = doc.words.length ? "点文字试听，长按或拖选文字后删除" : "暂无文字稿";
  $("cuts").replaceChildren();
  for (const trace of doc.editTraces ?? []) {
    if (!trace.deleteId || trace.canRestore === false) continue;
    const restore = document.createElement("button");
    restore.textContent = "恢复 · " + trace.text;
    restore.onclick = () => edit({ op: "restore", id: trace.deleteId });
    $("cuts").appendChild(restore);
  }
  position(+seek.value);
  status.textContent = "已连接 · 版本 " + doc.revision;
}
async function refresh() {
  const current = ++generation;
  const next = await (await request("document")).json();
  if (current === generation) render(next);
}
async function edit(action) {
  if (busy || !doc) return;
  busy = true;
  stop();
  ++generation;
  try {
    await request("edit", { revision: doc.revision, ...action });
    cutAt = action.op === "delete" ? action.selection[0].startFrame / doc.timeline.sampleRate : null;
    await refresh();
    if (cutAt != null) position(cutAt);
  } catch (error) {
    report(error);
    offline = true;
  } finally {
    busy = false;
  }
}
document.addEventListener("selectionchange", () => {
  const selection = getSelection();
  selected = [];
  $("remove").disabled = true;
  if (!doc || !selection.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!words.contains(range.commonAncestorContainer)) return;
  const first = range.startContainer.parentElement?.dataset.index;
  const last = range.endContainer.parentElement?.dataset.index;
  if (first == null || last == null) return;
  stop();
  for (let i = +first; i <= +last; i++) {
    const word = doc.words[i];
    const from = i === +first ? range.startOffset : 0;
    const to = i === +last ? range.endOffset : word.text.length;
    if (from < to) selected.push({ ...word, from, to });
  }
  $("remove").disabled = !selected.length;
});
words.onclick = event => {
  const word = doc.words[event.target.dataset.index];
  if (word && getSelection().isCollapsed) play(word.startFrame / doc.timeline.sampleRate);
};
$("remove").onpointerdown = event => event.preventDefault();
$("remove").onclick = () => {
  if (selected.length) edit({ op: "delete", selection: selected });
};
$("undo").onclick = () => edit({ op: "undo" });
$("redo").onclick = () => edit({ op: "redo" });
$("review").onclick = () => play(Math.max(0, cutAt - 2), Math.min(cutAt + 2, +seek.max));
$("play").onclick = () => playing ? stop() : play(+seek.value >= +seek.max ? 0 : +seek.value);
seek.oninput = () => { stop(); position(+seek.value); };
$("sync").onclick = () => refresh().catch(report);

async function poll() {
  try {
    if (!doc || busy || document.hidden) return;
    const current = generation;
    const changed = await (await request("changed", doc.change)).json();
    if (current !== generation || busy) return;
    if (changed && selected.length) status.textContent = "工程有更新，请刷新";
    else if (changed || offline) await refresh();
    offline = false;
  } catch (error) {
    offline = true;
    if (doc) status.textContent = "连接中断，正在重试";
    else report(error);
  } finally {
    setTimeout(poll, offline ? 5000 : 2500);
  }
}
async function connect() {
  if (location.hash) {
    key = location.hash.slice(1);
    history.replaceState(null, "", "/");
    key = await (await request("pair", {})).text();
    sessionStorage.setItem("session", key);
  }
  await refresh();
}
connect().catch(report).finally(poll);
