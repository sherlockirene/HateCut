"""Sign only the reviewed Core ML manifest and append it to the fixed dependency release."""
from base64 import b64decode
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ci_arm_release as github
import dependency_release as deps
from release_catalog import asset_head, get

SOURCE = Path(__file__).resolve().parent / 'native-speech/coreml'
sys.path.insert(0, str(SOURCE.parent))
from coreml_catalog import FILES, PREFIX, VERSION, validate_receipt

CONTROL = 'v0.1.4-components-arm64'
WORKFLOW = '.github/workflows/public-coreml-catalog.yml'
MANIFEST = PREFIX + '.json'
SIGNATURE = MANIFEST + '.sig'
require = github.require


def sha(body):
    return hashlib.sha256(body).hexdigest()


def load_reviewed():
    lock = json.loads((SOURCE/'production-release.lock.json').read_text())
    body = (SOURCE/'production-manifest.json').read_bytes()
    result = json.loads(body)
    pin = json.loads((SOURCE.parent/'production-models.lock.json').read_text())['sensevoice']
    require(sha(body) == lock['manifestSha256']
            and {k: result[k] for k in ('schema','id','version','arch','purpose','license',
                                       'provider','contract','sourceRevision')} == {
                  'schema': 1, 'id': 'sensevoice-coreml', 'version': VERSION, 'arch': 'aarch64',
                  'purpose': 'production', 'license': 'Apache-2.0', 'provider': 'apple-coreml',
                  'contract': 1, 'sourceRevision': pin['revision']}, 'exact reviewed production manifest')
    expected = {f'{PREFIX}-{name}' for name in ('NOTICE.md','Apache-2.0.txt','provenance.json','acceptance.json')}
    require(tuple(e['name'] for e in result['files']) == tuple(name for name, _ in FILES),
            'only the exact model inventory')
    for e in result['files']:
        name = f'{PREFIX}-{e["name"]}.gz'
        expected.add(name)
        require(lock['assets'][name] == {'size': e['packed'], 'sha256': e['packedSha256']}
                and type(e['size']) is int and 0 < e['size'] <= 4_000_000_000
                and re.fullmatch('[a-f0-9]{64}', e['sha256']), 'asset bound to the signed manifest')
    require(set(lock['assets']) == expected and all(type(e['size']) is int and
            0 < e['size'] <= 4_000_000_000 and re.fullmatch('[a-f0-9]{64}',e['sha256'])
            for e in lock['assets'].values()), 'bounded immutable dependency objects')
    validate_receipt(lock['attestation'], {e['name']:e['sha256'] for e in result['files']})
    require(lock['attestation']['originalGate']['accepted'] is False,
            'preserve original benchmark result and recorded maintainer threshold decision')
    return lock, body


def public_key():
    key = b64decode(os.getenv('COMPONENT_PUBLIC_KEY_B64') or
                    os.environ['HATECUT_COMPONENT_PUBLIC_KEY_B64'], validate=True)
    require(128 <= len(key) <= 3072 and key.startswith(b'-----BEGIN PUBLIC KEY-----\n')
            and key.rstrip().endswith(b'-----END PUBLIC KEY-----'), 'public component verification key')
    return key


def validate_signature(key, body, sig):
    require(128 <= len(sig) <= 4096, 'bounded RSA signature')
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name,data in (('manifest.json',body),('manifest.sig',sig),('public.pem',key)):
            (root/name).write_bytes(data)
        subprocess.run(['/usr/bin/openssl','dgst','-sha256','-verify',root/'public.pem',
                        '-signature',root/'manifest.sig',root/'manifest.json'],
                       check=True, stdout=subprocess.DEVNULL)


def require_signed_public(key):
    """Read-only stable app gate. Only the approved optional catalog can enable the worker."""
    lock, pinned = load_reviewed()
    body = get(f'{deps.DOWNLOAD}/{MANIFEST}',65536)
    sig = get(f'{deps.DOWNLOAD}/{SIGNATURE}',4096)
    require(body == pinned, 'exact reviewed public Core ML manifest bytes')
    validate_signature(key, body, sig)
    for name,row in lock['assets'].items():
        asset_head(f'{deps.DOWNLOAD}/{name}',row['size'])
    print('Exact signed Apple Silicon opt-in catalog and dependency objects are public.')


def context():
    e = os.environ
    sha = e.get('GITHUB_SHA','')
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == deps.REPO and e.get('GITHUB_REPOSITORY_ID') == str(deps.REPO_ID)
            and e.get('GITHUB_EVENT_NAME') == 'push' and e.get('GITHUB_ACTOR') == 'sherlockirene'
            and e.get('GITHUB_TRIGGERING_ACTOR') == 'sherlockirene' and e.get('GITHUB_REF') == 'refs/tags/'+CONTROL
            and e.get('GITHUB_WORKFLOW_REF') == f'{deps.REPO}/{WORKFLOW}@refs/tags/{CONTROL}'
            and re.fullmatch('[0-9a-f]{40}',sha), 'exact protected Core ML catalog tag')
    return sha


def prove(lock):
    sha = context()
    repo = github.gh('')
    require(repo['id'] == deps.REPO_ID and repo['full_name'] == deps.REPO and
            not repo['private'] and not repo['fork'] and repo['default_branch'] == 'main',
            'exact official public repository')
    for ref in ('heads/main','tags/'+CONTROL):
        tip = github.gh('/git/ref/'+ref)['object']
        require(tip['type']=='commit' and tip['sha']==sha, 'unchanged reviewed tag and main')
    release = github.gh('/releases/tags/dependencies')
    require(release['id']==lock['releaseId'] and release['tag_name']=='dependencies' and
            release['prerelease'] and not release['draft'] and release['name']==deps.TITLE,
            'existing non-latest dependencies only')
    latest = github.gh('/releases/latest')
    require(latest['id']==lock['baselineReleaseId'] and latest['tag_name']=='v0.1.24'
            and not latest['draft'] and not latest['prerelease'], 'original stable baseline unchanged')
    assets = {a['name']: a for a in release['assets']}
    for name,row in lock['assets'].items():
        item = assets.get(name,{})
        require(item.get('state')=='uploaded' and item.get('size')==row['size']
                and item.get('digest')=='sha256:'+row['sha256'], 'existing immutable payload: '+name)
    return sha


def main(mode, folder):
    os.umask(0o077)
    lock, body = load_reviewed()
    key = public_key()
    if mode == 'sign':
        context()
        folder.mkdir()
        manifest = folder/MANIFEST
        manifest.write_bytes(body)
        with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
            private = Path(tmp)/'component-signing.pem'
            private.write_text(os.environ.pop('COMPONENT_SIGNING_KEY'))
            subprocess.run(['/usr/bin/openssl','dgst','-sha256','-sign',private,'-out',
                            folder/SIGNATURE,manifest], check=True)
        validate_signature(key,body,(folder/SIGNATURE).read_bytes())
        return
    require('COMPONENT_SIGNING_KEY' not in os.environ, 'no signing key outside protected job')
    sha = prove(lock)
    if mode == 'gate':
        for name,row in lock['assets'].items():
            asset_head(f'{deps.DOWNLOAD}/{name}',row['size'])
        return
    require(mode=='publish' and {p.name for p in folder.iterdir()}=={MANIFEST,SIGNATURE},
            'only the two exact reviewed artifacts')
    sig = (folder/SIGNATURE).read_bytes()
    require((folder/MANIFEST).read_bytes()==body, 'manifest cannot change across isolated jobs')
    validate_signature(key,body,sig)
    deps.publish(sha,{MANIFEST:body,SIGNATURE:sig},lambda: require(prove(lock)==sha,'same authorized append'))
    require_signed_public(key)


if __name__ == '__main__':
    main(sys.argv[1], Path(sys.argv[2]))
