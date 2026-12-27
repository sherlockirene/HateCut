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
const buffers = new Map<string, AudioBuffer>();
const windowUs = 6_000_000;

export function status(id: number): PlaybackStatus | null {
  if (!active || active.id !== id) return null;
  const { queued, state } = active;
  const now = context?.currentTime ?? 0;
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
}

async function chunk(ctx: AudioContext, input: StartPlayback, start: number, end: number, signal: AbortSignal) {
  const { path, request: plan } = input;
  const compressed = plan.endUs == null && !!document.createElement("audio").canPlayType("audio/ogg; codecs=opus");
  const key = JSON.stringify([path, plan.audioRevision, start, end, compressed]);
  const hit = buffers.get(key);
  if (hit) return hit;
  const decode = async (compressed: boolean) => {
    const res = await request(path, "preview", { revision: plan.revision, start, end, compressed },
      AbortSignal.any([signal, AbortSignal.timeout(20000)]));
    return ctx.decodeAudioData(await res.arrayBuffer());
  };
  let buffer: AudioBuffer;
  try {
    buffer = await decode(compressed);
    if (Math.abs(buffer.duration - (end - start) / 1e6) > .002 && compressed) buffer = await decode(false);
  } catch (error) {
    if (signal.aborted || !compressed || !(error instanceof DOMException) || error.name !== "EncodingError") throw error;
    buffer = await decode(false);
  }
  signal.throwIfAborted();
  buffers.set(key, buffer);
  if (buffers.size > 8) buffers.delete(buffers.keys().next().value!);
  return buffer;
}

async function schedule(ctx: AudioContext, input: StartPlayback, output: Output, limit: number) {
  const { signal } = output.abort;
  await ctx.resume();
  let head = input.request.startUs;
  let next = 0;
  while (head < limit && !signal.aborted) {
    const end = Math.min(limit, head + windowUs);
    const buffer = await chunk(ctx, input, head, end, signal);
    if (signal.aborted) return;
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    const when = Math.max(ctx.currentTime, next);
    if (next && when > next + .01) output.state.underruns = (output.state.underruns ?? 0) + 1;
    node.start(when, 0, (end - head) / 1e6);
    output.queued.push({ node, start: head, end, when });
    output.state.phase = "playing";
    node.onended = () => {
      output.queued = output.queued.filter(item => item.node !== node);
      output.state.positionUs = end;
      if (end === limit) output.state.phase = "finished";
      else if (!output.queued.length) output.state.phase = "preparing";
    };
    next = when + (end - head) / 1e6;
    head = end;
    while (!signal.aborted && head < limit && ctx.currentTime < next - 3) await new Promise(resolve => setTimeout(resolve, 80));
  }
}

export function start(input: StartPlayback) {
  if (active) stop(active.id);
  const doc = documents.get(input.path);
  if (!doc || input.assetId) return Promise.reject(Error("请在主序列中试听"));
  const limit = Math.min(input.request.endUs ?? Infinity, Math.round(doc.timeline.sampleCount * 1e6 / doc.timeline.sampleRate));
  if (input.request.startUs >= limit) return Promise.reject(Error("已到达音频末尾"));
  context ??= new AudioContext();
  const output: Output = { id: input.id, abort: new AbortController(), queued: [],
    state: { phase: "preparing", positionUs: input.request.startUs, revision: input.request.revision, caching: [] } };
  active = output;
  void schedule(context, input, output, limit).catch(error => {
    if (!output.abort.signal.aborted) {
      output.state.phase = "failed";
      output.state.error = error?.code === "PROJECT_CHANGED" ? { code: "VERSION_CONFLICT" } : error;
    }
  });
  return Promise.resolve();
}
