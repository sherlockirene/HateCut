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
    method: data === undefined ? "GET" : "POST", body: data instanceof File ? data : JSON.stringify(data),
  });
  if (response.status === 401 || response.status === 410) {
    stop();
    $("project").hidden = true;
    words.replaceChildren();
    doc = undefined;
    throw Error("请在桌面重新配对");
  }
  if (response.status === 415) throw Error("请使用 WAV、MP3、M4A 或 FLAC 录音");
  if (response.status === 413) throw Error("上传超过大小限制");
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
async function play(from, until = +seek.max, deletion) {
  stop();
  const controller = new AbortController();
  playing = controller;
  const signal = controller.signal;
  const { revision, timeline: { sampleRate } } = doc;
  $("play").textContent = "暂停";
  try {
    context ??= new AudioContext();
    await context.resume();
    let at = 0;
    while (from < until && !signal.aborted) {
      const end = Math.min(until, from + 8);
      const response = await request(deletion ? "deleted" : "preview", deletion ? {
        revision, input: { deleteId: deletion, range: {
          start: Math.round(from * sampleRate), end: Math.round(end * sampleRate),
        } },
      } : {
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
      if (!deletion) tick();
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
  $("new").textContent = key === sessionStorage.getItem("child") ? "返回原项目" :
    sessionStorage.getItem("child") ? "打开上传的录音" : "上传新录音";
  $("undo").disabled = !(doc.desktopCanUndo ?? doc.canUndo);
  $("redo").disabled = !(doc.desktopCanRedo ?? doc.canRedo);
  seek.max = String(doc.timeline.sampleCount / doc.timeline.sampleRate);
  $("play").disabled = !+seek.max && !doc.editTraces?.some(t => t.audioFrames);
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
    if (trace.audioFrames) {
      const listen = document.createElement("button");
      listen.textContent = "试听已删除片段 · " + clock(trace.audioFrames / doc.timeline.sampleRate);
      listen.onclick = () => play(0, trace.audioFrames / doc.timeline.sampleRate, trace.deleteId);
      $("cuts").appendChild(listen);
    }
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
    if (current === generation && key === sessionStorage.getItem("child")) await progress();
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
    sessionStorage.removeItem("child");
    sessionStorage.removeItem("root");
    key = location.hash.slice(1);
    history.replaceState(null, "", "/");
    key = await (await request("pair", {})).text();
    sessionStorage.setItem("root", key);
    sessionStorage.setItem("session", key);
  }
  await refresh();
}
connect().catch(report).finally(poll);

async function progress() {
  const current = generation;
  const { state, jobs } = await (await request("progress")).json();
  if (current !== generation) return;
  const sum = field => jobs.reduce((n, job) => n + (job[field] ?? 0), 0);
  const done = sum("done");
  const pending = sum("queued") + sum("running");
  const failed = sum("failed");
  const label = jobs.some(job => job.paused) ? "已暂停" : "语音处理";
  $("progress").textContent = failed ? "部分任务失败，请在桌面检查" :
    state === "running" || pending ? label + " · " + done + " / " + (done + pending) :
    state === "done" ? "语音处理完成" :
    state === "idle" ? "" : "录音已保存，请在桌面检查模型和转写任务 · " + state;
}
async function switchProject(next) {
  stop();
  cutAt = null;
  seek.value = "0";
  const old = key;
  key = next;
  $("project").hidden = true;
  try {
    await refresh();
    sessionStorage.setItem("session", next);
    $("progress").textContent = "";
  } catch (error) {
    key = old;
    await refresh();
    throw error;
  }
}
$("new").onclick = async () => {
  if (busy) return;
  const child = sessionStorage.getItem("child");
  if (!child) return $("audio").click();
  busy = true;
  try {
    await switchProject(child === key ? sessionStorage.getItem("root") : child);
  } catch (error) {
    report(error);
  } finally {
    busy = false;
  }
};
$("audio").onchange = async event => {
  const file = event.target.files[0];
  if (!file || busy) return;
  event.target.value = "";
  if (file.size > 512 * 1024 * 1024) return report(Error("录音超过 512 MiB"));
  if (!confirm("在桌面新建独立工程并开始转写？每次共享可上传一份录音。")) return;
  busy = true;
  stop();
  status.textContent = "正在上传…";
  try {
    const child = await (await request("upload", file, AbortSignal.timeout(1800000))).json();
    sessionStorage.setItem("child", child.key);
    await switchProject(child.key);
  } catch (error) {
    report(error);
  } finally {
    busy = false;
  }
};
$("export").onclick = async () => {
  if (busy || !doc) return;
  busy = true;
  status.textContent = "正在导出…";
  try {
    const handle = window.showSaveFilePicker && await window.showSaveFilePicker({ suggestedName: "HateCut.wav" });
    const response = await request("export", doc.revision, AbortSignal.timeout(1800000));
    if (handle) {
      await response.body.pipeTo(await handle.createWritable());
    } else {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = "HateCut.wav";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }
    status.textContent = "已导出 · WAV";
  } catch (error) {
    report(error);
  } finally {
    busy = false;
  }
};
