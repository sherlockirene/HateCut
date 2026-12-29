"""Retry only the exact, already authorized desktop release jobs without a hosted runner."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sys
from urllib import error, request

REPO = "sherlockirene/HateCut"
REPO_ID = 1498136827
WORKFLOW_ID = 456043624
WORKFLOW_PATH = ".github/workflows/macos-public.yml"
# This automation must not take over tags that preceded its approval.
FIRST_VERSION = (0, 1, 29)
COOLDOWN = timedelta(minutes=15)
MAX_AGE = timedelta(hours=24)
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
HOSTED_NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts"
API_LIMIT = 4 * 1024 * 1024
API_ROOT = f"https://api.github.com/repos/{REPO}"
RUNS = f"/actions/workflows/{WORKFLOW_ID}/runs?event=push&per_page=12"
ACTIVE = {"requested", "queued", "pending", "in_progress", "waiting"}


@dataclass(frozen=True)
class Decision:
    reason: str
    job_id: int | None = None
    job_name: str | None = None
    multiple: bool = False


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


def bot_skip(run):
    return (run.get("conclusion") == "skipped" and type(run.get("run_attempt")) is int
            and run["run_attempt"] > 1
            and (run.get("triggering_actor") or {}).get("login") == "github-actions[bot]")


def eligible(run, now):
    match = VERSION.fullmatch(run.get("head_branch") or "")
    return (owned_push(run) and match is not None and tuple(map(int, match.groups())) >= FIRST_VERSION
            and run.get("status") == "completed" and (run.get("conclusion") == "failure" or bot_skip(run))
            and type(run.get("run_attempt")) is int and 1 <= run["run_attempt"]
            and timedelta() <= now - date(run["created_at"]) < MAX_AGE)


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
    required = set(STEPS[stage])
    if stage == "sign" and unified:
        required.add("Sign only verified windows bytes")
    if not required <= passed_steps:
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


def allocation_failure(run, job, annotations, prior_job):
    # GitHub clones failed siblings on job reruns without copying annotations.
    # A clone retains the original completion timestamp, earlier than its start.
    def evidence(row):
        return [{"annotation_level": "failure", "message": a["message"].strip()}
                for a in annotations(row) if a["annotation_level"] == "failure"]

    if job.get("runner_id") or job.get("runner_name") or job["steps"]:
        return False
    failures = evidence(job)
    if failures:
        return runner_unavailable(job, failures)
    end = job.get("completed_at")
    if not end or not job.get("started_at") or date(end) >= date(job["started_at"]):
        return False
    for attempt in range(1, job["run_attempt"]):
        old = prior_job(attempt, job["name"])
        if (old and old.get("completed_at") == end and old.get("started_at")
                and date(old["started_at"]) <= date(end) and old["name"] == job["name"]
                and old["run_id"] == run["id"] and old["head_sha"] == run["head_sha"]
                and old["run_attempt"] == attempt and old["status"] == "completed"
                and old["conclusion"] == job["conclusion"]):
            return runner_unavailable(old, evidence(old))
    return False


def decide(run, jobs, artifacts, annotations, *, now, already_released=False,
           other_active=False, prior_job=lambda _attempt, _name: None):
    if not eligible(run, now):
        return Decision("Outside supported release scope or 24-hour window.")
    if already_released or other_active:
        return Decision("Release already exists or another formal deployment is active.")
    if now - date(run["updated_at"]) < COOLDOWN:
        return Decision("Cooling down before any retry.")
    if bot_skip(run):
        # Retrying a skipped job with skipped prerequisites can rebuild everything.
        if set(jobs) != set(JOB_NAMES) or not all(successful(jobs[n]) for n in JOB_NAMES if n != "publish"):
            return Decision("::error::Bot rerun skipped prerequisites; manual recovery needed to avoid rebuilding.")
        current = jobs["publish"]
        if (current["conclusion"] != "skipped" or current["run_attempt"] != run["run_attempt"]
                or current.get("runner_id") or current.get("runner_name") or current.get("steps")):
            return Decision("Unexpected skipped release state.")
    if not successful(jobs.get("gate")) or not {ARM, X64} <= jobs.keys():
        return Decision("Initial release gate or package provenance missing.")
    for name, job in jobs.items():
        if (name not in JOB_NAMES or job["name"] != name or job["run_id"] != run["id"]
                or job["head_sha"] != run["head_sha"] or not 1 <= job["run_attempt"] <= run["run_attempt"]
                or job["status"] != "completed"):
            return Decision("Unexpected or non-terminal job metadata.")
    unified = any(name in jobs for name in WINDOWS)
    if unified and not set(WINDOWS) <= jobs.keys():
        return Decision("Missing Windows job metadata.")
    if unified and (any(jobs[name]["conclusion"] == "skipped" for name in WINDOWS[:2])
                    or (jobs[WINDOWS[2]]["conclusion"] == "skipped" and successful(jobs[WINDOWS[1]]))):
        return Decision("Unexpected skipped Windows job.")
    failed = [jobs[name] for name in (ARM, X64, *WINDOWS, *FOLLOWING) if name in jobs
              and jobs[name]["conclusion"] not in {"success", "skipped"}]
    if not failed and not bot_skip(run):
        return Decision("No eligible terminal job found.")
    if any(jobs[name]["conclusion"] == "skipped" for name in (ARM, X64)):
        return Decision("An architecture package did not execute.")
    for job in failed:
        if job["name"] in FOLLOWING:
            before = (ARM, X64, *(WINDOWS if unified else ()), *FOLLOWING[:FOLLOWING.index(job["name"])])
            if not all(successful(jobs.get(name)) for name in before):
                return Decision("A downstream job is missing a successful prerequisite.")
    for name, job in jobs.items():
        if name in STEPS and successful(job) and not reused_artifacts(run, job, artifacts, now, prior_job, unified):
            return Decision(f"{name} prerequisite artifact missing, stale or not verified.")
    if bot_skip(run):
        previous = prior_job(run["run_attempt"] - 1, "publish")
        if not (previous and previous["name"] == "publish" and previous["run_id"] == run["id"]
                and previous["head_sha"] == run["head_sha"] and previous["status"] == "completed"
                and previous["run_attempt"] == run["run_attempt"] - 1
                and previous["conclusion"] in {"failure", "cancelled"}
                and allocation_failure(run, previous, annotations, prior_job)):
            return Decision("Skipped publish lacks prior runner allocation evidence.")
        return Decision("Previous publish never acquired a runner.", jobs["publish"]["id"], "publish")
    for job in failed:
        if (job["conclusion"] not in {"failure", "cancelled"}
                or not allocation_failure(run, job, annotations, prior_job)):
            return Decision(f"{job['name']}: no confirmed runner allocation failure.")
    names = ", ".join(j["name"] for j in failed)
    return Decision("Hosted runner not acquired.", failed[0]["id"], names, len(failed) > 1)


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        # Never forward GitHub authorization to a signed artifact/log host.
        return None


class Api:
    def __init__(self, token):
        self.token = token
        self.opener = request.build_opener(NoRedirect())

    def _fetch(self, url, headers, *, method="GET", limit=API_LIMIT):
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

    def retry_failed(self, run_id):
        self._api(f"/actions/runs/{run_id}/rerun-failed-jobs", method="POST")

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


def review(api, event_name, incoming, watcher_sha, now):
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
        now=now, prior_job=original_job,
    )
    return decision, run


def operate(api, event_name, incoming, watcher_sha, now, clock=lambda: datetime.now(timezone.utc)):
    first, run = review(api, event_name, incoming, watcher_sha, now)
    if first.job_id is None:
        return first.reason
    # Recompute the full proof immediately before the sole mutating call.
    second, fresh = review(api, event_name, incoming, watcher_sha, clock())
    if second != first or fresh is None or (run["id"], run["run_attempt"]) != (fresh["id"], fresh["run_attempt"]):
        return "Run, attempt, job, release or prerequisites changed; no retry."
    if second.multiple:
        api.retry_failed(run["id"])
    else:
        api.retry(second.job_id)
    return f"Requeued only {second.job_name} and its dependent jobs in run {run['id']} (was attempt {run['run_attempt']}). {second.reason}"


def main():
    env = os.environ
    workflow = f"{REPO}/.github/workflows/release-retry.yml@refs/heads/main"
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
    return int(message.startswith("::error::"))


if __name__ == "__main__":
    sys.exit(main())
