"""Owner-operated release recovery from an exact signed attempt. Read-only by default."""
import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import ci_public_macos as ci
from ci_release_watchdog import ARM, X64, WINDOWS, REPO, REPO_ID

REQUIRED = ('gate', ARM, X64, *WINDOWS, 'verify', 'sign')
require = ci.require


def validate(run, jobs, version, commit, run_id, attempt):
    require(run['id'] == run_id and run['head_sha'] == commit and run['head_branch'] == 'v'+version
            and run['status'] == 'completed' and run['event'] == 'push' and run['path'] == ci.WORKFLOW
            and run['actor']['login'] == REPO.split('/')[0] and run['head_repository']['id'] == REPO_ID
            and 1 <= attempt <= run['run_attempt'], 'completed owner release for the exact tag')
    for name in REQUIRED:
        rows = [j for j in jobs if j['name'] == name]
        require(len(rows) == 1 and rows[0]['status'] == 'completed' and rows[0]['conclusion'] == 'success'
                and rows[0]['run_id'] == run_id and rows[0]['head_sha'] == commit
                and rows[0]['run_attempt'] == attempt, 'successful source job: '+name)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def recover(run_id, attempt, publish):
    os.umask(0o077)
    require(not output('git', 'status', '--porcelain') and output('gh','api','user','--jq','.login')
            == REPO.split('/')[0], 'clean checkout and repository owner')
    commit = output('git','rev-parse','HEAD')
    version = json.loads(Path('package.json').read_text())['version']
    require(ci.package.TAG.fullmatch('v'+version), 'stable app version')
    variables = {v['name']:v['value'] for v in json.loads(output(
        'gh','variable','list','--repo',REPO,'--json','name,value'))}
    require(variables['HATECUT_PUBLIC_RELEASE_ENABLED'] == 'true', 'public release enabled')
    for name in list(os.environ):
        if name.startswith(('HATECUT_', 'TAURI_SIGNING_')):
            del os.environ[name]
    os.environ.update(GITHUB_REPOSITORY=REPO, GITHUB_REPOSITORY_ID=str(REPO_ID),
        GITHUB_SHA=commit, GITHUB_RUN_ID=str(run_id), GITHUB_RUN_ATTEMPT=str(attempt),
        HATECUT_RELEASE_CHANNEL='public', HATECUT_REPO_PRIVATE='false', HATECUT_REPO_FORK='false',
        HATECUT_PUBLIC_CATALOG='1', HATECUT_COMPONENT_REPOSITORY=REPO, HATECUT_ENABLE_COREML_ASR='1',
        HATECUT_COMPONENT_TAG_ARM64='dependencies', HATECUT_COMPONENT_TAG_X64='dependencies',
        HATECUT_COMPONENT_ALIGN_TAG='dependencies',
        HATECUT_COMPONENT_DEPENDENCY_PREFIX=ci.release_catalog.PRODUCTION_PREFIX)
    for key in ('HATECUT_UPDATER_PUBLIC_KEY','HATECUT_COMPONENT_PUBLIC_KEY_B64',
                'HATECUT_PUBLIC_COMPONENT_RELEASES_APPROVED'):
        os.environ[key] = variables[key]
    ci.release_catalog.config()
    path = f'/actions/runs/{run_id}'

    def source(v):
        sha = ci.exact_commit(v)
        jobs = ci.package.gh(f'{path}/attempts/{attempt}/jobs?per_page=100')['jobs']
        validate(ci.package.gh(path), jobs, v, sha, run_id, attempt)
        return sha

    source(version)
    ci.check_catalogs()
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        files = ci.assemble(version, commit, folder)
        for name, data in sorted(files.items()):
            print(ci.package.sha(data), name)
        if publish:
            ci.upload_complete_draft(version, commit, folder, files, source_check=source, resume=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run_id',type=int)
    parser.add_argument('attempt',type=int)
    parser.add_argument('--publish',action='store_true')
    args = parser.parse_args()
    recover(args.run_id, args.attempt, args.publish)
