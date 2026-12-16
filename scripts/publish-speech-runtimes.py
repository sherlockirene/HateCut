"""Publish only our adapted runtime binaries and their pinned notices, not model payloads."""
from gzip import GzipFile
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import ci_arm_release as package

REPO = 'sherlockirene/HateCut'
REPO_ID = 1498136827
WORKFLOW = '.github/workflows/public-speech-runtime-release.yml'
ARCH = {'arm64': 'aarch64', 'x64': 'x86_64'}
MACH_HEADER = {'arm64': bytes.fromhex('cffaedfe0c000001'), 'x64': bytes.fromhex('cffaedfe07000001')}
TAGS = {arch: 'v0.1.0-components-'+arch for arch in ARCH}
BINARIES = ('podcast-speech', 'libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib')
NOTICES = json.loads(Path('scripts/native-speech/inputs.lock.json').read_text())['runtimeNotices']
require = package.require


def provenance():
    e = os.environ
    commit, run_id, attempt = (e.get(k, '') for k in ('GITHUB_SHA', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'))
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == REPO and e.get('GITHUB_REPOSITORY_ID') == str(REPO_ID)
            and e.get('GITHUB_WORKFLOW_REF') == f'{REPO}/{WORKFLOW}@refs/heads/main'
            and e.get('GITHUB_REF') == 'refs/heads/main' and e.get('GITHUB_EVENT_NAME') == 'workflow_dispatch'
            and e.get('GITHUB_ACTOR') == 'sherlockirene' and e.get('PUBLISH_RUNTIME') == 'true'
            and re.fullmatch('[a-f0-9]{40}', commit) and re.fullmatch('[1-9][0-9]*', run_id)
            and re.fullmatch('[1-9][0-9]*', attempt), 'explicit owner runtime-only workflow')
    repo, run = package.gh(''), package.gh('/actions/runs/'+run_id)
    require(repo['id'] == REPO_ID and repo['full_name'] == REPO and not repo['private'] and not repo['fork']
            and run['head_sha'] == commit and run['path'] == WORKFLOW and run['event'] == 'workflow_dispatch'
            and run['triggering_actor']['login'] == 'sherlockirene' and run['head_repository']['id'] == REPO_ID
            and package.gh('/git/ref/heads/main')['object']['sha'] == commit, 'unchanged exact public source')
    return commit, run_id, attempt


def check_artifact(item, arch, commit, run, attempt):
    meta = item['workflow_run']
    require(not item['expired'] and item['name'] == f'speech-runtime-{arch}-{attempt}'
            and str(meta['id']) == run and meta['head_sha'] == commit
            and 0 < item['size_in_bytes'] <= package.LIMIT, 'same-run architecture artifact')
    payload = package.gh(f'/actions/artifacts/{item["id"]}/zip', raw=True)
    require(item['digest'] == 'sha256:'+package.sha(payload), 'Actions runtime archive digest')
    paths = {f'speech-{name}.gz' for name in BINARIES}|{'runtime-candidate.json'}
    notices = {'notices/'+name for name in NOTICES}|{'notices/HateCut-Runtime.md'}
    # Actions may add normal directory entries. Accept exactly one known optional directory entry.
    with ZipFile(BytesIO(payload)) as zipfile:
        dirs = {row.filename for row in zipfile.infolist() if row.is_dir()}
    require(dirs <= {'notices/'}, 'expected bounded notice directory')
    with ZipFile(BytesIO(payload)) as zipfile:
        entries = [r for r in zipfile.infolist() if not r.is_dir()]
        require(len(entries) == len(paths|notices) and {r.filename for r in entries} == paths|notices
                and sum(r.file_size for r in entries) < package.LIMIT
                and all(r.file_size > 0 for r in entries), 'no weights or unexpected asset paths')
        files = {r.filename:zipfile.read(r) for r in entries}
    catalog = json.loads(files['runtime-candidate.json'])
    require(catalog['status'] == 'partial-runtime-candidate' and catalog['arch'] == ARCH[arch]
            and catalog['missing'] == {'speech':['model.int8.onnx','tokens.txt','align.onnx'],'punctuate':['punc.onnx']},
            'runtime proof is complete only for its stated subset')
    kept = {row['name']:row for row in catalog['files']}
    require(list(kept) == [*BINARIES,'vad.onnx'], 'only known runtime proof entries')
    for name in BINARIES:
        row = kept[name]
        body = files[f'speech-{name}.gz']
        require(len(body) == row['packed'] and package.sha(body) == row['packedSha256']
                and 0 < row['size'] < package.LIMIT, 'packed native binary identity')
        digest, size = sha256(), 0
        with GzipFile(fileobj=BytesIO(body)) as unzipped:
            header = unzipped.read(8)
            require(header == MACH_HEADER[arch], 'exact thin native Mach-O architecture')
            digest.update(header)
            size = len(header)
            for data in iter(lambda:unzipped.read(1048576),b''):
                size += len(data)
                require(size <= row['size'], 'bounded decompression')
                digest.update(data)
        require(size == row['size'] and digest.hexdigest() == row['sha256'], 'native binary digest')
    for name, info in NOTICES.items():
        require(package.sha(files['notices/'+name]) == info['sha256'], 'original upstream notice')
    output = {name:body for name,body in files.items() if name in paths}
    output.update({name.removeprefix('notices/'):files[name] for name in notices})
    output['SHA256SUMS.txt'] = ''.join(f'{package.sha(output[n])}  {n}\n' for n in sorted(output)).encode()
    return output


def draft(tag, arch, commit, files):
    result=package.gh('/releases','POST',dict(tag_name=tag,target_commitish=commit,
        name=f'HateCut 语音运行库 · {arch}（不含模型）',
        body=(f'仅原生运行库的参考预发行，不是完整模型目录，不安装或更新 HateCut 应用。'
              f'运行库构建、加载路径与签名说明见附件，全部对应源代码见本标签（{commit}）。'
              f'Sherpa-ONNX、ONNX Runtime 和其他组件分别保留自己的许可证。'
              f'Silero VAD 只用于验收，并未包含在这里。'),
        draft=True,prerelease=True,make_latest='false'))
    url=f'/releases/{result["id"]}'
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
        done={}
        for name in sorted(files):
            p=Path(tmp)/name
            p.write_bytes(files[name])
            subprocess.run(['gh','release','upload',tag,'--repo',REPO,str(p)],check=True)
            done[name]=files[name]
            state=package.gh(url)
            require(state['tag_name']==tag and state['target_commitish']==commit
                    and state['draft'] and state['prerelease'],'same unpublished runtime draft')
            package.verify_assets(state['assets'],done)
    return url


if __name__ == '__main__':
    os.umask(0o077)
    head, run_id, attempt = provenance()
    rows = package.gh(f'/actions/runs/{run_id}/artifacts?per_page=100')['artifacts']
    require(len(rows) == 2, 'both runtimes only')
    builds = {arch:check_artifact(next(r for r in rows if r['name'] == f'speech-runtime-{arch}-{attempt}'),
                                  arch,head,run_id,attempt) for arch in ARCH}
    releases = [r for page in package.gh('/releases?per_page=100',pages=True) for r in page]
    for tag in TAGS.values():
        require(not package.gh('/git/matching-refs/tags/'+tag)
                and not any(r['tag_name']==tag for r in releases), 'no overwrite or duplicate runtime tag')
    refs = {arch:draft(TAGS[arch],arch,head,builds[arch]) for arch in ARCH}
    require(provenance()[0] == head, 'unchanged source before publication')
    for arch,url in refs.items():
        released=package.gh(url,'PATCH',dict(draft=False,prerelease=True,make_latest='false'))
        require(released['tag_name']==TAGS[arch] and not released['draft'] and released['prerelease'],'runtime-only release')
        package.verify_assets(released['assets'],builds[arch])
        print(released['html_url'])
