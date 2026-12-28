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
const windowUs = 6_000_000;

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
  if (active) stop(active.id);
  buffers.clear();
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

async function chunk(ctx: AudioContext, input: StartPlayback, start: number, end: number, signal: AbortSignal) {
  const { path, request: plan } = input;
  const compressed = plan.endUs == null && !!document.createElement("audio").canPlayType("audio/ogg; codecs=opus");
  const key = JSON.stringify([path, plan.audioRevision, start, end, compressed]);
  const hit = buffers.get(key);
  if (hit) return hit;
  const decode = async (opus: boolean): Promise<AudioBuffer> => {
    const { res, bytes } = await fetchChunk(path, { revision: plan.revision, start, end, compressed: opus }, signal);
    signal.throwIfAborted();
    let buffer: AudioBuffer;
    try {
      buffer = await ctx.decodeAudioData(bytes);
    } catch {
      signal.throwIfAborted();
      if (opus) return decode(false);
      throw Error("浏览器无法解码试听音频，请刷新页面后重新播放。");
    }
    if (opus && Math.abs(buffer.duration - (end - start) / 1e6) > .002) return decode(false);
    console.debug("[HateCut] 试听", res.headers?.get("content-type"), buffer.duration, ctx.state);
    return buffer;
  };
  const buffer = await decode(compressed);
  signal.throwIfAborted();
  buffers.set(key, buffer);
  if (buffers.size > 8) buffers.delete(buffers.keys().next().value!);
  return buffer;
}

async function schedule(ctx: AudioContext, input: StartPlayback, output: Output, limit: number) {
  const { signal } = output.abort;
  await resume(ctx);
  if (signal.aborted) return;
  let head = input.request.startUs;
  let next = 0;
  let lead = 6;
  while (head < limit && !signal.aborted) {
    const end = Math.min(limit, head + windowUs);
    const started = performance.now();
    const buffer = await chunk(ctx, input, head, end, signal);
    if (signal.aborted) return;
    lead = Math.min(12, Math.max(6, lead * .9, (performance.now() - started) / 500));
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    const when = Math.max(ctx.currentTime, next);
    if (next && when > next + .01) output.state.underruns = (output.state.underruns ?? 0) + 1;
    node.start(when, 0, (end - head) / 1e6);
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
