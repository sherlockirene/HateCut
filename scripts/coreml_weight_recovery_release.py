"""Recovery-only append to the reviewed existing dependencies release."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys

REPO = "sherlockirene/HateCut"
TAG = "coreml-weight-recovery-0.1.0"
BASE = "96bd0507e6ca90e7922e4011c820618eb8254c02"
ASSET = "speech-production-0.1.1-arm64-sensevoice-coreml-encoder-weight.bin.gz"
SIZE = 209413526
SHA = "199c2195890b0ace34f3cfcfef29dd5eee7f9f54eb8abed2b7464325084c5bda"
RELEASE_ID = 484474769
BASELINE = 485861159
LOCK = Path(__file__).resolve().parent / "native-speech/coreml/production-release.lock.json"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def gh(path):
    return subprocess.check_output(["gh", "api", f"repos/{REPO}" + path], text=True)


def context(env):
    sha = env.get("GITHUB_SHA", "")
    ref = "refs/tags/" + TAG
    require(env.get("GITHUB_ACTIONS") == "true"
            and env.get("GITHUB_SERVER_URL") == "https://github.com"
            and env.get("GITHUB_REPOSITORY") == REPO
            and env.get("GITHUB_REPOSITORY_ID") == "1498136827"
            and env.get("GITHUB_EVENT_NAME") == "push" and env.get("GITHUB_REF") == ref
            and env.get("GITHUB_ACTOR") == "sherlockirene"
            and env.get("GITHUB_TRIGGERING_ACTOR") == "sherlockirene"
            and env.get("GITHUB_WORKFLOW_REF") ==
            f"{REPO}/.github/workflows/public-coreml-weight-recovery.yml@{ref}"
            and re.fullmatch(r"[a-f0-9]{40}", sha),
            "not the exact reviewed recovery context")
    return sha


def publication_state(repo, head, ref, latest, release, lock, sha):
    require(repo["id"] == 1498136827 and repo["full_name"] == REPO and not repo["private"]
            and not repo["fork"] and repo["default_branch"] == "main", "wrong repository")
    require(head["object"]["type"] == "commit" and head["object"]["sha"] == BASE,
            "reviewed main source moved; original signer must stay on its exact main")
    require(ref["object"]["type"] == "commit" and ref["object"]["sha"] == sha,
            "the one recovery tag moved")
    require(latest["id"] == BASELINE and latest["tag_name"] == "v0.1.24", "latest stable changed")
    require(release["id"] == lock["releaseId"] == RELEASE_ID and release["tag_name"] == "dependencies"
            and release["name"] == "HateCut 构建与模型依赖" and not release["draft"]
            and release["prerelease"], "wrong target release")
    data = release["assets"]
    by_name = {a["name"]: a for a in data}
    require(len(by_name) == len(data), "duplicate assets")
    require(lock["assets"][ASSET] == {"size": SIZE, "sha256": SHA}, "wrong reviewed asset lock")
    for name, pin in lock["assets"].items():
        if name == ASSET and ASSET not in by_name:
            continue
        item = by_name.get(name, {})
        require(item.get("state") == "uploaded" and item.get("size") == pin["size"]
                and item.get("digest") == "sha256:" + pin["sha256"], "unexpected existing bytes: " + name)
    return ASSET in by_name


def remote_state(lock, sha):
    return publication_state(*(json.loads(gh(path)) for path in (
        "", "/git/ref/heads/main", f"/git/ref/tags/{TAG}", "/releases/latest",
        "/releases/tags/dependencies",
    )), lock, sha)


def main(folder):
    sha = context(os.environ)
    lock = json.loads(LOCK.read_text())
    candidate = folder / ASSET
    require(candidate.is_file() and not candidate.is_symlink() and candidate.stat().st_size == SIZE,
            "wrong local candidate")
    subprocess.run([sys.executable, Path(__file__).resolve().parent /
                    "native-speech/coreml_recover_weight.py", folder, "--verify-only"],
                   check=True, env={k:v for k,v in os.environ.items() if k != "GH_TOKEN"})
    if not remote_state(lock, sha):
        appended = subprocess.run(["gh", "release", "upload", "dependencies", candidate, "--repo", REPO])
        # A concurrent transfer can win the official name without permitting
        # this job to overwrite it. Re-read the independently verified object.
        if appended.returncode:
            require(remote_state(lock, sha), "upload failed and no exact approved object arrived")
    else:
        print("The exact immutable attachment is already present; nothing overwritten.", flush=True)
    require(remote_state(lock, sha), "GitHub has not accepted the exact reviewed bytes")
    # Independent, anonymous HEAD checks the public delivery surface without exposing a redirect URL.
    clean = {k:v for k,v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN")}
    check = subprocess.check_output(["/usr/bin/curl", "-q", "--proto", "=https", "--proto-redir", "=https",
        "-fsSIL", "--retry", "2", "--max-redirs", "4", "--max-time", "45",
        f"https://github.com/{REPO}/releases/download/dependencies/{ASSET}"], env=clean, text=True)
    last = check.strip().replace("\r", "").split("\n\n")[-1]
    require(re.search(r"(?mi)^content-length:\s*" + str(SIZE) + r"$", last), "public length differs")
    print(f"Exact asset public: {ASSET}, {SIZE} bytes, sha256:{SHA}")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
