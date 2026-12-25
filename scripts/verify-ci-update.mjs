// Exercise the exact local release verifier without changing its configured key.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { updateFiles, verifyNamedUpdate } from "./update-package.mjs";

const [, , file, version, arch = "arm64"] = process.argv;
assert.ok(["arm64", "x64", "windows"].includes(arch));
const { signature, trial, publicKey } = JSON.parse(readFileSync(0, "utf8"));
const archive = readFileSync(file);
const target = { version, arch };
if (arch === "windows") {
  assert.equal(trial, null);
  assert.ok(publicKey?.trim());
  const name = `HateCut_${version}_x64-setup.exe`;
  assert.equal(basename(file), name);
  verifyNamedUpdate(name, version, archive, signature, publicKey.trim());
} else if (trial === null) {
  updateFiles(target, archive, signature, publicKey);
} else {
  assert.throws(() => updateFiles(target, archive, signature, publicKey), "Test key must not match the app");
  const cwd = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), "updater-trial-"));
  try {
    mkdirSync(join(fixture, "src-tauri"));
    writeFileSync(join(fixture, "src-tauri/tauri.conf.json"),
      JSON.stringify({ plugins: { updater: { pubkey: trial } } }));
    process.chdir(fixture);
    updateFiles(target, archive, signature);
    const changed = Buffer.from(archive);
    changed[0] ^= 1;
    assert.throws(() => updateFiles(target, changed, signature));
    assert.throws(() => updateFiles({ ...target, arch: arch === "x64" ? "arm64" : "x64" }, archive, signature));
    assert.throws(() => updateFiles({ ...target, version: version + ".1" }, archive, signature));
    console.log("Trial signature verified. Rejected by app key, tampered archive, wrong architecture and wrong version.");
  } finally {
    process.chdir(cwd);
    rmSync(fixture, { recursive: true, force: true });
  }
}
