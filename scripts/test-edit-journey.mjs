// Full local acceptance. Fail loudly if browser or real-project coverage is missing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";

const [project, cli = "src-tauri/target/debug/podcastctl"] = process.argv.slice(2);
assert(project && statSync(project).isFile(), "Provide a project containing aligned speech");
assert(process.env.HATECUT_BROWSER_DRIVER, "Set HATECUT_BROWSER_DRIVER to the Playwright module");
const env = {...process.env};
for (const key of Object.keys(env)) if (key.startsWith("HATECUT_TEST_")) delete env[key];
function verify(name, script, settings = {}, args = []) {
  console.log("开始",name);
  const start = Date.now();
  execFileSync(process.execPath,["scripts/"+script,...args,cli],{
    env:{...env,...settings}, stdio:"inherit", timeout:900000,
  });
  console.log("通过",name,Math.round((Date.now()-start)/1000),"秒");
}
verify("导入、原生转写对齐、模型精剪与逐字音频","test-auto-edit.mjs",{
  HATECUT_TEST_JOURNEY:"1", HATECUT_TEST_DIRECT:"1", HATECUT_TEST_ENHANCE:"1",
  HATECUT_TEST_CLEANUP:"src-tauri/resources/intro-demo/recording.flac",
});
verify("累积编辑、双分支、浏览器恢复及整集导出","test-cumulative-edit.mjs");
verify("手机精剪与版本操作","test-fine-edit.mjs");
verify("远程协作、触摸与恢复","test-remote.mjs");
verify("真实工程副本与选段导出","test-long-fine.mjs",{HATECUT_HISTORY_ONLY:"1"},[project]);
