import { test, expect } from "vitest";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { groups } from "./manifest.mjs";
import { referenceManifests } from "./reference-manifests.mjs";

test.each(["x86_64", "aarch64"])("complete manifest structure is reproducible but marked reference only: %s", async arch => {
  const root = mkdtempSync(join(tmpdir(), "reference-model-contract-"));
  try {
    for (const dir of ["files", "one", "two"]) mkdirSync(join(root, dir));
    const fake = name => ({ name, size: 6, packed: 3, sha256: "a".repeat(64) });
    const runtime = groups.speech.slice(0, 3).map(fake);
    const models = Object.fromEntries([ "model.int8.onnx","punc.onnx","align.onnx" ].map(id => [id,fake(id)]));
    writeFileSync(join(root,"entries.json"),JSON.stringify({ runtime, models }));
    for (const name of ["tokens.txt","vad.onnx"]) writeFileSync(join(root,"files",name),"test-only bytes");
    const output = n => referenceManifests(root,arch,join(root,n));
    const proof = await output("one");
    expect(proof).toEqual(await output("two"));
    for (const id of ["speech","punctuate"]) {
      const body = JSON.parse(proof[id].toString());
      expect(body).toMatchObject({ arch,id,version:"0.1.0",purpose:"reference-only" });
      expect(body.files.map(row=>row.name)).toEqual(groups[id]);
    }
    expect(readdirSync(join(root,"one")).sort()).toEqual(["speech-tokens.txt.gz","speech-vad.onnx.gz"]);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
