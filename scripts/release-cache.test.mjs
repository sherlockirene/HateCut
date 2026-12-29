import { readFileSync, readdirSync } from "node:fs";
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

const workflows = new URL("../.github/workflows/", import.meta.url);
const read = name => readFileSync(new URL(name, workflows), "utf8");

test("所有工作流禁用 Actions 缓存，不跳过干净构建", () => {
  for (const name of readdirSync(workflows).filter(file => /\.ya?ml$/.test(file))) {
    const source = read(name);
    expect(source, name).not.toMatch(/actions\/cache[\/@]|Swatinem\/rust-cache|cache-hit|macos-crates-|^\s*cache:|gh cache /im);
    for (const step of source.split(/^      - /m).filter(s => /^uses: actions\/setup-node@.*# v7/.test(s))) {
      expect(step, name).toContain("package-manager-cache: false");
    }
  }
});

test("分支与 PR 检查前端，标签走独立发布，Ubuntu 发布和自动重试仍在", () => {
  const frontend = read("frontend.yml");
  expect(frontend).toContain("branches: ['**']");
  expect(frontend).toContain("pull_request:");
  expect(frontend).not.toContain("tags:");
  const release = read("macos-public.yml");
  for (const job of ["verify", "sign", "publish"]) {
    const block = release.split("\n  " + job + ":")[1].split(/\n  \w+:/)[0];
    expect(block).toContain("runs-on: ubuntu-24.04");
  }
  expect(release).toContain("HATECUT_SHARED_FRONTEND_CHECKS: arm64");
  expect(release).toContain("retention-days: 7");
  expect(read("release-retry.yml")).toContain("python3 -B scripts/ci_release_watchdog.py");
});
