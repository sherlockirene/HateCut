"""Publish only the fixed, audited reference ONNX and its attribution, never an app release."""
from gzip import GzipFile
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

import ci_arm_release as package

REPOSITORY = 'sherlockirene/HateCut'
REPOSITORY_ID = 1498136827
WORKFLOW = '.github/workflows/fa-zh-conversion.yml'
TAG = 'v0.1.0-components-common'
GRAPH_FILE = 'speech-align.onnx.gz'
GRAPH_BYTES = 158726621
GRAPH_SHA = '7d196f7d3be148b6a0add92754467d1e647d0fccd4c59e5e53e89beef97b2d00'
LICENSE_SHA = '7dba975a2069691db4992b0592d70828b330d2f8a30a71450f4e152a554e84f8'
FILES = {GRAPH_FILE, 'MODEL_LICENSE', 'SOURCE.md', 'SHA256SUMS.txt'}
require = package.require


def audit(files):
    require(set(files) == FILES and all(files.values()), 'exact one-model file inventory')
    expected = ''.join(f'{package.sha(files[n])}  {n}\n' for n in sorted(FILES-{'SHA256SUMS.txt'}))
    require(files['SHA256SUMS.txt'].decode() == expected
            and package.sha(files['MODEL_LICENSE']) == LICENSE_SHA
            and files['SOURCE.md'] == Path('docs/fa-zh-reference.md').read_bytes(), 'fixed license, notice, file checksums')
    require(len(files[GRAPH_FILE]) < GRAPH_BYTES, 'expected compressed ONNX')
    digest = sha256()
    size = 0
    with GzipFile(fileobj=BytesIO(files[GRAPH_FILE])) as stream:
        for data in iter(lambda: stream.read(1048576), b''):
            size += len(data)
            require(size <= GRAPH_BYTES, 'bounded decompression')
            digest.update(data)
    require(size == GRAPH_BYTES and digest.hexdigest() == GRAPH_SHA, 'exact known fa-zh ONNX')


def reviewed_context():
    e = os.environ
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == REPOSITORY and e.get('GITHUB_REPOSITORY_ID') == str(REPOSITORY_ID)
            and e.get('GITHUB_REF') == 'refs/heads/main'
            and e.get('GITHUB_WORKFLOW_REF') == f'{REPOSITORY}/{WORKFLOW}@refs/heads/main'
            and e.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and e.get('PUBLISH_REFERENCE') == 'true'
            and e.get('GITHUB_ACTOR') == 'sherlockirene'
            and re.fullmatch('[a-f0-9]{40}', e.get('GITHUB_SHA', ''))
            and re.fullmatch('[1-9][0-9]*', e.get('GITHUB_RUN_ID', ''))
            and re.fullmatch('[1-9][0-9]*', e.get('GITHUB_RUN_ATTEMPT', '')), 'explicit approved public model dispatch')
    repo = package.gh('')
    require(repo['id'] == REPOSITORY_ID and repo['full_name'] == REPOSITORY
            and not repo['private'] and not repo['fork'], 'exact public destination')
    commit = e['GITHUB_SHA']
    main = package.gh('/git/ref/heads/main')['object']
    require(main['type'] == 'commit' and main['sha'] == commit, 'reviewed main has not moved')
    run = package.gh('/actions/runs/'+e['GITHUB_RUN_ID'])
    require(run['head_sha'] == commit and run['path'] == WORKFLOW and run['event'] == 'workflow_dispatch'
            and run['triggering_actor']['login'] == 'sherlockirene'
            and run['head_repository']['id'] == REPOSITORY_ID, 'same owner-dispatched conversion run')
    return commit


def fetch(commit):
    e = os.environ
    outputs = package.gh('/actions/runs/'+e['GITHUB_RUN_ID']+'/artifacts?per_page=100')['artifacts']
    require(len(outputs) == 1, 'one intended reference artifact')
    item = outputs[0]
    wr = item['workflow_run']
    require(not item['expired'] and 0 < item['size_in_bytes'] <= package.LIMIT
            and item['name'] == 'fa-zh-reference-'+e['GITHUB_RUN_ATTEMPT']
            and str(wr['id']) == e['GITHUB_RUN_ID'] and wr['head_sha'] == commit, 'same-run exact reference package')
    data = package.gh(f'/actions/artifacts/{item["id"]}/zip', raw=True)
    require('sha256:'+package.sha(data) == item['digest'], 'reference archive digest')
    return package.zip_members(data, FILES)


def publish(commit, files):
    require(reviewed_context() == commit, 'checked commit immediately before publishing')
    require(not package.gh('/git/matching-refs/tags/'+TAG), 'model tag does not already exist')
    all_releases = [row for page in package.gh('/releases?per_page=100', pages=True) for row in page]
    require(not any(r['tag_name'] == TAG for r in all_releases), 'no same-name release or draft')
    release = package.gh('/releases', 'POST', dict(tag_name=TAG, target_commitish=commit,
        name='FunASR fa-zh ONNX · 参考与学习（非应用安装包）', body=files['SOURCE.md'].decode(),
        draft=True, prerelease=True, make_latest='false'))
    url = f'/releases/{release["id"]}'
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
        done = {}
        for name in sorted(files):
            path = Path(tmp)/name
            path.write_bytes(files[name])
            subprocess.run(['gh','release','upload',TAG,'--repo',REPOSITORY,str(path)], check=True)
            done[name] = files[name]
            current = package.gh(url)
            require(current['draft'] and current['prerelease'] and current['tag_name'] == TAG
                    and current['target_commitish'] == commit, 'same unlisted model draft')
            package.verify_assets(current['assets'], done)
    require(reviewed_context() == commit, 'checked commit before promotion')
    result = package.gh(url, 'PATCH', dict(draft=False, prerelease=True, make_latest='false'))
    require(result['prerelease'] and not result['draft'] and result['tag_name'] == TAG, 'reference-only model release')
    package.verify_assets(result['assets'], files)
    print(result['html_url'])


if __name__ == '__main__':
    os.umask(0o077)
    head = reviewed_context()
    assets = fetch(head)
    audit(assets)
    publish(head, assets)
