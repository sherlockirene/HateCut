import { expect, test } from "vitest";
import { obsolete } from "./release-cache.mjs";

test("仅选择早于最新公开版本的正式标签缓存，排除分支和活动版本", () => {
  const latest = { tag_name: "v0.1.35", draft: false, prerelease: false };
  const rows = ["refs/tags/v0.1.9", "refs/heads/refs/tags/v0.1.34", "refs/tags/v0.1.35",
    "refs/heads/main", "refs/tags/v0.1.36", "refs/tags/v0.1.33-beta", "refs/tags/v0.1.11",
    "refs/heads/ci/windows-gpu", "refs/heads/feature/cloudflare-sharing"].map((ref,i) => ({ref,id:i+1}));
  expect(obsolete(rows,latest,new Set(["v0.1.11"])).map(r=>r.id)).toEqual([1,2]);
  for (const change of [{draft:true},{prerelease:true},{tag_name:"dependencies"}]) {
    expect(() => obsolete(rows,{...latest,...change},new Set())).toThrow();
  }
});

test("macOS 仅共享 Cargo 压缩依赖，同一锁文件跨架构使用同一个缓存键", async () => {
  const { readFileSync } = await import("node:fs");
  const workflows = ["macos-public", "contributor"].map(name =>
    readFileSync(new URL("../.github/workflows/" + name + ".yml", import.meta.url), "utf8"));
  for (const workflow of workflows) {
    expect(workflow).toContain("path: ~/.cargo/registry/cache");
    expect(workflow).toContain("key: macos-crates-v1-" + "$" + "{{ hashFiles('src-tauri/Cargo.lock') }}");
    expect(workflow).not.toMatch(/path: .*target\/(debug|release)/);
  }
});
