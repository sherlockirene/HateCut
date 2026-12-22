import { expect, it } from "vitest";
import { snapCutFrame, availableCutFrames, cutDisplayRange } from "./CutAudioWave";

it("shows the removed samples without confusing the visible original waveform with the adjustable window", () => {
  const plan = { display: { start: 0, end: 960000 }, original: { start: 480000, end: 960000 } };
  expect(cutDisplayRange(plan, "left", 456000)).toEqual({
    removed: { start: 456000, end: 960000 }, line: 47.5, left: 47.5, right: 100,
  });
  expect(cutDisplayRange({ ...plan, display: { start: 480000, end: 1000000 } }, "right", 960000).left).toBe(0);
  expect(cutDisplayRange({ ...plan, display: { start: 0, end: 960000 },
    original: { start: 240000, end: 480000 } }, "right", 576000)).toEqual({
    removed: { start: 240000, end: 576000 }, line: 60, left: 25, right: 60,
  });
  const group = { display: { start: 0, end: 960000 }, original: { start: 480000, end: 600000 },
    shade: { start: 480000, end: 880000 } };
  expect(cutDisplayRange(group, "left", 456000)).toEqual({
    removed: { start: 456000, end: 600000 }, line: 47.5, left: 47.5, right: 880000 * 100 / 960000,
  });
});
it("shrinks the removed zone only when either draft line moves toward deleted sound", () => {
  const plan = { display: { start: 0, end: 500 }, original: { start: 100, end: 400 } };
  expect(cutDisplayRange(plan, "left", 120)).toEqual({ removed: { start: 120, end: 400 }, line: 24, left: 24, right: 80 });
  expect(cutDisplayRange(plan, "left", 80)).toEqual({ removed: { start: 80, end: 400 }, line: 16, left: 16, right: 80 });
  expect(cutDisplayRange(plan, "right", 380)).toEqual({ removed: { start: 100, end: 380 }, line: 76, left: 20, right: 76 });
  expect(cutDisplayRange(plan, "right", 420)).toEqual({ removed: { start: 100, end: 420 }, line: 84, left: 20, right: 84 });
});

it("uses the displayed raw samples and only the authorised endpoint span", () => {
  const plan = { display: { start: 0, end: 480000 }, original: { start: 180000, end: 360000 },
    window: { start: 96000, end: 470000 } };
  expect(availableCutFrames(plan, "left")).toEqual({ start: 96000, end: 359999 });
  expect(availableCutFrames(plan, "right")).toEqual({ start: 180001, end: 470000 });
  expect(availableCutFrames({ ...plan, waveformSpan: { start: 144000, end: 240000 } }, "left"))
    .toEqual({ start: 144000, end: 240000 });
});

it("剪口吸附最近词边界，精调保留准确帧", () => {
  const words = [{start: 100, end: 180, text: "对"}];
  expect(snapCutFrame(177, words, 5)).toBe(180);
  expect(snapCutFrame(177, words, 0)).toBe(177);
});
