import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

export async function verifyUpload(origin, key, audio, send) {
  const id = crypto.randomUUID();
  const upload = (body, name = "recording", extra = {}) => fetch(origin + "/upload", {
    method: "POST", headers: { "x-hatecut": key, "x-upload-id": id, "x-filename": name, ...extra }, body,
  });
  const status = async () => (await send("upload-status", key, id)).json();
  assert.equal((await upload("not audio")).status, 415);
  assert.equal((await status()).state, "missing");
  const before = (await (await send("projects", key)).json()).length;
  // Interrupt an actual HTTP body after the server has reserved the operation.
  const partial = request(origin + "/upload", { method: "POST", headers: {
    "x-hatecut": key, "x-upload-id": id, "x-filename": "recording", "content-length": audio.length,
  } });
  partial.on("error", () => {});
  async function waitFor(expected) {
    for (let n = 0; n < 60; n++) {
      if ((await status()).state === expected) return;
      await delay(50);
    }
    assert.fail("上传状态未变为 " + expected);
  }
  try {
    partial.write(audio.subarray(0, 64));
    await waitFor("pending");
  } finally { partial.destroy(); }
  await waitFor("missing");
  assert.equal((await (await send("projects", key)).json()).length, before);
  const replies = await Promise.all([upload(audio), upload(audio)]);
  assert(replies.every(r => [200, 202].includes(r.status)));
  const committed = await replies.find(r => r.status === 200).json();
  assert(committed.id);
  assert.deepEqual(await status(), { state: "done", id: committed.id });
  assert.deepEqual(await (await upload(audio)).json(), committed);
  assert.equal((await upload(audio, "other")).status, 409);
  const plan = {transcribe:true,align:false,punctuate:false,fillers:false,repeats:false,pauses:false,enhance:false};
  assert.equal((await upload(audio, "recording", {"x-processing":JSON.stringify(plan)})).status,409);
  assert.equal((await (await send("projects", key)).json()).length, before + 1);
  console.log("上传失败重试、并发去重、回执确认和编号冲突通过");
  return committed;
}
