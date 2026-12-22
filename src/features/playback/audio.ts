import { AudioSession } from "./audioSession";
import { useCallback, useEffect, useRef, useState } from "react";
import { renderChannel, type Span } from "../timeline/timeline";

export function useAudio(supplied?: AudioBuffer, active = true) {
  const [session] = useState(() => new AudioSession());
  const frame = useRef(0);
  const buffer = supplied ?? null;
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState("");
  const [position, setPosition] = useState(0);

  useEffect(() => {
    if (!active) {
      setPlaying("");
      return;
    }
    return () => {
      cancelAnimationFrame(frame.current);
      session.close();
    };
  }, [active, supplied, session]);

  const stop = useCallback(() => {
    session.stop();
    cancelAnimationFrame(frame.current);
    setPlaying("");
  }, [session]);

  async function play(key: string, spans: Span[], offset = 0) {
    cancelAnimationFrame(frame.current);
    setPlaying("");
    if (!buffer || !spans.length) return session.stop();
    try {
      await session.play(audio => {
        const samples = renderChannel(buffer, spans);
        if (!samples.length) return;
        const clip = audio.createBuffer(buffer.numberOfChannels, samples.length, buffer.sampleRate);
        clip.copyToChannel(samples, 0);
        for (let channel = 1; channel < buffer.numberOfChannels; channel++) {
          clip.copyToChannel(renderChannel(buffer, spans, channel), channel);
        }
        return clip;
      }, stop, audio => {
        const started = audio.currentTime;
        setPlaying(key);
        setPosition(offset);
        function follow() {
          setPosition(offset + audio.currentTime - started);
          frame.current = requestAnimationFrame(follow);
        }
        frame.current = requestAnimationFrame(follow);
      });
    } catch {
      setError("播放失败。请重新加载后再试。");
    }
  }

  return { buffer, error, playing, position, play, stop };
}
