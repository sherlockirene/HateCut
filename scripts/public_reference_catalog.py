"""Publish fixed reference-scope metadata and the already-reviewed native runtime only."""
from base64 import b64decode
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ci_arm_release as github
import release_catalog as catalog

REPO = 'sherlockirene/HateCut'
REPO_ID = '1498136827'
WORKFLOW = '.github/workflows/public-speech-reference-catalog.yml'
TAGS = {f'v0.1.1-components-{arch}': arch for arch in catalog.ARCHES}
RUNTIME_PROOF = {
    'arm64': 'b5f72fa02ff79ea580d3fabd867b33f4ce6eece09aa69188afc0f9ab773d7305',
    'x64': '4a6e01f28de7587f8a9dcb8fe01d270e18a599afd33a8eb4d20ca7656600296e',
}
VETTED = {
    ('arm64', 'speech'): 'a653b9398195ed3a892d1d6fe81e16435e65ac6f9cb5e50f0bcdb0d192768e51',
    ('arm64', 'punctuate'): 'ee9873a10af81b4b9952fef3f62a11fe007784004632ccf976681c9d546f51ee',
    ('x64', 'speech'): '1f1305e327b685f7f6107de88a3e9b0257c791dd77ba7bfaac494e59a12015b2',
    ('x64', 'punctuate'): 'b1cd7b622b385c6281c1783407db86d7d7cec40e925d6838fe67dfba18494edb',
}
require = github.require


def context():
    e = os.environ
    tag = e.get('GITHUB_REF_NAME', '')
    commit = e.get('GITHUB_SHA', '')
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == REPO and e.get('GITHUB_REPOSITORY_ID') == REPO_ID
            and e.get('GITHUB_EVENT_NAME') == 'push' and e.get('GITHUB_ACTOR') == 'sherlockirene'
            and e.get('GITHUB_TRIGGERING_ACTOR') == 'sherlockirene'
            and tag in TAGS and e.get('GITHUB_REF') == 'refs/tags/'+tag
            and e.get('GITHUB_WORKFLOW_REF') == f'{REPO}/{WORKFLOW}@refs/tags/{tag}'
            and re.fullmatch('[a-f0-9]{40}', commit), 'protected exact reference component tag')
    return tag, TAGS[tag], commit


def manifests(arch):
    result = {}
    for group, names in catalog.GROUPS.items():
        data = Path('scripts/native-speech/reference-catalog', f'{arch}-{group}.json').read_bytes()
        require(github.sha(data) == VETTED[arch, group], 'fixed reviewed reference manifest')
        doc = json.loads(data)
        require(doc['arch'] == catalog.ARCHES[arch] and doc['id'] == group
                and doc['purpose'] == 'reference-only'
                and tuple(row['name'] for row in doc['files']) == names, 'reference manifest not production')
        result[group] = data
    return result


def runtime(arch, docs):
    tag = 'v0.1.0-components-'+arch
    root = f'https://github.com/{REPO}/releases/download/{tag}'
    entries = catalog.assets(REPO, tag)
    names = {f'speech-{name}.gz' for name in catalog.GROUPS['speech'][:3]}
    original_notices = set(json.loads(Path('scripts/native-speech/inputs.lock.json').read_text())['runtimeNotices'])
    names.update(original_notices | {'HateCut-Runtime.md', 'runtime-candidate.json'})
    require(set(entries) == names | {'SHA256SUMS.txt'}, 'runtime input contains no weights')
    files = {name: catalog.get(f'{root}/{name}', min(entries[name]['size'], 24*1024*1024)) for name in sorted(names)}
    for name, data in files.items():
        catalog.require_file(entries, name, len(data), github.sha(data))
    proof = files['runtime-candidate.json']
    require(github.sha(proof) == RUNTIME_PROOF[arch], 'exact prior verified native runtime')
    for row, signed in zip(json.loads(proof)['files'][:3], json.loads(docs['speech'])['files'][:3], strict=True):
        data = files['speech-'+row['name']+'.gz']
        require(row['packedSha256'] == github.sha(data) and len(data) == row['packed']
                and all(signed[key] == row[key] for key in ('name','size','packed','sha256')),
                'native runtime bound to reviewed catalog')
    common = catalog.assets(REPO, 'v0.1.0-components-common')
    catalog.require_file(common, 'speech-align.onnx.gz', 146747530,
        '4ff378310b9f03af78fd6d726d541a1e330a084bd9607ecec59d69f29bc6d89a')
    for group, data in docs.items():
        catalog.payloads(group, json.loads(data)['files'], entries, common)
    return files


def verify(key, sig, manifest):
    subprocess.run(['/usr/bin/openssl','dgst','-sha256','-verify',key,'-signature',sig,manifest],
                   check=True, stdout=subprocess.DEVNULL)


def authorize_publish(tag, commit):
    row = github.gh('')
    run = github.gh('/actions/runs/'+os.environ['GITHUB_RUN_ID'])
    require(row['full_name'] == REPO and str(row['id']) == REPO_ID and not row['private'] and not row['fork']
            and run['head_sha'] == commit and run['path'] == WORKFLOW and run['event'] == 'push'
            and str(run['head_repository']['id']) == REPO_ID,
            'exact public owner workflow run')
    ref = github.gh('/git/ref/tags/'+tag)['object']
    require(ref['type'] == 'commit' and ref['sha'] == commit, 'component tag unchanged')


def main(action):
    tag, arch, commit = context()
    os.umask(0o077)
    docs = manifests(arch)
    if action == 'gate':
        runtime(arch, docs)
        print('Pinned native runtime, safe upstream origins and two fixed reference manifest digests verified.')
        return
    root = Path(os.environ['RUNNER_TEMP'])
    with TemporaryDirectory(dir=root) as temp:
        path = Path(temp)
        key = path/'public.pem'
        # This is a public verifier. The independently scoped secret is only in the sign job.
        key.write_bytes(b64decode(os.environ['COMPONENT_PUBLIC_KEY_B64'], validate=True))
        if action == 'sign':
            private = path/'private.pem'
            private.write_text(os.environ.pop('COMPONENT_SIGNING_KEY'))
            dest = root/'reference-signatures'
            dest.mkdir()
            for group, body in docs.items():
                manifest = path/f'{group}.json'
                manifest.write_bytes(body)
                signature = dest/f'{group}.json.sig'
                subprocess.run(['/usr/bin/openssl','dgst','-sha256','-sign',private,'-out',signature,manifest],
                               check=True)
                verify(key, signature, manifest)
            private.unlink()
            print('Both fixed reference-only manifests signed; no weights or credentials are artifact inputs.')
            return
        require(action == 'publish' and 'COMPONENT_SIGNING_KEY' not in os.environ, 'publisher has no signing key')
        authorize_publish(tag, commit)
        files = runtime(arch, docs)
        run = os.environ['GITHUB_RUN_ID']
        artifacts = github.gh(f'/actions/runs/{run}/artifacts?per_page=100')['artifacts']
        wanted = 'reviewed-reference-signatures-'+os.environ['GITHUB_RUN_ATTEMPT']
        rows = [r for r in artifacts if r['name'] == wanted and not r['expired']]
        require(len(rows) == 1, 'exact protected same-attempt signature artifact')
        row = rows[0]
        require(str(row['workflow_run']['id']) == run and row['workflow_run']['head_sha'] == commit
                and 0 < row['size_in_bytes'] < 65536, 'bounded same-run signature artifact')
        archive = github.gh(f'/actions/artifacts/{row["id"]}/zip', raw=True)
        require(len(archive) == row['size_in_bytes'] and row['digest'] == 'sha256:'+github.sha(archive), 'signature container hash')
        signatures = github.zip_members(archive, {f'{group}.json.sig' for group in docs})
        for group, body in docs.items():
            name = group+'.json'
            (path/name).write_bytes(body)
            (path/(name+'.sig')).write_bytes(signatures[name+'.sig'])
            verify(key, path/(name+'.sig'), path/name)
            files[name] = body
        files.update(signatures)
        files['SHA256SUMS.txt'] = ''.join(f'{github.sha(body)}  {name}\n' for name,body in sorted(files.items())).encode()
        all_releases = [r for page in github.gh('/releases?per_page=100',pages=True) for r in page]
        require(not any(r['tag_name'] == tag for r in all_releases), 'no existing catalog release overwritten')
        release = github.gh('/releases','POST',dict(tag_name=tag,target_commitish=commit,
            name=f'HateCut 语音组件目录 · {arch}（参考和学习）',
            body=('参考和学习用途；不是应用安装包。只附已审查的运行库、原许可证和签名目录，'
                  '模型仍从经校验的发布方地址获取。'
                  '字级对齐使用 Alibaba/FunASR fa-zh，'
                  '见 [原模型来源和许可](https://github.com/sherlockirene/HateCut/releases/tag/v0.1.0-components-common)。'),
            draft=True,prerelease=True,make_latest='false'))
        url = f'/releases/{release["id"]}'
        for name, body in sorted(files.items()):
            (path/name).write_bytes(body)
            subprocess.run(['gh','release','upload',tag,'--repo',REPO,str(path/name)],check=True)
        state = github.gh(url)
        require(state['draft'] and state['prerelease'] and state['tag_name'] == tag, 'exact draft before promotion')
        github.verify_assets(state['assets'],files)
        authorize_publish(tag, commit)
        state = github.gh(url,'PATCH',dict(draft=False,prerelease=True,make_latest='false'))
        require(not state['draft'] and state['prerelease'] and state['tag_name'] == tag,'non-latest reference only')
        github.verify_assets(state['assets'],files)
        print(state['html_url'])


if __name__ == '__main__':
    main(sys.argv[1])
