import { test, expect } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { updateFiles } from "./update-package.mjs";
import { windowsManifest, verifyWindowsUpdate } from "./release-windows.mjs";

const body = Buffer.from("test installer");
const target = { version: "0.1.32", rustVersion: "0.1.32", commit: "a".repeat(40), name: "HateCut_0.1.32_x64-setup.exe" };

function signed(file, version) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const encode = bytes => Buffer.concat([Buffer.alloc(10), bytes]).toString("base64");
  const sig = sign(null, createHash("blake2b512").update(body).digest(), privateKey);
  const comment = `file:${file}\tversion:${version}`;
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
  return {
    key: Buffer.from("untrusted comment: test\n" + encode(pub)).toString("base64"),
    signature: Buffer.from(`untrusted comment: test\n${encode(sig)}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`).toString("base64"),
  };
}

test("内测包身份固定，阻止架构、版本、路径和来源错配", () => {
  expect(windowsManifest(target, body)).toMatchObject({ channel: "unsigned-test", arch: "x64",
    automatic: false, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
  for (const patch of [{ rustVersion: "0.1.31" }, { commit: "" }, { name: "previous.exe" },
    { name: "../" + target.name }, { name: target.name.replace("x64", "arm64") }]) {
    expect(() => windowsManifest({ ...target, ...patch }, body)).toThrow();
  }
  expect(() => windowsManifest(target, Buffer.alloc(0))).toThrow();
});

test("共用升级签名校验，拒绝跨平台包、篡改、错密钥和非递增版本", () => {
  const windows = signed(target.name, target.version);
  const mac = signed("x64.app.tar.gz", target.version);
  const run = (previous, bytes = body, proof = windows) =>
    verifyWindowsUpdate(target, previous, bytes, proof.signature, proof.key);
  expect(run("0.1.9").name).toBe(target.name);
  for (const previous of ["0.1.32", "0.1.33", "0.2.0", "invalid"]) expect(() => run(previous)).toThrow();
  expect(() => run("0.1.31", Buffer.from("tampered"))).toThrow();
  expect(() => run("0.1.31", body, mac)).toThrow();
  expect(() => run("0.1.31", body, { ...windows, key: mac.key })).toThrow();
  expect(() => run("0.1.31", body, signed(target.name, "0.1.31"))).toThrow();
  const macTarget = { version: target.version, arch: "x64" };
  expect(updateFiles(macTarget, body, mac.signature, mac.key).name).toBe("x64.app.tar.gz");
  expect(() => updateFiles(macTarget, body, windows.signature, windows.key)).toThrow();
});

test("Windows 直接复用 dependencies 生产清单及四个文件的摘要", async () => {
  const { productionModels } = await import("./release-windows.mjs");
  const models = productionModels();
  expect(models.tag).toBe("dependencies");
  expect(models.files.map(row => row.name)).toEqual(["model.int8.onnx", "tokens.txt", "align.onnx", "punc.onnx"]);
  for (const row of models.files) {
    expect(row.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(row.archiveSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(row.archive).toContain(row.name + ".gz");
  }
});
