import assert from "node:assert/strict";

export async function verifyUpload(origin, key, audio, send) {
  const id = crypto.randomUUID();
  const upload = (body, name = "recording") => fetch(origin + "/upload", {
    method: "POST", headers: { "x-hatecut": key, "x-upload-id": id, "x-filename": name }, body,
  });
  const status = async () => (await send("upload-status", key, id)).json();
  assert.equal((await upload("not audio")).status, 415);
  assert.equal((await status()).state, "missing");
  const before = (await (await send("projects", key)).json()).length;
  const replies = await Promise.all([upload(audio), upload(audio)]);
  assert(replies.every(r => [200, 202].includes(r.status)));
  const committed = await replies.find(r => r.status === 200).json();
  assert(committed.id);
  assert.deepEqual(await status(), { state: "done", id: committed.id });
  assert.deepEqual(await (await upload(audio)).json(), committed);
  assert.equal((await upload(audio, "other")).status, 409);
  assert.equal((await (await send("projects", key)).json()).length, before + 1);
  console.log("上传失败重试、并发去重、回执确认和编号冲突通过");
  return committed;
}
