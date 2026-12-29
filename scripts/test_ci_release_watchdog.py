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
        "updated_at": (NOW - timedelta(minutes=16)).isoformat(),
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

    def decide(self, run, jobs, artifacts=(), annotations=None, **override):
        return watch.decide(
            run, {j["name"]: j for j in jobs}, list(artifacts),
            lambda job: (annotations or {}).get(job["id"], []),
            now=NOW, **override,
        )

    def test_publish_only_after_bot_skip_requires_intact_graph_and_prior_evidence(self):
        run = completed_run("0.1.35", 4, conclusion="skipped", triggering_actor={"login":"github-actions[bot]"})
        names = ("gate", watch.ARM, watch.X64, *watch.WINDOWS, "verify", "sign")
        jobs = [passed_stage(name, i, 1) for i, name in enumerate(names, 1)]
        jobs.append(done("publish", 19, 4, "skipped", None))
        artifacts = [action_artifact(f"{kind}-{arch}-1")
                     for kind in ("unsigned", "signature") for arch in ("arm64", "x64", "windows")]
        artifacts += [action_artifact(n) for n in ("release-dmg-arm64-1", "release-dmg-x64-1", "release-nsis-windows-1")]
        old = done("publish", 18, 3, "cancelled", None)
        history = lambda attempt, name: old if (attempt, name) == (3, "publish") else None
        def check():
            return self.decide(run, jobs, artifacts, {18: infra()}, prior_job=history)
        jobs[-2]["steps"].append({"name": "Sign only verified windows bytes", "conclusion": "success"})
        self.assertEqual(check().job_id, 19)
        self.assertIsNone(self.decide(run, jobs, artifacts, {}, prior_job=history).job_id)
        for key, value in (("head_sha", "b"*40), ("runner_id", 1), ("conclusion", "skipped")):
            saved = old[key]
            old[key] = value
            self.assertIsNone(check().job_id)
            old[key] = saved
        jobs[-2]["steps"][-1]["conclusion"] = "failure"
        self.assertIsNone(check().job_id)
        jobs[-2]["steps"][-1]["conclusion"] = "success"
        artifacts[0]["expired"] = True
        self.assertIsNone(check().job_id)
        artifacts[0]["expired"] = False
        run["triggering_actor"]["login"] = "somebody"
        self.assertIsNone(check().job_id)
        run["triggering_actor"]["login"] = "github-actions[bot]"
        jobs[:] = [jobs[0], done("windows", 55, 4, "skipped", None), jobs[-1]]
        self.assertIsNone(check().job_id)
        self.assertIn("manual", check().reason)

    def test_scope_and_previous_release_exclusion(self):
        self.assertTrue(watch.eligible(completed_run(), NOW))
        for version in ("0.1.26", "0.1.27", "0.1.28", "0.1.29-reference", "00.01.29", "0.1.29-try"):
            self.assertFalse(watch.eligible(completed_run(version), NOW))
        self.assertFalse(watch.eligible(completed_run(event="pull_request"), NOW))
        self.assertFalse(watch.eligible(completed_run(path=".github/workflows/other.yml"), NOW))
        self.assertFalse(watch.eligible(completed_run(head_repository={"id": 2}), NOW))
        self.assertFalse(watch.eligible(completed_run(actor={"login": "other"}), NOW))
        self.assertFalse(watch.eligible(completed_run(conclusion="cancelled"), NOW))
        self.assertTrue(watch.eligible(completed_run(attempt=95), NOW))
        self.assertFalse(watch.eligible(completed_run(created_at=(NOW-timedelta(hours=24)).isoformat()), NOW))
        for state in ("queued","in_progress","waiting"):
            self.assertFalse(watch.eligible(completed_run(status=state), NOW))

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

    def test_never_retry_code_timeouts_mixed_failures_or_user_cancellation(self):
        jobs = [passed_stage("gate",1), done(watch.ARM,2,result="cancelled",runner=None),
                done(watch.X64,3,result="failure",runner=None)]
        for reason in ["TestTimeoutError: Test timed out in 5000ms.", "cancelled by user",
                       "HTTP 503", "build failed", "signature failed", ""]:
            ann = [{"annotation_level":"failure","message":reason}]
            self.assertIsNone(self.decide(completed_run(),jobs,annotations={2:infra(),3:ann}).job_id)
        for change in ({"steps":[{"name":"build"}]}, {"runner_id":1}, {"runner_name":"hosted"}):
            bad = jobs[:-1]+[dict(jobs[-1],**change)]
            self.assertIsNone(self.decide(completed_run(),bad,annotations={2:infra(),3:infra()}).job_id)

    def test_windows_media_allocation_skips_installer(self):
        jobs = [passed_stage("gate",1),passed_stage(watch.ARM,2),passed_stage(watch.X64,3),
                passed_stage(watch.WINDOWS[0],4), done(watch.WINDOWS[1],5,result="failure",runner=None),
                done(watch.WINDOWS[2],6,result="skipped",runner=None)]
        artifacts = [action_artifact("release-dmg-"+arch+"-1") for arch in ("arm64","x64")]
        self.assertEqual(self.decide(completed_run(),jobs,artifacts,{5:infra()}).job_id,5)
        self.assertIsNone(self.decide(completed_run(),jobs,artifacts,{5:[]}).job_id)

    def test_windows_installer_and_check_allocation_failures(self):
        for stage in (watch.WINDOWS[0], watch.WINDOWS[2]):
            jobs = [passed_stage("gate", 1), passed_stage(watch.ARM, 2), passed_stage(watch.X64, 3)]
            jobs.extend(done(name, 7, result="failure", runner=None) if name == stage
                        else passed_stage(name, i) for i, name in enumerate(watch.WINDOWS, 4))
            files = [action_artifact("release-dmg-"+arch+"-1") for arch in ("arm64","x64")]
            if stage == watch.WINDOWS[0]:
                files.append(action_artifact("release-nsis-windows-1"))
            self.assertEqual(self.decide(completed_run(), jobs, files, {7: infra()}).job_id, 7)

    def test_034_cloned_failure_needs_exact_original_evidence(self):
        old=done(watch.X64,8,1,"cancelled",None)
        old.update(started_at="2026-12-17T20:00:00Z",completed_at="2026-12-17T20:15:00Z")
        clone=dict(old,id=9,run_attempt=3,started_at="2026-12-17T21:00:00Z")
        jobs=[passed_stage("gate",1),done(watch.ARM,2,3,"cancelled",None),clone]
        def decide():
            return self.decide(completed_run(attempt=3),jobs,annotations={2:infra(),8:infra()},
                               prior_job=lambda a,n: old if a==1 and n==watch.X64 else None)
        self.assertTrue(decide().multiple)
        old["completed_at"]="2026-12-17T20:16:00Z"
        self.assertIsNone(decide().job_id)

    def test_state_boundaries_and_budget(self):
        jobs = [passed_stage("gate", 1), done(watch.ARM, 2, result="cancelled", runner=None),
                done(watch.X64, 3, result="failure", runner=None)]
        self.assertTrue(self.decide(completed_run(attempt=42), jobs, annotations={2: infra(), 3: infra()}).multiple)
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

    def retry_failed(self, run_id):
        self.requeues.append(("failed",run_id))

    def retry(self, job_id):
        self.requeues.append(job_id)


class TransportBoundary(unittest.TestCase):
    def test_scheduled_route_calls_only_exact_arm_after_fresh_check(self):
        api = FakeApi()
        result = watch.operate(api, "schedule", {}, SHA, NOW, lambda: NOW)
        self.assertIn("Requeued only " + watch.ARM, result)
        self.assertEqual(api.requeues, [3])

    def test_both_unassigned_use_one_failed_jobs_request(self):
        api = FakeApi()
        api.jobs[1]=done(watch.X64,2,2,"failure",None)
        get=api.get
        api.get=lambda path,**kw: infra() if path=="/check-runs/2/annotations?per_page=100" else get(path,**kw)
        watch.operate(api,"schedule",{},SHA,NOW,lambda:NOW)
        self.assertEqual(api.requeues,[("failed",9000)])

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
