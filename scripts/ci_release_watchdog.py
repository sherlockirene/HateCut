"""Retry only the exact, already authorized public macOS release job."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib import error, parse, request

REPO = "sherlockirene/HateCut"
REPO_ID = 1498136827
WORKFLOW_ID = 456043624
WORKFLOW_PATH = ".github/workflows/macos-public.yml"
# This automation must not take over tags that preceded its approval.
FIRST_VERSION = (0, 1, 29)
# Count manual reruns too. Never exceed two additional attempts altogether.
MAX_ATTEMPT_TO_RETRY = 2
COOLDOWN = timedelta(seconds=90)
MAX_AGE = timedelta(hours=12)
EXPIRY_MARGIN = timedelta(minutes=30)
VERSION = re.compile(r"v(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})")
SHA = re.compile(r"[a-f0-9]{40}")
ARTIFACT_DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
ARM = "Build credential-free arm64 DMG"
X64 = "Build credential-free x64 DMG"
FOLLOWING = ("verify", "sign", "publish")
WINDOWS = ("windows / check", "windows / media", "windows / installer")
JOB_NAMES = ("gate", ARM, X64, *WINDOWS, *FOLLOWING)
STEPS = {
    "windows / installer": ("Install, exercise packaged binaries and uninstall",),
    ARM: ("Verify unsigned artifact inventory",),
    X64: ("Verify unsigned artifact inventory",),
    "verify": ("Validate source and readonly DMG; recreate deterministic archives without a key",),
    "sign": ("Sign only verified arm64 bytes", "Sign only verified x64 bytes"),
}
PACKAGE_STEP = "Test, build normal Finder app and verify real anonymous model use"
HOSTED_NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts"
KNOWN_TIMEOUT_TESTS = (
    "src/platform/projectPerformance.test.ts > 桌面首页首次渲染即显示上次开关，未开工程不采集",
    "src/features/manuscript/document/manuscriptChanges.test.ts > applies a local text cut and its undo on a 40,000-word document with stable source anchors",
)
TIMEOUT = "TestTimeoutError: Test timed out in 5000ms."
PROCESS_EXIT = "Process completed with exit code 1."
JOB_LOG_LIMIT = 4 * 1024 * 1024
API_ROOT = f"https://api.github.com/repos/{REPO}"
RUNS = f"/actions/workflows/{WORKFLOW_ID}/runs?event=push&per_page=12"
ACTIVE = {"requested", "queued", "pending", "in_progress", "waiting"}


@dataclass(frozen=True)
class Decision:
    reason: str
    job_id: int | None = None
    job_name: str | None = None


def date(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def same_repository(repository):
    return (repository.get("id") == REPO_ID and repository.get("full_name") == REPO
            and repository.get("private") is False and repository.get("fork") is False)


def owned_push(run):
    return (run.get("workflow_id") == WORKFLOW_ID and run.get("path") == WORKFLOW_PATH
            and run.get("event") == "push" and not run.get("pull_requests")
            and (run.get("actor") or {}).get("login") == REPO.split("/")[0]
            and same_repository(run.get("repository") or {})
            and same_repository(run.get("head_repository") or {})
            and SHA.fullmatch(run.get("head_sha") or "") is not None)


def eligible(run, now):
    match = VERSION.fullmatch(run.get("head_branch") or "")
    return (owned_push(run) and match is not None and tuple(map(int, match.groups())) >= FIRST_VERSION
            and run.get("status") == "completed" and run.get("conclusion") == "failure"
            and type(run.get("run_attempt")) is int and 1 <= run["run_attempt"] <= MAX_ATTEMPT_TO_RETRY
            and timedelta() <= now - date(run["created_at"]) <= MAX_AGE)


def successful(job):
    return bool(job and job["status"] == "completed" and job["conclusion"] == "success")


def reused_artifacts(run, job, artifacts, now, prior_job, unified=False):
    """Use immutable receipts from the actual producing attempt, not a cloned job."""
    stage = job["name"]
    arches = ("arm64", "x64", "windows") if unified else ("arm64", "x64")
    kinds = ([("release-nsis", "windows")] if stage == "windows / installer" else
             [("release-dmg", "arm64" if stage == ARM else "x64")] if stage in (ARM, X64) else
             [("unsigned" if stage == "verify" else "signature", arch) for arch in arches])
    stems = [f"{kind}-{arch}-" for kind, arch in kinds]
    attempts = {int(a["name"][len(stem):]) for a in artifacts for stem in stems
                if re.fullmatch(re.escape(stem) + r"[1-9][0-9]{0,3}", a.get("name") or "")
                and int(a["name"][len(stem):]) <= job["run_attempt"]}
    if not attempts:
        return False
    producing = max(attempts)
    receipt = job if producing == job["run_attempt"] else prior_job(producing, stage)
    if not (successful(receipt) and receipt["name"] == stage and receipt["run_attempt"] == producing
            and receipt["run_id"] == run["id"] and receipt["head_sha"] == run["head_sha"]):
        return False
    passed_steps = {s["name"] for s in receipt["steps"] if s["conclusion"] == "success"}
    if not set(STEPS[stage]) <= passed_steps:
        return False
    for stem in stems:
        expected = stem + str(producing)
        found = [a for a in artifacts if a.get("name") == expected]
        if len(found) != 1:
            return False
        item = found[0]
        origin = item.get("workflow_run") or {}
        if not (item.get("expired") is False and 0 < item.get("size_in_bytes", 0) <= 2**28
                and origin.get("id") == run["id"] and origin.get("head_sha") == run["head_sha"]
                and ARTIFACT_DIGEST.fullmatch(item.get("digest") or "")
                and date(item["expires_at"]) > now + EXPIRY_MARGIN):
            return False
    return True


def runner_unavailable(job, failures):
    # A job that reached a runner might have signed or uploaded something.
    return (not job.get("runner_id") and not job.get("runner_name") and job["steps"] == []
            and failures == [{"annotation_level": "failure", "message": HOSTED_NOT_ACQUIRED}])


def clean_test_timeout(job, failures, log):
    failed = [step["name"] for step in job["steps"] if step["conclusion"] == "failure"]
    if failed != [PACKAGE_STEP]:
        return False
    problems = [entry for entry in failures if entry["message"] != PROCESS_EXIT]
    names = {entry.get("title") for entry in problems}
    if not names or None in names or not names <= set(KNOWN_TIMEOUT_TESTS) or len(names) != len(problems):
        return False
    if any(entry["message"].splitlines()[0].strip() != TIMEOUT for entry in problems):
        return False
    # Count the actual Vitest failure section, not the repeated CI annotations.
    log = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", log)
    lines = [re.sub(r"^\d{4}-\d\d-\d\dT[\d:.]+Z\s*", "", line).strip() for line in log.splitlines()]
    failed_tests = [re.sub(r"^FAIL\s+", "", line) for line in lines if re.match(r"^FAIL\s+", line)]
    if len(failed_tests) != len(names) or set(failed_tests) != names:
        return False
    if lines.count(TIMEOUT) != len(names) or "Error: Command failed: pnpm test" not in lines:
        return False
    summaries = [line for line in lines if re.match(r"^Tests\s+", line)]
    if len(summaries) != 1 or not re.fullmatch(rf"Tests\s+{len(names)} failed\s*\|\s*[0-9]+ passed\s*\([0-9]+\)", summaries[0]):
        return False
    forbidden = re.compile(r"AssertionError|SnapshotMismatch|Unhandled (?:Exception|Error|Rejection)|panicked at|failed to load", re.I)
    return not any(forbidden.search(line) or
                   (line.startswith("##[error]") and line.removeprefix("##[error]") not in {TIMEOUT, PROCESS_EXIT})
                   for line in lines)


def decide(run, jobs, artifacts, annotations, logs, *, now, already_released=False,
           other_active=False, prior_job=lambda _attempt, _name: None):
    if not eligible(run, now):
        return Decision("Outside supported release scope or retry budget.")
    if already_released or other_active:
        return Decision("Release already exists or another formal deployment is active.")
    if now - date(run["updated_at"]) < COOLDOWN:
        return Decision("Cooling down before any retry.")
    if not successful(jobs.get("gate")) or not {ARM, X64} <= jobs.keys():
        return Decision("Initial release gate or package provenance missing.")
    for name, job in jobs.items():
        if (name not in JOB_NAMES or job["name"] != name or job["run_id"] != run["id"]
                or job["head_sha"] != run["head_sha"] or not 1 <= job["run_attempt"] <= run["run_attempt"]
                or job["status"] != "completed"):
            return Decision("Unexpected or non-terminal job metadata.")
    unified = any(name in jobs for name in WINDOWS)
    if unified and not all(successful(jobs.get(name)) for name in WINDOWS):
        return Decision("Windows jobs incomplete. No automatic Mac retry.")
    failed = [jobs[name] for name in (ARM, X64, *FOLLOWING) if name in jobs
              and jobs[name]["conclusion"] not in {"success", "skipped"}]
    if not failed:
        return Decision("No eligible terminal job found.")
    if any(jobs[name]["conclusion"] == "skipped" for name in (ARM, X64)):
        return Decision("An architecture package did not execute.")
    for job in failed:
        if job["name"] in FOLLOWING:
            before = (ARM, X64, *FOLLOWING[:FOLLOWING.index(job["name"])])
            if not all(successful(jobs.get(name)) for name in before):
                return Decision("A downstream job is missing a successful prerequisite.")
    if len(failed) > MAX_ATTEMPT_TO_RETRY + 1 - run["run_attempt"]:
        return Decision("Remaining retry budget cannot recover all failed jobs.")
    for name, job in jobs.items():
        if name in STEPS and successful(job) and not reused_artifacts(run, job, artifacts, now, prior_job, unified):
            return Decision(f"{name} prerequisite artifact missing, stale or not verified.")
    proven = []
    timeout_job = None
    for job in failed:
        if job["conclusion"] not in {"failure", "cancelled"}:
            return Decision("Unexpected job conclusion; manual investigation required.")
        failures = [a for a in annotations(job) if a["annotation_level"] == "failure"]
        compact = [{"annotation_level": "failure", "message": a["message"].strip()} for a in failures]
        if runner_unavailable(job, compact):
            proven.append(f"{job['name']}: hosted runner not acquired.")
        elif (job["name"] == X64 and run["run_attempt"] == 1 and job["conclusion"] == "failure"
                and any(a.get("message", "").startswith(TIMEOUT) for a in failures)
                and clean_test_timeout(job, failures, logs(job))):
            proven.append(f"{job['name']}: isolated, previously observed Vitest timeout.")
            timeout_job = job
        else:
            return Decision(f"{job['name']}: no allowlisted transient failure; no automatic retry.")
    if len(failed) > 1 and any(j["name"] in FOLLOWING for j in failed):
        return Decision("Multiple pipeline stages failed; review required.")
    # The one timeout allowance only exists on the original attempt. A
    # simultaneously unassigned runner can still use the next attempt.
    selected = timeout_job or failed[0]
    return Decision(" ".join(proven), selected["id"], selected["name"])


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        # Never forward GitHub authorization to a signed artifact/log host.
        return None


class Api:
    def __init__(self, token):
        self.token = token
        self.opener = request.build_opener(NoRedirect())

    def _fetch(self, url, headers, *, method="GET", limit=JOB_LOG_LIMIT):
        with self.opener.open(request.Request(url, headers=headers, method=method), timeout=24) as reply:
            body = reply.read(limit + 1)
            if len(body) > limit:
                raise ValueError("GitHub response exceeded the bound.")
            return body

    def _api(self, path, method="GET"):
        return self._fetch(API_ROOT + path, {
            "Authorization": "Bearer " + self.token, "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "HateCut-release-watchdog",
        }, method=method)

    def get(self, path, allow_missing=False):
        try:
            return json.loads(self._api(path))
        except error.HTTPError as failure:
            if allow_missing and failure.code == 404:
                return None
            raise

    def logs(self, job):
        try:
            payload = self._api(f"/actions/jobs/{job['id']}/logs")
        except error.HTTPError as failure:
            if failure.code not in {302, 303, 307}:
                raise
            url = failure.headers.get("Location", "")
            parts = parse.urlsplit(url)
            host = parts.hostname or ""
            if not (parts.scheme == "https" and not parts.username and not parts.password
                    and parts.port in (None, 443) and (host.endswith(".blob.core.windows.net")
                                                       or host.endswith(".actions.githubusercontent.com"))):
                raise ValueError("Unrecognized GitHub log download host.")
            payload = self._fetch(url, {})
        return payload.decode("utf-8", errors="replace")

    def retry(self, ident):
        # Intentionally no transport retry. A lost reply may already be accepted.
        self._api(f"/actions/jobs/{ident}/rerun", method="POST")


def commit_ref(api, ref):
    obj = api.get("/git/ref/" + ref, allow_missing=True)
    if not obj:
        return None
    obj = obj["object"]
    if ref.startswith("tags/") and obj["type"] == "tag" and SHA.fullmatch(obj["sha"]):
        obj = api.get("/git/tags/" + obj["sha"])["object"]
    return obj["sha"] if obj["type"] == "commit" and SHA.fullmatch(obj["sha"]) else None


def released(api, tag):
    if api.get("/releases/tags/" + tag, allow_missing=True) is not None:
        return True
    latest = api.get("/releases/latest", allow_missing=True)
    if latest is None:
        return False
    match = VERSION.fullmatch(latest.get("tag_name") or "")
    return match is None or tuple(map(int, match.groups())) >= tuple(map(int, VERSION.fullmatch(tag).groups()))


def candidate(api, event_name, incoming, current_main, now):
    rows = api.get(RUNS)["workflow_runs"]
    if event_name == "workflow_run":
        event = incoming.get("workflow_run") or {}
        if not (type(event.get("id")) is int and event["id"] > 0 and type(event.get("run_attempt")) is int
                and event.get("workflow_id") == WORKFLOW_ID):
            return None
        run = api.get(f"/actions/runs/{event['id']}")
        if run.get("id") != event["id"] or run.get("run_attempt") != event["run_attempt"]:
            return None
    else:
        seen = [r for r in rows if r.get("head_sha") == current_main and eligible(r, now)]
        if len(seen) != 1 or type(seen[0].get("id")) is not int or seen[0]["id"] <= 0:
            return None
        run = api.get(f"/actions/runs/{seen[0]['id']}")
    competing = [row for row in rows if row.get("id") != run.get("id") and
                 owned_push(row) and VERSION.fullmatch(row.get("head_branch") or "") and
                 row.get("status") in ACTIVE]
    if competing or not eligible(run, now) or run["head_sha"] != current_main:
        return None
    return run


def review(api, event_name, incoming, watcher_sha, now, allow_wait=False):
    repository = api.get("")
    if not same_repository(repository) or repository.get("default_branch") != "main":
        return Decision("Not the approved repository."), None
    main = commit_ref(api, "heads/main")
    if main != watcher_sha:
        return Decision("Watchdog commit no longer matches protected main."), None
    run = candidate(api, event_name, incoming, main, now)
    if run is None or type(run.get("id")) is not int or run["id"] <= 0:
        return Decision("No current, unambiguous terminal public release."), None
    tag = run["head_branch"]
    if commit_ref(api, "tags/" + tag) != main or released(api, tag):
        return Decision("Release tag, protected main or existing release did not match."), None
    delay = COOLDOWN - (now - date(run["updated_at"]))
    if allow_wait and timedelta() < delay <= COOLDOWN:
        time.sleep(delay.total_seconds() + 1)
        return review(api, event_name, incoming, watcher_sha, datetime.now(timezone.utc))
    path = f"/actions/runs/{run['id']}"
    rows = api.get(path + "/jobs?filter=latest&per_page=100")["jobs"]
    jobs = {item["name"]: item for item in rows}
    if (len(jobs) != len(rows) or any(type(j.get("id")) is not int or j["id"] <= 0 or
                                     type(j.get("run_attempt")) is not int for j in rows)):
        return Decision("Unexpected or ambiguous job inventory."), None
    artifacts = api.get(path + "/artifacts?per_page=100")["artifacts"]
    history = {}

    def original_job(attempt, name):
        if attempt not in history:
            history[attempt] = api.get(path + f"/attempts/{attempt}/jobs?per_page=100")["jobs"]
        matches = [job for job in history[attempt] if job.get("name") == name]
        return matches[0] if len(matches) == 1 else None

    decision = decide(
        run, jobs, artifacts, lambda j: api.get(f"/check-runs/{j['id']}/annotations?per_page=100"),
        api.logs, now=now, prior_job=original_job,
    )
    return decision, run


def operate(api, event_name, incoming, watcher_sha, now, clock=lambda: datetime.now(timezone.utc)):
    first, run = review(api, event_name, incoming, watcher_sha, now, allow_wait=True)
    if first.job_id is None:
        return first.reason
    # Recompute the full proof immediately before the sole mutating call.
    second, fresh = review(api, event_name, incoming, watcher_sha, clock())
    if second != first or fresh is None or (run["id"], run["run_attempt"]) != (fresh["id"], fresh["run_attempt"]):
        return "Run, attempt, job, release or prerequisites changed; no retry."
    api.retry(second.job_id)
    return f"Requeued only {second.job_name} and its dependent jobs in run {run['id']} (was attempt {run['run_attempt']}). {second.reason}"


def main():
    env = os.environ
    workflow = f"{REPO}/.github/workflows/macos-release-watchdog.yml@refs/heads/main"
    if (env.get("GITHUB_REPOSITORY") != REPO or env.get("GITHUB_REPOSITORY_ID") != str(REPO_ID)
            or env.get("GITHUB_REF") != "refs/heads/main" or env.get("GITHUB_WORKFLOW_REF") != workflow
            or env.get("GITHUB_EVENT_NAME") not in {"workflow_run", "schedule"}
            or not SHA.fullmatch(env.get("GITHUB_SHA") or "") or not env.get("GITHUB_TOKEN")):
        print("Outside the protected watchdog workflow.")
        return 0
    try:
        incoming = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text())
        message = operate(Api(env["GITHUB_TOKEN"]), env["GITHUB_EVENT_NAME"], incoming,
                          env["GITHUB_SHA"], datetime.now(timezone.utc))
    except error.HTTPError as failure:
        # Never print URLs with signed queries, headers, tokens or job logs.
        print(f"GitHub API HTTP {failure.code}; no further retry request from this watchdog run.", file=sys.stderr)
        return 1
    except (error.URLError, OSError, ValueError, TypeError, KeyError, AttributeError):
        print("Could not verify release status or the retry response; no further write.", file=sys.stderr)
        return 1
    print(message)
    if env.get("GITHUB_STEP_SUMMARY"):
        with Path(env["GITHUB_STEP_SUMMARY"]).open("a") as report:
            print(message, file=report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
