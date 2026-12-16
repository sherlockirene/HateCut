"""Move already-approved, byte-identical reference payloads, without a signing key."""
from base64 import b64decode
from gzip import GzipFile
from hashlib import file_digest
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

import ci_arm_release as github
import dependency_release as dependencies
import public_reference_catalog as approved
import release_catalog as catalog

WORKFLOW = '.github/workflows/public-speech-dependencies.yml'
LOCK = Path('scripts/native-speech/dependencies-reference.lock.json')
PREFIX = 'speech-reference-0.1.0'
require = github.require


def prove():
    e = os.environ
    sha, run = e.get('GITHUB_SHA', ''), e.get('GITHUB_RUN_ID', '')
    repo = dependencies.REPO
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == repo and e.get('GITHUB_REPOSITORY_ID') == str(dependencies.REPO_ID)
            and e.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and e.get('GITHUB_ACTOR') == 'sherlockirene'
            and e.get('GITHUB_TRIGGERING_ACTOR') == 'sherlockirene' and e.get('GITHUB_REF') == 'refs/heads/main'
            and e.get('GITHUB_WORKFLOW_REF') == f'{repo}/{WORKFLOW}@refs/heads/main'
            and re.fullmatch(r'[0-9a-f]{40}', sha) and run.isdigit()
            and 'COMPONENT_SIGNING_KEY' not in e, 'exact owner dispatch without signing key')
    row = github.gh('')
    action = github.gh('/actions/runs/'+run)
    ref = github.gh('/git/ref/heads/main')['object']
    require(row['id'] == dependencies.REPO_ID and not row['private'] and not row['fork']
            and action['head_repository']['id'] == row['id'] and action['head_sha'] == sha
            and action['head_branch'] == 'main' and action['path'] == WORKFLOW
            and action['event'] == 'workflow_dispatch' and ref['type'] == 'commit'
            and github.gh('/compare/'+sha+'...'+ref['sha'])['status'] in ('identical','ahead'),
            'reviewed public model migration source')
    return sha


def fetch(tag, name, entry):
    size = entry['bytes']
    require(type(size) is int and 0 < size <= catalog.ALIGN_SIZE
            and re.fullmatch('[0-9a-f]{64}', entry['sha256']), 'pinned input size/digest')
    url = f'https://github.com/{dependencies.REPO}/releases/download/{tag}/{name}'
    data = subprocess.check_output(['/usr/bin/curl', '-q', '-fLsS', '--proto', '=https', '--proto-redir', '=https',
        '--max-redirs', '4', '--retry', '2', '--connect-timeout', '8', '--max-time', '150',
        '--max-filesize', str(size), url], env={'PATH':'/usr/bin:/bin'})
    require(len(data) == size and github.sha(data) == entry['sha256'], 'original published bytes: '+name)
    return data


def content(collect=fetch):
    lock = json.loads(LOCK.read_text())
    licenses = set(json.loads(Path('scripts/native-speech/inputs.lock.json').read_text())['runtimeNotices'])
    original_runtime = {'HateCut-Runtime.md', 'runtime-candidate.json'} | licenses
    original_runtime |= {f'speech-{name}.gz' for name in catalog.GROUPS['speech'][:3]}
    for group in catalog.GROUPS:
        original_runtime |= {f'{group}.json', f'{group}.json.sig'}
    sources = {f'{PREFIX}-{arch}-{name}':(f'v0.1.1-components-{arch}',name)
               for arch in catalog.ARCHES for name in original_runtime}
    sources.update({f'{PREFIX}-{name}':('v0.1.0-components-common',name)
                    for name in ('MODEL_LICENSE','SOURCE.md','speech-align.onnx.gz')})
    require(set(lock) == set(sources), 'exact authorized runtime, catalog and alignment inventory')
    files = {}
    for name, (tag, source) in sources.items():
        entry = lock[name]
        require(entry['fromTag'] == tag and entry['fromName'] == source, 'fixed re-publication source')
        files[name] = collect(tag, source, entry)
    return files


def verify(files, public, temp):
    key = temp/'public.pem'
    key.write_bytes(public)
    packed_align = files[f'{PREFIX}-speech-align.onnx.gz']
    require(len(packed_align) == catalog.ALIGN_SIZE and github.sha(packed_align) == catalog.ALIGN_SHA,
            'unchanged attributed common alignment artifact')
    with GzipFile(fileobj=BytesIO(packed_align)) as stream:
        align_sha = file_digest(stream, 'sha256').hexdigest()
    for arch in catalog.ARCHES:
        prefix = PREFIX+'-'+arch+'-'
        proof = files[prefix+'runtime-candidate.json']
        require(github.sha(proof) == approved.RUNTIME_PROOF[arch], 'reviewed exact native architecture')
        built = json.loads(proof)['files'][:3]
        for group, reviewed in approved.manifests(arch).items():
            path = temp/f'{group}.json'
            sig = temp/f'{group}.json.sig'
            data = files[prefix+path.name]
            require(data == reviewed, 'already-approved exact catalog message')
            path.write_bytes(data)
            sig.write_bytes(files[prefix+sig.name])
            approved.verify(key, sig, path)
            if group == 'speech':
                rows = json.loads(data)['files']
                require(rows[5]['sha256'] == align_sha, 'common alignment fits both signed catalogs')
                for row, runtime in zip(rows[:3],built,strict=True):
                    payload = files[prefix+f'speech-{row["name"]}.gz']
                    require(len(payload) == row['packed'] and github.sha(payload) == runtime['packedSha256']
                            and all(row[k] == runtime[k] for k in ('name','size','sha256','packed')),
                            'signed native runtime and transferred bytes')


def main():
    sha = prove()
    files = content()
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as root:
        verify(files, b64decode(os.environ['COMPONENT_PUBLIC_KEY_B64'],validate=True),Path(root))
    files[f'{PREFIX}-SHA256SUMS.txt'] = ''.join(f'{github.sha(data)}  {name}\n'
                                               for name,data in sorted(files.items())).encode()
    dependencies.publish(sha,files,lambda: require(prove()==sha,'same reviewed transfer workflow'))


if __name__ == '__main__':
    main()
