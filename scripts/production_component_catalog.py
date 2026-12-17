"""Bind protected production manifests and append only verified public model resources."""
from base64 import b64decode
import gzip
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ci_arm_release as github
import dependency_release as dependencies
import release_catalog as catalog

REPO = dependencies.REPO
TAG = 'v0.1.2-components-arm64'  # Protected component-signing control ref only; never an app release.
WORKFLOW = '.github/workflows/public-speech-production-catalog.yml'
BUILD = '.github/workflows/public-speech-production-model-check.yml'
DIR = Path('scripts/native-speech')
LOCK = DIR/'production-models.lock.json'
PIN = DIR/'production-model-stage.json'
PREFIX = "speech-production-0.1.0"  # Retired catalog; preserve historic fixtures.
RELEASE_ID = 484474769
APACHE_SHA = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
OUTPUTS = {
    'sensevoice': {'model.int8.onnx':'speech-model.int8.onnx.gz', 'tokens.txt':'speech-tokens.txt.gz'},
    'align': {'align.onnx':'speech-align.onnx.gz'},
    'punctuate': {'punc.onnx':'punctuate-punc.onnx.gz'},
}
MANIFESTS = {f'{PREFIX}-{arch}-{group}.json' for arch in catalog.ARCHES for group in catalog.GROUPS}
require = github.require


def context():
    e = os.environ
    owner = REPO.split('/')[0]
    sha = e.get('GITHUB_SHA','')
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == REPO and e.get('GITHUB_REPOSITORY_ID') == str(dependencies.REPO_ID)
            and e.get('GITHUB_EVENT_NAME') == 'push' and e.get('GITHUB_ACTOR') == owner
            and e.get('GITHUB_TRIGGERING_ACTOR') == owner and e.get('GITHUB_REF') == 'refs/tags/'+TAG
            and e.get('GITHUB_WORKFLOW_REF') == f'{REPO}/{WORKFLOW}@refs/tags/{TAG}'
            and re.fullmatch('[0-9a-f]{40}',sha), 'exact reviewed production component control tag')
    return sha


def provenance():
    sha = context()
    repo = github.gh('')
    for ref in ('heads/main', 'tags/'+TAG):
        row = github.gh('/git/ref/'+ref)['object']
        require(row['type'] == 'commit' and row['sha'] == sha, 'component signing tied to unchanged reviewed main')
    require(repo['full_name'] == REPO and repo['id'] == dependencies.REPO_ID
            and not repo['fork'] and not repo['private'], 'exact official public repository')
    dest = github.gh('/releases/tags/dependencies')
    require(dest['id'] == RELEASE_ID and dest['name'] == dependencies.TITLE
            and dest['prerelease'] and not dest['draft'], 'only the existing verified dependency release')
    return sha


def source_stage():
    pin = json.loads(PIN.read_text())
    run_id = pin['runId']
    attempt = pin['attempt']
    sha = pin['commit']
    require(type(run_id) is int and run_id > 0 and type(attempt) is int and attempt > 0
            and re.fullmatch('[0-9a-f]{40}',sha)
            and set(pin['artifacts']) == set(OUTPUTS), 'reviewed exact production stage')
    run = github.gh(f'/actions/runs/{run_id}')
    require(run['head_repository']['id'] == dependencies.REPO_ID
            and run['head_sha'] == sha and run['head_branch'] == 'main' and run['path'] == BUILD
            and run['event'] == 'workflow_dispatch' and run['status'] == 'completed'
            and run['conclusion'] == 'success', 'original independently verified official run')
    files = (LOCK, DIR/'production-model-check.py', DIR/'verify-align-export.py', DIR/'export.py', Path(BUILD))
    for file in files:
        row = github.gh(f'/contents/{file}?ref={sha}')
        require(row['type'] == 'file' and b64decode(row['content']) == file.read_bytes(),
                'identical conversion, checks and official inputs: '+str(file))
    jobs = github.gh(f'/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100')['jobs']
    for role in OUTPUTS:
        matches = [j for j in jobs if j['name'] == f'model ({role})']
        require(len(matches) == 1 and matches[0]['conclusion'] == 'success'
                and matches[0]['head_sha'] == sha
                and any(s['name'].startswith('actions/upload-artifact') or s['name'].startswith('Run actions/upload-artifact')
                        for s in matches[0]['steps']), 'actual conversion, native inference and shard upload in this attempt')
    return pin


def unpack_sha(packed, size):
    require(type(size) is int and 0 < size < 2**30, 'bounded uncompressed model')
    digest = hashlib.sha256()
    count = 0
    with gzip.GzipFile(fileobj=BytesIO(packed)) as stream:
        while read := stream.read(1024*1024):
            count += len(read)
            require(count <= size, 'model exceeds its signed size')
            digest.update(read)
    require(count == size, 'exact expanded size')
    return digest.hexdigest()


def stage_parts(pin, role, lock):
    ident = pin['artifacts'][role]
    asset = github.gh(f'/actions/artifacts/{ident["id"]}')
    require(asset['name'] == f'production-component-{role}-{pin["attempt"]}' and not asset['expired']
            and asset['workflow_run']['id'] == pin['runId'] and asset['workflow_run']['head_sha'] == pin['commit']
            and asset['size_in_bytes'] == ident['size'] and asset['digest'] == ident['digest']
            and 0 < ident['size'] <= github.LIMIT, 'same-run immutable asset identity')
    archive = github.gh(f'/actions/artifacts/{ident["id"]}/zip', raw=True)
    require(len(archive) == ident['size'] and 'sha256:'+github.sha(archive) == ident['digest'],
            'same verified artifact ZIP')
    contents = github.zip_members(archive, set(OUTPUTS[role].values()) | {'receipt.json'})
    receipt = json.loads(contents.pop('receipt.json'))
    require(receipt['role'] == role and receipt['license'] == 'Apache-2.0'
            and receipt['provenance'] == lock[role]
            and {r['name']:r['archive'] for r in receipt['outputs']} == OUTPUTS[role],
            'receipt binds the exact reviewed Apache inputs and output fields')
    require(len(receipt['outputs']) == len(OUTPUTS[role]), 'no repeated model payloads')
    for row in receipt['outputs']:
        data = contents[row['archive']]
        require(len(data) == row['packed'] and github.sha(data) == row['packedSha256']
                and unpack_sha(data,row['size']) == row['sha256'], 'compressed and model payload checksums')
    return receipt, {f'{PREFIX}-{name}':body for name,body in contents.items()}


def assemble():
    pin = source_stage()
    lock = json.loads(LOCK.read_text())
    receipts = {}
    files = {}
    rows = {}
    for role in OUTPUTS:
        receipt, zipped = stage_parts(pin,role,lock)
        receipts[role] = receipt
        files.update(zipped)
        rows.update({r['name']:{k:r[k] for k in ('name','size','packed','sha256')} for r in receipt['outputs']})
    docs = {}
    reference = json.loads((DIR/'reference-catalog/x64-speech.json').read_text())
    vad = next(row for row in reference['files'] if row['name'] == 'vad.onnx')
    require(vad['sha256'] == catalog.UPSTREAM['vad.onnx'] and vad['size'] == 1245151,
            'already reviewed MIT upstream Silero VAD')
    rows['vad.onnx'] = vad
    for arch,cpu in catalog.ARCHES.items():
        path = f'{dependencies.DOWNLOAD}/{catalog.DEPENDENCY_PREFIX}-{arch}-runtime-candidate.json'
        data = catalog.get(path,65536)
        require(github.sha(data) == catalog.REFERENCE_RUNTIME[arch], 'exact reviewed existing runtime ABI')
        runtime = {r['name']:{k:r[k] for k in ('name','size','packed','sha256')}
                   for r in json.loads(data)['files'][:3]}
        table = dict(rows, **runtime)
        for group,names in catalog.GROUPS.items():
            doc = dict(id=group,version='0.1.0',arch=cpu,purpose='production',files=[table[n] for n in names])
            docs[f'{PREFIX}-{arch}-{group}.json'] = json.dumps(doc,separators=(',',':')).encode()
    require(set(docs) == MANIFESTS, 'exact four production manifests')
    files[f'{PREFIX}-SOURCE.json'] = (json.dumps(dict(sourceRun=pin['runId'],sourceCommit=pin['commit'],
        notes='Independent conversion from Alibaba Group’s specified ModelScope Apache-2.0 releases.',
        models=receipts), indent=2, ensure_ascii=False)+'\n').encode()
    license_body = catalog.get('https://www.apache.org/licenses/LICENSE-2.0.txt', 16384)
    require(github.sha(license_body) == APACHE_SHA, 'full pinned Apache 2.0 license')
    files[f'{PREFIX}-APACHE-2.0.txt'] = license_body
    files[f'{PREFIX}-NOTICE.md'] = Path('docs/speech-production-models.md').read_bytes()
    return docs,files


def check_sig(key, signature, path):
    subprocess.run(['/usr/bin/openssl','dgst','-sha256','-verify',key,
                    '-signature',signature,path], check=True, stdout=subprocess.DEVNULL)


def sign(folder):
    context()
    require({p.name for p in folder.iterdir()} == MANIFESTS,
            'protected signing input contains exactly four catalog documents')
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as temp:
        temp = Path(temp)
        private = temp/'component-signing.pem'
        private.write_text(os.environ.pop('COMPONENT_SIGNING_KEY'))
        public = temp/'public.pem'
        public.write_bytes(b64decode(os.environ['COMPONENT_PUBLIC_KEY_B64'],validate=True))
        for name in sorted(MANIFESTS):
            path = folder/name
            doc = json.loads(path.read_bytes())
            require(doc['purpose'] == 'production' and doc['arch'] in catalog.ARCHES.values()
                    and doc['id'] in catalog.GROUPS and path.stat().st_size <= 65536, 'reviewed production purpose')
            signature = folder/(name+'.sig')
            subprocess.run(['/usr/bin/openssl','dgst','-sha256','-sign',private,'-out',signature,path],check=True)
            check_sig(public,signature,path)
    print('Signed exactly four production catalog documents. No key copied to an artifact.')


def main(mode, folder):
    os.umask(0o077)
    if mode == 'sign':
        return sign(folder)
    require('COMPONENT_SIGNING_KEY' not in os.environ, 'no signing secret in the prepare/publish job')
    sha = provenance()
    docs, files = assemble()
    if mode == 'gate':
        folder.mkdir()
        for name,data in docs.items():
            (folder/name).write_bytes(data)
        return
    require(mode == 'publish' and {p.name for p in folder.iterdir()}
            == MANIFESTS | {name+'.sig' for name in MANIFESTS}, 'exact verified protected signing artifact')
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as temp:
        public = Path(temp)/'distribution.pem'
        public.write_bytes(b64decode(os.environ['COMPONENT_PUBLIC_KEY_B64'],validate=True))
        for name,data in docs.items():
            path = folder/name
            sig = folder/(name+'.sig')
            require(path.read_bytes() == data, 'signed document matches independently rebuilt catalog')
            check_sig(public,sig,path)
            files[name] = data
            files[sig.name] = sig.read_bytes()
    files[f'{PREFIX}-SHA256SUMS.txt'] = ''.join(f'{github.sha(data)}  {name}\n'
                                               for name,data in sorted(files.items())).encode()
    dependencies.publish(sha,files,lambda: require(provenance()==sha,'exact source before and after append'))
    os.environ.update(HATECUT_RELEASE_CHANNEL='public', HATECUT_COMPONENT_DEPENDENCY_PREFIX=PREFIX)
    key = b64decode(os.environ['COMPONENT_PUBLIC_KEY_B64'],validate=True)
    shared = set()
    for arch in catalog.ARCHES:
        catalog.production_dependencies(arch, REPO, key, shared)


if __name__ == '__main__':
    mode, folder = sys.argv[1:]
    main(mode, Path(folder))
