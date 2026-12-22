// One owner per player. Invalidate pending resume, render and decode operations
// together, even when the underlying work cannot be aborted.
export class AudioSession {
  private context?: AudioContext;
  private node?: AudioBufferSourceNode;
  private request = 0;
  private queued = new Set<AudioBufferSourceNode>();
  constructor(private readonly rate?: number) {}

  // Freeze the audio clock, including the next scheduled page.
  pause() { return this.context?.suspend(); }
  resume() { return this.context?.resume(); }

  stop() {
    this.request++;
    for (const page of this.queued) {
      page.onended = null;
      page.stop();
      page.disconnect();
    }
    this.queued.clear();
    const node = this.node;
    this.node = undefined;
    if (!node) return;
    node.onended = null;
    node.stop();
    node.disconnect();
  }

  close() {
    this.stop();
    if (this.context) void this.context.close().catch(() => {});
    this.context = undefined;
  }

  // Keep at most two pages scheduled. Decode the next while this one
  // plays, and schedule on the audio clock rather than a JS timer.
  async playPages(load: (audio: AudioContext) => Promise<{ buffer: AudioBuffer; frames: number; more: boolean }>,
    ended: () => void, started: () => void) {
    this.stop();
    const id = this.request;
    const audio = this.context ??= new AudioContext({ sampleRate: this.rate });
    let next = 0;
    let previous: Promise<void> | undefined;
    try {
      await audio.resume();
      while (id === this.request) {
        const { buffer, frames, more } = await load(audio);
        if (id !== this.request) return;
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(audio.destination);
        this.queued.add(node);
        const finished = new Promise<void>(resolve => {
          node.onended = () => {
            this.queued.delete(node);
            node.disconnect();
            resolve();
            if (!more && id === this.request) ended();
          };
        });
        next = Math.max(audio.currentTime, next);
        node.start(next, 0, frames / buffer.sampleRate);
        next += frames / buffer.sampleRate;
        started();
        if (!more) return;
        if (previous) await previous;
        previous = finished;
      }
    } catch (error) {
      if (id === this.request) { this.stop(); throw error; }
    }
  }

  async play(
    prepare: (audio: AudioContext, current: () => boolean) => AudioBuffer | undefined | Promise<AudioBuffer | undefined>,
    ended: () => void,
    started?: (audio: AudioContext) => void,
  ) {
    this.stop();
    const id = this.request;
    const current = () => id === this.request;
    try {
      const audio = this.context ??= new AudioContext();
      await audio.resume();
      if (!current()) return;
      const buffer = await prepare(audio, current);
      if (!buffer || !current()) return;
      const node = audio.createBufferSource();
      node.buffer = buffer;
      node.connect(audio.destination);
      this.node = node;
      node.onended = () => {
        if (!current()) return;
        node.disconnect();
        this.node = undefined;
        ended();
      };
      node.start();
      started?.(audio);
    } catch (error) {
      if (current()) throw error;
    }
  }
}
