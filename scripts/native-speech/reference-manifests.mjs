// Prepare deterministic UNSIGNED reference metadata, not a production catalog.
// The exact byte sequence can be verified by an isolated signer, never by reserialization.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { groups, writePayload } from "./manifest.mjs";

const reviewedArch = ["x86_64", "aarch64"];
const runtimeNames = groups.speech.slice(0, 3);
const local = ["tokens.txt", "vad.onnx"];
const other = ["model.int8.onnx", "punc.onnx", "align.onnx"];

export async function referenceManifests(root, arch, out) {
  assert.ok(reviewedArch.includes(arch));
  const input = JSON.parse(readFileSync(join(root, "entries.json"), "utf8"));
  assert.deepEqual(input.runtime.map(row => row.name), runtimeNames);
  assert.deepEqual(Object.keys(input.models).sort(), [...other].sort());
  const entries = Object.fromEntries(input.runtime.map(row => [row.name, row]));
  for (const name of other) entries[name] = input.models[name];
  for (const name of local) {
    const group = "speech";
    entries[name] = await writePayload(group, name, join(root, "files"), out);
  }
  for (const [name, row] of Object.entries(entries)) {
    assert.equal(row.name, name);
    assert.ok(Number.isSafeInteger(row.size) && row.size >= 1 && row.size <= 4_000_000_000);
    assert.ok(Number.isSafeInteger(row.packed) && row.packed >= 1 && row.packed <= 4_000_000_000);
    assert.match(row.sha256, /^[a-f0-9]{64}$/);
  }

  return Object.fromEntries(["speech", "punctuate"].map(id => [
    id, Buffer.from(JSON.stringify({ id, version: "0.1.0", arch, purpose: "reference-only",
      files: groups[id].map(name => entries[name]) })),
  ]));
}

if (import.meta.main) {
  const [root, arch, dest] = process.argv.slice(2);
  const parent = realpathSync(dirname(resolve(dest)));
  const cwd = realpathSync(".");
  assert.ok(parent !== cwd && !parent.startsWith(cwd + sep), "use output outside the source checkout");
  const out = join(parent, basename(dest));
  mkdirSync(out, { mode: 0o700 });
  const bodies = await referenceManifests(resolve(root), arch, out);
  for (const [id, body] of Object.entries(bodies)) writeFileSync(join(out, id + ".unsigned.json"), body, { flag: "wx" });
  console.log("Reference-only unsigned manifest candidates; not exported or production-enabled:", arch);
}
