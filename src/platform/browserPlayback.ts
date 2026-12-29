import type { PlaybackStatus, StartPlayback } from "./nativePlayback";
import { documents } from "./editorTransport";
import { request } from "./remoteSession";

// The shared playback hook owns cursor mapping, seeks and pause/resume.
// This adapter only schedules the selected revision on the browser output.
type Output = {
  id: number;
  abort: AbortController;
  state: PlaybackStatus;
  queued: { when: number; start: number; end: number; node: AudioBufferSourceNode }[];
};
let context: AudioContext | undefined;
let active: Output | undefined;
type MediaSession = { type: string };
let restoreSession: (() => void) | undefined;

function audioOutput() {
  if (context && context.state !== "closed") return context;
  const session = (globalThis.navigator as Navigator & { audioSession?: MediaSession })?.audioSession;
  if (session && !restoreSession) {
    const previous = session.type;
    try {
      session.type = "playback";
      restoreSession = () => { if (session.type === "playback") session.type = previous; };
    } catch { /* Optional on WebKit. Keep the standard Web Audio path. */ }
  }
  context = new AudioContext();
  return context;
}

// Run before any async project refresh can consume the gesture.
export function activateBrowserAudio() {
  try {
    const ctx = audioOutput();
    if (ctx.state !== "running") void Promise.resolve(ctx.resume()).catch(() => {});
  } catch { /* start() reports failures through the normal playback controls. */ }
}

async function resume(ctx: AudioContext) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const blocked = Error("浏览器未启动音频，请回到前台并再次轻点播放。");
  try {
    await Promise.race([ctx.resume(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(blocked), 3000);
    })]);
    if (ctx.state && ctx.state !== "running") throw blocked;
  } catch { throw blocked; }
  finally { clearTimeout(timer); }
}
const buffers = new Map<string, AudioBuffer>();
// Grid positions are timeline microseconds. Never round the user's cursor.
const maxBytes = 16 * 1024 * 1024;
let used = 0;
let opusFailed = false;
function supportsOpus() {
  return !opusFailed && !!document.createElement("audio").canPlayType("audio/ogg; codecs=opus");
}
function remember(key: string, buffer: AudioBuffer) {
  const bytes = (b: AudioBuffer) => b.length * b.numberOfChannels * 4;
  const previous = buffers.get(key);
  if (previous) used -= bytes(previous);
  buffers.delete(key);
  buffers.set(key, buffer);
  used += bytes(buffer);
  while (used > maxBytes || buffers.size > 32) {
    const [oldest, value] = buffers.entries().next().value!;
    used -= bytes(value);
    buffers.delete(oldest);
  }
}

function block(plan: StartPlayback["request"], head: number, limit: number) {
  const compressed = plan.endUs == null && supportsOpus();
  // Explicit auditions render only the selection. Avoid long raw PCM transfers.
  const width = compressed ? 2_000_000 : 1_000_000;
  const start = plan.endUs == null ? Math.floor(head / width) * width : head;
  return { start, end: Math.min(limit, start + width), compressed };
}

export function status(id: number): PlaybackStatus | null {
  if (!active || active.id !== id) return null;
  const { queued, state } = active;
  const now = context?.currentTime ?? 0;
  if (state.phase === "playing" && context?.state && context.state !== "running") {
    state.phase = "failed";
    state.error = Error("音频输出已中断，请再次轻点播放。");
  }
  for (const part of queued) {
    if (part.when > now) break;
    state.positionUs = Math.min(part.end, part.start + Math.round((now - part.when) * 1e6));
  }
  return { ...state };
}

export function stop(id: number) {
  const snapshot = status(id);
  if (active?.id === id) {
    active.abort.abort();
    for (const { node } of active.queued) node.stop();
    active = undefined;
  }
  return snapshot;
}

export function clearBrowserAudio() {
  clearTimeout(timer);
  warm?.abort.abort();
  warm = undefined;
  if (active) stop(active.id);
  buffers.clear();
  used = 0;
  opusFailed = false;
  void context?.close();
  context = undefined;
  try { restoreSession?.(); } finally { restoreSession = undefined; }
}

async function fetchChunk(path: string, range: object, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const res = await request(path, "preview", range, AbortSignal.any([signal, AbortSignal.timeout(10000)]));
      return { res, bytes: await res.arrayBuffer() };
    } catch (error) {
      signal.throwIfAborted();
      const status = (error as { status?: number })?.status;
      const transient = error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")
        || [408, 429, 502, 503, 504].includes(status ?? 0);
      if (!transient || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt ? 700 : 200));
    }
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let warm: { key: string; abort: AbortController; result: Promise<AudioBuffer | undefined> } | undefined;

function cacheKey(input: StartPlayback, range: ReturnType<typeof block>) {
  return JSON.stringify([input.path, input.request.audioRevision, range.start, range.end, range.compressed]);
}

export function prefetchBrowserAudio(path: string, startUs: number) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const doc = documents.get(path);
    const connection = (globalThis.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })?.connection;
    if (!doc || document.hidden || connection?.saveData || connection?.effectiveType?.includes("2g")
      || active && ["preparing", "playing"].includes(active.state.phase)) return;
    const limit = Math.round(doc.timeline.sampleCount * 1e6 / doc.timeline.sampleRate);
    if (!(startUs >= 0 && startUs < limit)) return;
    const input = { path, id: 0, assetId: null, request: { revision: doc.revision,
      audioRevision: doc.audioRevision ?? doc.revision, startUs, original: false, stream: null } };
    const range = block(input.request, startUs, limit);
    const key = cacheKey(input, range);
    if (key === warm?.key) return;
    warm?.abort.abort();
    if (!range.compressed || buffers.has(key)) return;
    const abort = new AbortController();
    const result = Promise.resolve().then(() => chunk(context ?? new OfflineAudioContext(2, 1, 48000),
      input, range, abort.signal)).catch(() => undefined).finally(() => {
      if (warm?.abort === abort) warm = undefined;
    });
    warm = { key, abort, result };
  }, 350);
}

async function chunk(ctx: BaseAudioContext, input: StartPlayback, { start, end, compressed }: ReturnType<typeof block>, signal: AbortSignal) {
  const { path, request: plan } = input;
  const key = cacheKey(input, { start, end, compressed });
  if (warm && warm.abort.signal !== signal) {
    const pending = warm;
    warm = undefined;
    if (pending.key === key) {
      const cancel = () => pending.abort.abort();
      signal.addEventListener("abort", cancel, { once: true });
      const buffer = await pending.result;
      signal.removeEventListener("abort", cancel);
      signal.throwIfAborted();
      if (buffer) return buffer;
    } else pending.abort.abort();
  }
  const hit = buffers.get(key);
  if (hit) {
    buffers.delete(key);
    buffers.set(key, hit);
    return hit;
  }
  const decode = async (opus: boolean): Promise<AudioBuffer> => {
    const { res, bytes } = await fetchChunk(path, { revision: plan.revision, start, end, compressed: opus }, signal);
    signal.throwIfAborted();
    let buffer: AudioBuffer;
    try {
      buffer = await ctx.decodeAudioData(bytes);
    } catch {
      signal.throwIfAborted();
      if (opus) { opusFailed = true; return decode(false); }
      throw Error("浏览器无法解码试听音频，请刷新页面后重新播放。");
    }
    signal.throwIfAborted();
    if (opus && Math.abs(buffer.duration - (end - start) / 1e6) > .002) {
      opusFailed = true;
      return decode(false);
    }
    console.debug("[HateCut] 试听", res.headers?.get("content-type"), buffer.duration, ctx.state);
    return buffer;
  };
  const buffer = await decode(compressed);
  signal.throwIfAborted();
  remember(key, buffer);
  return buffer;
}

async function schedule(ctx: AudioContext, input: StartPlayback, output: Output, limit: number) {
  const { signal } = output.abort;
  await resume(ctx);
  if (signal.aborted) return;
  let head = input.request.startUs;
  let next = 0;
  let lead = 2;
  while (head < limit && !signal.aborted) {
    const range = block(input.request, head, limit);
    const { start, end } = range;
    const started = performance.now();
    const buffer = await chunk(ctx, input, range, signal);
    if (signal.aborted) return;
    lead = Math.min(8, Math.max(2, lead * .9, (performance.now() - started) / 400));
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    const when = Math.max(ctx.currentTime, next);
    if (next && when > next + .01) output.state.underruns = (output.state.underruns ?? 0) + 1;
    node.start(when, (head - start) / 1e6, (end - head) / 1e6);
    output.queued.push({ node, start: head, end, when });
    output.state.phase = "playing";
    node.onended = () => {
      node.disconnect();
      if (signal.aborted || output.state.phase === "failed") return;
      output.queued = output.queued.filter(item => item.node !== node);
      output.state.positionUs = end;
      if (end === limit) output.state.phase = "finished";
      else if (!output.queued.length) output.state.phase = "preparing";
    };
    next = when + (end - head) / 1e6;
    head = end;
    while (!signal.aborted && head < limit && ctx.currentTime < next - lead) await new Promise(resolve => setTimeout(resolve, 80));
  }
}

export function start(input: StartPlayback) {
  clearTimeout(timer);
  if (active) stop(active.id);
  const doc = documents.get(input.path);
  if (!doc || input.assetId) return Promise.reject(Error("请在主序列中试听"));
  const limit = Math.min(input.request.endUs ?? Infinity, Math.round(doc.timeline.sampleCount * 1e6 / doc.timeline.sampleRate));
  if (input.request.startUs >= limit) return Promise.reject(Error("已到达音频末尾"));
  const ctx = audioOutput();
  const output: Output = { id: input.id, abort: new AbortController(), queued: [],
    state: { phase: "preparing", positionUs: input.request.startUs, revision: input.request.revision, caching: [] } };
  active = output;
  void schedule(ctx, input, output, limit).catch(error => {
    if (!output.abort.signal.aborted) {
      console.debug("[HateCut] 播放失败", ctx.state, error?.name);
      output.state.phase = "failed";
      output.state.error = error?.code === "PROJECT_CHANGED" ? { code: "VERSION_CONFLICT" } : error;
    }
  });
  return Promise.resolve();
}
