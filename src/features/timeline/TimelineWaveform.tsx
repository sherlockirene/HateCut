import { useEffect, useRef } from "react";
import WaveSurfer from "wavesurfer.js";

export function TimelineWaveform({ levels, length, active }: { levels: readonly number[]; length: number; active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current || !levels.length || !length) return;
    const surface = host.current;
    let color = getComputedStyle(surface).color;
    let height = surface.clientHeight;
    const wave = WaveSurfer.create({
      container: surface, peaks: [Float32Array.from(levels)], duration: length,
      height, cursorWidth: 0,
      waveColor: color, progressColor: color,
      interact: false, hideScrollbar: true,
    });
    const theme = new MutationObserver(() => {
      const next = getComputedStyle(surface).color;
      if (next === color) return;
      color = next;
      wave.setOptions({ waveColor: color, progressColor: color });
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    let resizeTimer: number | undefined;
    const resize = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      if (surface.clientHeight === height) return;
      resizeTimer = window.setTimeout(() => {
        height = surface.clientHeight;
        wave.setOptions({ height });
      }, 80);
    });
    resize.observe(surface);
    return () => {
      window.clearTimeout(resizeTimer);
      resize.disconnect();
      theme.disconnect();
      wave.destroy();
    };
  }, [levels, length, active]);
  return <div ref={host} className="timeline-signal" data-active={active} aria-hidden="true" />;
}
