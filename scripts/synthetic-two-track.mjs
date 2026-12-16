// One second of entirely generated two-lane PCM, used only for release smoke tests.
// Keep this independent of Homebrew and of optional FFmpeg lavfi support.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

const bytes = (...items) => Buffer.concat(items);
function size(length) {
  let width = 1;
  while (length >= 2 ** (width * 7) - 1) width++;
  assert.ok(width <= 4);
  const out = Buffer.alloc(width);
  out.writeUIntBE(length, 0, width);
  out[0] |= 1 << (8 - width);
  return out;
}
function element(id, payload) {
  return bytes(Buffer.from(id, "hex"), size(payload.length), payload);
}
function uint(n) {
  const width = n <= 0xff ? 1 : n <= 0xffff ? 2 : n <= 0xffffff ? 3 : 4;
  const out = Buffer.alloc(width);
  out.writeUIntBE(n, 0, width);
  return out;
}
const set = (id, n) => element(id, uint(n));
const text = (id, str) => element(id, Buffer.from(str));
const real = (id, n) => {
  const out = Buffer.alloc(8);
  out.writeDoubleBE(n);
  return element(id, out);
};
const master = (id, ...rows) => element(id, bytes(...rows));
const track = id => master("ae", set("d7", id), set("73c5", id), set("83", 2),
  text("86", "A_PCM/INT/LIT"), master("e1", real("b5", 48000), set("9f", 1), set("6264", 16)));
const block = (id, batch) => {
  const head = Buffer.alloc(4);
  head[0] = 0x80 | id;
  head.writeInt16BE(batch * 100, 1);
  head[3] = 0x80;
  const pcm = Buffer.alloc(9600);
  const frequency = id === 1 ? 440 : 880;
  for (let index = 0; index < 4800; index++) {
    pcm.writeInt16LE(Math.round(16000 * Math.sin((index + batch * 4800) * frequency * Math.PI / 24000)),
      index * 2);
  }
  return element("a3", bytes(head, pcm));
};
export function writeSyntheticTwoTrack(path) {
  const file = bytes(
    master("1a45dfa3", set("4286", 1), set("42f7", 1), set("42f2", 4), set("42f3", 8),
      text("4282", "matroska"), set("4287", 4), set("4285", 2)),
    master("18538067",
      master("1549a966", set("2ad7b1", 1000000), real("4489", 1000), text("4d80", "HateCut"),
        text("5741", "HateCut")),
      master("1654ae6b", track(1), track(2)),
      master("1f43b675", set("e7", 0), ...Array.from({length: 10}, (_, i) => [block(1, i), block(2, i)]).flat())));
  writeFileSync(path, file, {flag: "wx"});
}
