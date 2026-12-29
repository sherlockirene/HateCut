// Local maintenance only. Never give the publisher cache deletion permissions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const version = /^v(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;
const order = tag => tag.match(version).slice(1).reduce((value, part) => value * 1000 + Number(part), 0);

export function obsolete(rows, latest, active) {
  assert(latest.draft === false && latest.prerelease === false && version.test(latest.tag_name));
  return rows.filter(row => {
    const tag = /^(?:refs\/heads\/)?refs\/tags\/([^/]+)$/.exec(row.ref)?.[1];
    return tag && version.test(tag) && order(tag) < order(latest.tag_name) && !active.has(tag);
  });
}

function main() {
  const repo = "repos/sherlockirene/HateCut";
  function api(path, ...args) {
    for (let attempt = 1; ; attempt++) {
      try {
        return execFileSync("gh", ["api", repo + path, ...args],
          { encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
      } catch (error) {
        if (args.includes("DELETE") || attempt === 3 ||
            !(error.code === "ETIMEDOUT" || /timeout|timed out|HTTP 50[234]/.test(error.stderr))) throw error;
      }
    }
  }
  const get = path => JSON.parse(api(path));
  const latest = get("/releases/latest");
  const active = new Set();
  for (const status of ["in_progress", "queued", "waiting", "pending", "requested"]) {
    const runs = get("/actions/runs?status=" + status + "&per_page=100");
    assert.equal(runs.total_count, runs.workflow_runs.length);
    for (const run of runs.workflow_runs) active.add(run.head_branch);
  }
  const pages = JSON.parse(api("/actions/caches?per_page=100", "--paginate", "--slurp"));
  const rows = obsolete(pages.flatMap(page => page.actions_caches), latest, active);
  console.log(latest.tag_name, rows.length, "项旧标签缓存，共",
    rows.reduce((sum, row) => sum + row.size_in_bytes, 0), "字节");
  const apply = process.argv.length === 4 && process.argv[2] === "--apply";
  if (apply) assert.equal(process.argv[3], latest.tag_name);
  for (const row of rows) {
    assert(Number.isSafeInteger(row.id) && row.id > 0);
    console.log(row.ref, row.id, row.size_in_bytes);
    if (apply) api("/actions/caches/" + row.id, "-X", "DELETE");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
