"""Offline receipts for the guarded release retry policy. No GitHub writes."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import unittest

import ci_release_watchdog as watch

NOW = datetime(2026, 12, 17, 22, 0, tzinfo=timezone.utc)
SHA = "a" * 40


def completed_run(version="0.1.29", attempt=1, **change):
    repo = {"id": watch.REPO_ID, "full_name": watch.REPO, "private": False, "fork": False}
    return {
        "id": 9000, "workflow_id": watch.WORKFLOW_ID, "path": watch.WORKFLOW_PATH,
        "event": "push", "head_branch": f"v{version}", "head_sha": SHA,
        "run_attempt": attempt, "status": "completed", "conclusion": "failure",
        "created_at": (NOW - timedelta(hours=1)).isoformat(),
        "updated_at": (NOW - timedelta(minutes=3)).isoformat(),
        "actor": {"login": "sherlockirene"}, "repository": repo, "head_repository": repo,
        "pull_requests": [], **change,
    }


def done(name, ident, attempt=1, result="success", runner="GitHub Actions", steps=None):
    return {"name": name, "id": ident, "head_sha": SHA, "run_id": 9000, "run_attempt": attempt,
            "conclusion": result, "status": "completed", "runner_name": runner,
            "runner_id": 1 if runner else None, "steps": steps or []}


def passed_stage(name, ident=3, attempt=1):
    return done(name, ident, attempt, steps=[
        {"name": step, "conclusion": "success"} for step in watch.STEPS.get(name, ())
    ])


def action_artifact(name, run_id=9000, **override):
    return {"name": name, "workflow_run": {"id": run_id, "head_sha": SHA},
            "digest": "sha256:" + "b"*64, "size_in_bytes": 1234567,
            "expired": False, "expires_at": (NOW + timedelta(hours=2)).isoformat(),
            **override}


def infra():
    return [{"annotation_level": "failure", "message": watch.HOSTED_NOT_ACQUIRED},
            {"annotation_level": "notice", "message": "macOS arm64 capacity is constrained"}]


def timeouts(*numbers):
    entries = [{"annotation_level": "failure", "message": "Process completed with exit code 1."}]
    rows = ["Run pnpm test", f"Failed Tests {len(numbers)}"]
    for i in numbers:
        title = watch.KNOWN_TIMEOUT_TESTS[i]
        entries.append({"annotation_level": "failure", "title": title,
                        "message": "TestTimeoutError: Test timed out in 5000ms.\nFollow-up details omitted."})
        rows.extend(["FAIL  " + title, "TestTimeoutError: Test timed out in 5000ms."])
    rows.extend([f"Tests  {len(numbers)} failed | 496 passed (498)", "Error: Command failed: pnpm test",
                 "##[error]Process completed with exit code 1."])
    return entries, "\n".join(rows)


class Recovery(unittest.TestCase):
    def test_mac_retry_with_completed_windows_build(self):
        jobs = [passed_stage("gate", 1), passed_stage(watch.X64, 2),
                done(watch.ARM, 3, result="cancelled", runner=None)]
        jobs.extend(passed_stage("windows / "+name, i) for i,name in enumerate(
            ("check", "media", "installer"), 4))
        artifacts = [action_artifact("release-dmg-x64-1"), action_artifact("release-nsis-windows-1")]
        self.assertEqual(self.decide(completed_run(), jobs, artifacts, {3: infra()}).job_id, 3)
        jobs[-1]["conclusion"] = "failure"
        self.assertIsNone(self.decide(completed_run(), jobs, artifacts, {3: infra()}).job_id)

    def decide(self, run, jobs, artifacts=(), annotations=None, logs=None, **override):
        return watch.decide(
            run, {j["name"]: j for j in jobs}, list(artifacts),
            lambda job: (annotations or {}).get(job["id"], []),
            lambda job: (logs or {}).get(job["id"], ""),
            now=NOW, **override,
        )

    def test_scope_and_previous_release_exclusion(self):
        self.assertTrue(watch.eligible(completed_run(), NOW))
        for version in ("0.1.26", "0.1.27", "0.1.28", "0.1.29-reference", "00.01.29", "0.1.29-try"):
            self.assertFalse(watch.eligible(completed_run(version), NOW))
        self.assertFalse(watch.eligible(completed_run(event="pull_request"), NOW))
        self.assertFalse(watch.eligible(completed_run(path=".github/workflows/other.yml"), NOW))
        self.assertFalse(watch.eligible(completed_run(head_repository={"id": 2}), NOW))
        self.assertFalse(watch.eligible(completed_run(actor={"login": "other"}), NOW))
        self.assertFalse(watch.eligible(completed_run(conclusion="cancelled"), NOW))
        self.assertFalse(watch.eligible(completed_run(attempt=3), NOW))

    def test_028_attempt2_only_arm_and_reuse_intel(self):
        # Observation from 50152330496/attempts/2: runner never acquired for
        # ARM, x64 already succeeded and owns the single unexpired artifact.
        run = completed_run(attempt=2)
        jobs = [passed_stage("gate", 1), passed_stage(watch.X64, 2, 2),
                done(watch.ARM, 3, 2, "cancelled", None)]
        artifacts = [action_artifact("release-dmg-x64-2")]
        self.assertEqual(self.decide(run, jobs, artifacts, {3: infra()}).job_id, 3)
        self.assertIsNone(self.decide(run, jobs, [], {3: infra()}).job_id)
        self.assertIsNone(self.decide(run, jobs, [dict(artifacts[0], expired=True)], {3: infra()}).job_id)
        self.assertIsNone(self.decide(run, jobs, artifacts, {3: []}).job_id)
        self.assertIsNone(self.decide(run, jobs, artifacts, {3: infra()}, already_released=True).job_id)

    def test_cloned_success_requires_original_attempt_artifact_and_receipt(self):
        # Job-specific reruns can show x64 success stamped with the new
        # attempt number although files still belong to its original attempt.
        run = completed_run(attempt=2)
        jobs = [passed_stage("gate", 1), passed_stage(watch.X64, 10, 2),
                done(watch.ARM, 3, 2, "cancelled", None)]
        artifacts = [action_artifact("release-dmg-x64-1")]
        self.assertIsNone(self.decide(run, jobs, artifacts, {3: infra()}).job_id)
        previous = passed_stage(watch.X64, 2, 1)
        history = lambda attempt, name: previous if (attempt, name) == (1, watch.X64) else None
        self.assertEqual(self.decide(run, jobs, artifacts, {3: infra()}, prior_job=history).job_id, 3)
        previous["head_sha"] = "b" * 40
        self.assertIsNone(self.decide(run, jobs, artifacts, {3: infra()}, prior_job=history).job_id)

    def test_026_publish_never_acquired_reuses_both_signed_outputs(self):
        # 50107664892: publish worker was not acquired; no reason to
        # repeat packages/verification/signing.
        jobs = [passed_stage("gate", 1), passed_stage(watch.ARM, 2), passed_stage(watch.X64, 3),
                passed_stage("verify", 4), passed_stage("sign", 5),
                done("publish", 6, result="failure", runner=None)]
        artifacts = [action_artifact(f"{kind}-{arch}-1")
                     for kind in ("release-dmg", "unsigned", "signature") for arch in ("arm64", "x64")]
        self.assertEqual(self.decide(completed_run(), jobs, artifacts, {6: infra()}).job_id, 6)
        # Anything that acquired a runner could have partially published.
        jobs[-1] = done("publish", 6, result="failure")
        self.assertIsNone(self.decide(completed_run(), jobs, artifacts, {6: infra()}).job_id)

    def test_027_unassigned_sign_runner_and_policy_rejection_boundary(self):
        # 50123637067/attempts/2, job 154594481572: verify had succeeded,
        # sign never got a runner. A deployment-policy error is not the same.
        jobs = [passed_stage("gate", 1), passed_stage(watch.ARM, 2), passed_stage(watch.X64, 3),
                passed_stage("verify", 4), done("sign", 5, result="failure", runner=None)]
        artifacts = [action_artifact(f"{kind}-{arch}-1")
                     for kind in ("release-dmg", "unsigned") for arch in ("arm64", "x64")]
        annotations = {5: [{"annotation_level": "failure",
                            "message": "The deployment was rejected by environment protection rules."}]}
        self.assertIsNone(self.decide(completed_run(), jobs, artifacts, annotations).job_id)
        self.assertEqual(self.decide(completed_run(), jobs, artifacts, {5: infra()}).job_id, 5)

    def test_028_clean_frontend_timeouts_one_retry_but_not_other_failures(self):
        ann, log = timeouts(0, 1)
        jobs = [passed_stage("gate", 1), passed_stage(watch.ARM, 2),
                done(watch.X64, 3, result="failure", steps=[{
                    "name": watch.PACKAGE_STEP, "conclusion": "failure",
                }])]
        artifacts = [action_artifact("release-dmg-arm64-1")]
        self.assertEqual(self.decide(completed_run(), jobs, artifacts, {3: ann}, {3: log}).job_id, 3)
        for bad in ("\nAssertionError: expected a", "\nFAIL src/unknown.test.ts > unexpected", ""):
            faulty = log + bad if bad else ""
            self.assertIsNone(self.decide(completed_run(), jobs, artifacts, {3: ann}, {3: faulty}).job_id)
        self.assertIsNone(self.decide(completed_run(attempt=2), jobs, artifacts, {3: ann}, {3: log}).job_id)

    def test_028_initial_mixed_failure_uses_one_shot_timeout_first(self):
        ann, log = timeouts(0, 1)
        jobs = [passed_stage("gate", 1), done(watch.ARM, 2, result="cancelled", runner=None),
                done(watch.X64, 3, result="failure", steps=[{
                    "name": watch.PACKAGE_STEP, "conclusion": "failure",
                }])]
        self.assertEqual(self.decide(completed_run(), jobs, annotations={2: infra(), 3: ann},
                                     logs={3: log}).job_id, 3)

    def test_state_boundaries_and_budget(self):
        jobs = [passed_stage("gate", 1), done(watch.ARM, 2, result="cancelled", runner=None),
                done(watch.X64, 3, result="failure", runner=None)]
        self.assertIsNone(self.decide(completed_run(attempt=2), jobs, annotations={2: infra(), 3: infra()}).job_id)
        cutoff = (NOW - timedelta(seconds=3)).isoformat()
        self.assertIsNone(self.decide(completed_run(updated_at=cutoff), jobs, annotations={2: infra(), 3: infra()}).job_id)
        invalid = deepcopy(jobs)
        invalid[1]["head_sha"] = "f" * 40
        self.assertIsNone(self.decide(completed_run(), invalid, annotations={2: infra(), 3: infra()}).job_id)
        self.assertIsNone(self.decide(completed_run(), jobs, annotations={2: infra(), 3: infra()}, other_active=True).job_id)


class FakeApi:
    def __init__(self, change_on_second=False):
        self.run = completed_run(attempt=2)
        self.jobs = [passed_stage("gate", 1), passed_stage(watch.X64, 2, 2),
                     done(watch.ARM, 3, 2, "cancelled", None)]
        self.requeues = []
        self.change_on_second = change_on_second
        self.main_reads = 0

    def get(self, path, allow_missing=False):
        if not path:
            return {**self.run["repository"], "default_branch": "main"}
        if path == "/git/ref/heads/main":
            self.main_reads += 1
            return {"object": {"type": "commit", "sha": "d"*40 if self.change_on_second and self.main_reads == 2 else SHA}}
        if path == "/git/ref/tags/v0.1.29":
            return {"object": {"type": "commit", "sha": SHA}}
        if path == "/releases/tags/v0.1.29" or path == "/releases/latest":
            assert allow_missing
            return None
        if path == watch.RUNS:
            return {"workflow_runs": [self.run]}
        if path == "/actions/runs/9000":
            return self.run
        if path == "/actions/runs/9000/jobs?filter=latest&per_page=100":
            return {"jobs": self.jobs}
        if path == "/actions/runs/9000/artifacts?per_page=100":
            return {"artifacts": [action_artifact("release-dmg-x64-2")]}
        if path == "/check-runs/3/annotations?per_page=100":
            return infra()
        raise AssertionError(path)

    def logs(self, job):
        raise AssertionError(f"unexpected log retrieval for job {job['id']}")

    def retry(self, job_id):
        self.requeues.append(job_id)


class TransportBoundary(unittest.TestCase):
    def test_scheduled_route_calls_only_exact_arm_after_fresh_check(self):
        api = FakeApi()
        result = watch.operate(api, "schedule", {}, SHA, NOW, lambda: NOW)
        self.assertIn("Requeued only " + watch.ARM, result)
        self.assertEqual(api.requeues, [3])

    def test_stale_webhook_and_changed_main_cannot_mutate(self):
        api = FakeApi()
        event = {"workflow_run": {"id": 9000, "workflow_id": watch.WORKFLOW_ID, "run_attempt": 1}}
        watch.operate(api, "workflow_run", event, SHA, NOW, lambda: NOW)
        self.assertEqual(api.requeues, [])
        api = FakeApi(change_on_second=True)
        self.assertIn("changed", watch.operate(api, "schedule", {}, SHA, NOW, lambda: NOW))
        self.assertEqual(api.requeues, [])


if __name__ == "__main__":
    unittest.main()
