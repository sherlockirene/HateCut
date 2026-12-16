"""The only production publication path for the pinned native media resources."""
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
from tempfile import TemporaryDirectory

import ci_arm_release as github
import dependency_release
from pack_ffmpeg_resource import ARCH, FILES, PROFILES, SOURCE, SOURCE_SHA, VERSION

REPO='sherlockirene/HateCut'
REPO_ID=1498136827
WORKFLOW='.github/workflows/public-ffmpeg-resource.yml'
RECIPE=f'ffmpeg-{VERSION}-build-media-mac.sh'
CANDIDATE_CAP=96*1024*1024
MAGIC={'arm64': bytes.fromhex('cffaedfe0c000001'), 'x64': bytes.fromhex('cffaedfe07000001')}
require=github.require


def prove():
    env=os.environ
    sha,run,attempt=(env.get(k,'') for k in ('GITHUB_SHA','GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT'))
    require(env.get('GITHUB_ACTIONS')=='true' and env.get('GITHUB_SERVER_URL')=='https://github.com'
            and env.get('GITHUB_REPOSITORY')==REPO and env.get('GITHUB_REPOSITORY_ID')==str(REPO_ID)
            and env.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and env.get('GITHUB_ACTOR')=='sherlockirene'
            and env.get('GITHUB_TRIGGERING_ACTOR')=='sherlockirene'
            and env.get('GITHUB_REF')=='refs/heads/main'
            and env.get('GITHUB_WORKFLOW_REF')==f'{REPO}/{WORKFLOW}@refs/heads/main'
            and re.fullmatch('[0-9a-f]{40}',sha) and run.isdigit() and attempt.isdigit(),
            'exact public FFmpeg resource dispatch')
    repo,row,ref=(github.gh(''),github.gh('/actions/runs/'+run),github.gh('/git/ref/heads/main')['object'])
    require(repo['id']==REPO_ID and not repo['private'] and not repo['fork']
            and ref['type']=='commit' and row['head_sha']==sha
            and row['head_repository']['id']==REPO_ID and row['event']=='workflow_dispatch'
            and row['head_branch']=='main' and row['path']==WORKFLOW
            and github.gh('/compare/'+sha+'...'+ref['sha'])['status'] in ('identical','ahead'),
            'resource source is still in current public main')
    return sha,run,attempt


def validate_media(data, arch, profile):
    with tarfile.open(fileobj=BytesIO(data),mode='r:gz') as tf:
        rows=tf.getmembers()
        require(len(rows)==len(FILES)+1 and {r.name for r in rows}==FILES|{'manifest.json'}
                and all(r.isfile() and 0<r.size<32*1024*1024 for r in rows),
                'bounded native tools and license notice inventory')
        files={r.name:tf.extractfile(r).read(r.size+1) for r in rows}
        for name in ('ffmpeg','ffprobe'):
            require(files[name].startswith(MAGIC[arch]),'exact thin Mach-O architecture')
        expected=dict(arch=arch,profile=profile,version=VERSION,sourceSha256=SOURCE_SHA,
            files={name:github.sha(files[name]) for name in sorted(FILES)})
        require(json.loads(files['manifest.json'])==expected,'media profile manifest digests')


def collect(sha, run, attempt):
    rows=github.gh(f'/actions/runs/{run}/artifacts?per_page=100')['artifacts']
    files={}
    proof={}
    for arch in ARCH:
        matches=[r for r in rows if r['name']==f'pinned-ffmpeg-{arch}-{attempt}' and not r['expired']]
        require(len(matches)==1,'one exact same-attempt media artifact')
        row=matches[0]
        require(str(row['workflow_run']['id'])==run and row['workflow_run']['head_sha']==sha
                and 0<row['size_in_bytes']<CANDIDATE_CAP,'media artifact bound to original run and source')
        archive=github.gh(f'/actions/artifacts/{row["id"]}/zip',raw=True)
        require(len(archive)==row['size_in_bytes'] and row['digest']=='sha256:'+github.sha(archive),
                'media artifact container checksum')
        profiles={f'ffmpeg-{VERSION}-macos-{arch}-{profile}.tar.gz':profile for profile in PROFILES}
        current=github.zip_members(archive,set(profiles)|{SOURCE,'build-media-mac.sh',f'clang-{arch}.txt'})
        current[RECIPE]=current.pop('build-media-mac.sh')
        current[f'ffmpeg-{VERSION}-clang-{arch}.txt']=current.pop(f'clang-{arch}.txt')
        require(github.sha(current[SOURCE])==SOURCE_SHA
                and current[RECIPE]==Path('scripts/build-media-mac.sh').read_bytes(),'exact corresponding source and recipe')
        for name,profile in profiles.items():
            validate_media(current[name],arch,profile)
        for name,data in current.items():
            require(files.get(name,data)==data,'cross-architecture common source')
            files[name]=data
        proof[arch]=dict(artifactId=row['id'],sha256=github.sha(archive))
    files[f'ffmpeg-{VERSION}-provenance.json']=(json.dumps(dict(sourceCommit=sha,runId=run,attempt=attempt,artifacts=proof),
        sort_keys=True,indent=2)+'\n').encode()
    files[f'ffmpeg-{VERSION}-SHA256SUMS.txt']=''.join(f'{github.sha(data)}  {name}\n' for name,data in sorted(files.items())).encode()
    return files


def main():
    sha,run,attempt=prove()
    files=collect(sha,run,attempt)
    def authorize():
        require(prove()==(sha,run,attempt),'same authoritative media build run')
    dependency_release.publish(sha,files,authorize)


if __name__=='__main__':
    main()
