import { test, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { inventory, notices } from "./public-runtime.mjs";

const files = ["podcast-speech", "libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib", "vad.onnx"];
for (const [arch, sdk, ort] of [
  ["x86_64", "v2.0.4", "v1.28.2"],
  ["aarch64", "v1.13.4", "v1.24.4"],
]) {
  test(arch + " chooses the matching upstream license notices", () => {
    const terms = notices(arch);
    expect(terms).toHaveLength(5);
    expect(terms[0].url).toContain("/sherpa-onnx/" + sdk + "/");
    expect(terms[2].url).toContain("/onnxruntime/" + ort + "/ThirdPartyNotices.txt");
    expect(terms.every(e => /^[0-9a-f]{64}$/.test(e.sha256))).toBe(true);
  });
}

test("unsigned partial runtime inventory is stable and omits installable manifests and held weights", async () => {
  const root = mkdtempSync(join(tmpdir(), "runtime-spec-"));
  try {
    for (const dir of ["native", "a", "b"]) mkdirSync(join(root, dir));
    for (const file of files) writeFileSync(join(root, "native", file), "fictitious " + file);
    const build = output => inventory(join(root, "native"), join(root, output), "x86_64", notices("x86_64"));
    const candidate = await build("a");
    expect(candidate).toEqual(await build("b"));
    expect(candidate.status).toBe("partial-runtime-candidate");
    expect(candidate.files.map(row => row.name)).toEqual(files);
    expect(candidate.missing).toEqual({ speech: ["model.int8.onnx", "tokens.txt", "align.onnx"], punctuate: ["punc.onnx"] });
    for (const row of candidate.files) {
      const path = "speech-" + row.name + ".gz";
      const body = readFileSync(join(root, "a", path));
      expect(body).toEqual(readFileSync(join(root, "b", path)));
      expect(gunzipSync(body).toString()).toBe("fictitious " + row.name);
      expect(createHash("sha256").update(body).digest("hex")).toBe(row.packedSha256);
    }
    for (const name of ["speech.json", "speech.json.sig", "speech-align.onnx.gz", "punctuate.json"])
      expect(existsSync(join(root, "a", name))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("hosted acceptance can neither release/upload artifacts nor receive a production secret", () => {
  const workflow = readFileSync(".github/workflows/public-speech-runtime.yml", "utf8");
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain("macos-26");
  expect(workflow).toContain("macos-15-intel");
  expect(workflow).toContain("contents: read");
  expect(workflow).not.toMatch(/contents: write|secrets\.|environment:|actions\/upload-artifact|gh release/);
});
