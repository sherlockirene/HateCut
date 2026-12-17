"""Publish only the reviewed neutral dependencies after protected component signing."""
from base64 import b64decode
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ci_arm_release as github
import dependency_release as deps
import neutral_speech as speech
from release_catalog import get, asset_head

CONTROL = 'v0.1.3-components-arm64'
WORKFLOW = '.github/workflows/public-speech-production-catalog.yml'
ARCHES = ('arm64','x64')
require = speech.require


def context():
    e = os.environ
    sha = e.get('GITHUB_SHA','')
    require(e.get('GITHUB_ACTIONS') == 'true' and e.get('GITHUB_SERVER_URL') == 'https://github.com'
            and e.get('GITHUB_REPOSITORY') == speech.REPO and e.get('GITHUB_REPOSITORY_ID') == str(deps.REPO_ID)
            and e.get('GITHUB_EVENT_NAME') == 'push' and e.get('GITHUB_ACTOR') == 'sherlockirene'
            and e.get('GITHUB_TRIGGERING_ACTOR') == 'sherlockirene' and e.get('GITHUB_REF') == 'refs/tags/'+CONTROL
            and e.get('GITHUB_WORKFLOW_REF') == f'{speech.REPO}/{WORKFLOW}@refs/tags/{CONTROL}'
            and re.fullmatch('[0-9a-f]{40}',sha), 'exact protected migration control tag')
    return sha


def prove():
    sha = context()
    repo = github.gh('')
    require(repo['id'] == deps.REPO_ID and repo['full_name'] == speech.REPO
            and not repo['private'] and not repo['fork'] and repo['default_branch'] == 'main',
            'exact official public repository')
    for ref in ('heads/main','tags/'+CONTROL):
        head = github.gh('/git/ref/'+ref)['object']
        require(head['type']=='commit' and head['sha']==sha, 'unchanged reviewed control ref')
    r = github.gh('/releases/tags/dependencies')
    require(r['id']==speech.RELEASE_ID and r['prerelease'] and not r['draft'],
            'existing dependencies release only')
    latest = github.gh('/releases/latest')
    require(latest['id']==485779642 and latest['tag_name']=='v0.1.23' and not latest['draft']
            and not latest['prerelease'], 'keep the working official 0.1.23 baseline until migration')
    return sha,r


def candidate(lock, key, assets, download=speech.read_exact):
    def published(name,row):
        entry = assets.get(name,{})
        require(entry.get('id')==row['id'] and entry.get('state')=='uploaded'
                and entry.get('size')==row['size'] and entry.get('digest')=='sha256:'+row['sha256'],
                'existing immutable input: '+name)

    for name,row in lock['retainProduction'].items():
        published(name,row)
    old={}
    for name,row in lock['legacyInputs'].items():
        published(name,row)
        old[name] = download(get,name,row)
    docs={}
    for name,expected in lock['manifests'].items():
        original = name.replace('speech-production-0.1.1-', 'speech-production-0.1.0-', 1)
        speech.verify_signature(key,old[original],old[original+'.sig'])
        body=json.loads(old[original])
        removed=[e for e in body['files'] if e['name']=='podcast-speech']
        require(len(removed)==int(body['id']=='speech'), 'explicitly discard the legacy worker only')
        body['files']=[e for e in body['files'] if e['name']!='podcast-speech']
        body['catalogVersion']='0.1.1'
        require(body == expected and body['purpose']=='production', 'same authenticated stable weights / ABI')
        docs[name]=speech.encode(body)
    files={}
    for name,row in lock['runtimeCopies'].items():
        published(row['name'],row)
        files[name]=download(get,row['name'],row)
    for arch in ARCHES:
        src=f'speech-reference-0.1.0-{arch}-runtime-candidate.json'
        proof=json.loads(old[src])
        projected={k:proof[k] for k in ('schema','arch','files','sources','licenseSources')}
        projected['files']=[row for row in proof['files'] if row['name'] in speech.LIBRARIES]
        projected['priorProofSha256']=speech.digest(old[src])
        require(projected==lock['runtime'][arch], 'same original vendor proof without the old worker')
        files[f'{lock["runtimePrefix"]}-{arch}-proof.json']=speech.encode(projected)
    files[f'{lock["runtimePrefix"]}-NOTICE.md']=Path('docs/speech-production-models.md').read_bytes()
    return docs,files


def sign(folder, expected, public):
    context()
    require({p.name for p in folder.iterdir()}==set(expected), 'only the four reviewed documents')
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
        private = Path(tmp)/'component-signing.pem'
        private.write_text(os.environ.pop('COMPONENT_SIGNING_KEY'))
        for name,doc in sorted(expected.items()):
            manifest=folder/name
            body=manifest.read_bytes()
            require(body==speech.encode(doc), 'matching reviewed signer input')
            sig=folder/(name+'.sig')
            subprocess.run(['/usr/bin/openssl','dgst','-sha256','-sign',private,'-out',sig,manifest],check=True)
            speech.verify_signature(public,body,sig.read_bytes())


def main(mode, folder):
    os.umask(0o077)
    lock=speech.loaded()
    key=b64decode(os.environ['COMPONENT_PUBLIC_KEY_B64'],validate=True)
    if mode=='sign':
        sign(folder,lock['manifests'],key)
        return
    require('COMPONENT_SIGNING_KEY' not in os.environ, 'no key in candidate or publish phase')
    sha,r=prove()
    docs,files=candidate(lock,key,{a['name']:a for a in r['assets']})
    if mode=='gate':
        folder.mkdir()
        for name,body in docs.items():
            (folder/name).write_bytes(body)
        print('Verified original production files, reused model hashes and projected two-library ABI.')
        return
    require(mode=='publish' and {p.name for p in folder.iterdir()}
            == set(docs)|{name+'.sig' for name in docs}, 'exact four protected manifest signatures')
    for name,body in docs.items():
        sig=(folder/(name+'.sig')).read_bytes()
        require((folder/name).read_bytes()==body, 'independently assembled signed bytes')
        speech.verify_signature(key,body,sig)
        files[name]=body
        files[name+'.sig']=sig
    hashes={name:row['sha256'] for name,row in lock['retainProduction'].items()}
    hashes.update({name:speech.digest(b) for name,b in files.items()})
    files[f'{lock["catalogPrefix"]}-SHA256SUMS.txt']=''.join(
        f'{hashes[name]}  {name}\n' for name in sorted(hashes)
    ).encode()
    deps.publish(sha,files,lambda: require(prove()[0]==sha,'same authorized append only'))
    shared=set()
    for arch in ARCHES:
        speech.validate_catalog(get,asset_head,arch,key,shared)


if __name__=='__main__':
    mode,folder=sys.argv[1:]
    main(mode,Path(folder))
