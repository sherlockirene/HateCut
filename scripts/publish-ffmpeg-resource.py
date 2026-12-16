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
from pack_ffmpeg_resource import ARCH, FILES, PROFILES, SOURCE, SOURCE_SHA, VERSION

TAG=f'v{VERSION}-ffmpeg.1'
REPO='sherlockirene/HateCut'
REPO_ID=1498136827
WORKFLOW='.github/workflows/public-ffmpeg-resource.yml'
RECIPE='build-media-mac.sh'
CANDIDATE_CAP=96*1024*1024
MAGIC={'arm64': bytes.fromhex('cffaedfe0c000001'), 'x64': bytes.fromhex('cffaedfe07000001')}
require=github.require


def prove():
    env=os.environ
    sha,run,attempt=(env.get(k,'') for k in ('GITHUB_SHA','GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT'))
    require(env.get('GITHUB_ACTIONS')=='true' and env.get('GITHUB_SERVER_URL')=='https://github.com'
            and env.get('GITHUB_REPOSITORY')==REPO and env.get('GITHUB_REPOSITORY_ID')==str(REPO_ID)
            and env.get('GITHUB_EVENT_NAME')=='push' and env.get('GITHUB_ACTOR')=='sherlockirene'
            and env.get('GITHUB_TRIGGERING_ACTOR')=='sherlockirene'
            and env.get('GITHUB_REF')=='refs/tags/'+TAG
            and env.get('GITHUB_WORKFLOW_REF')==f'{REPO}/{WORKFLOW}@refs/tags/{TAG}'
            and re.fullmatch('[0-9a-f]{40}',sha) and run.isdigit() and attempt.isdigit(),
            'exact published FFmpeg resource repository and owner tag')
    repo,row,ref=(github.gh(''),github.gh('/actions/runs/'+run),github.gh('/git/ref/tags/'+TAG)['object'])
    require(repo['id']==REPO_ID and not repo['private'] and not repo['fork']
            and ref['type']=='commit' and ref['sha']==sha and row['head_sha']==sha
            and row['head_repository']['id']==REPO_ID and row['event']=='push' and row['path']==WORKFLOW,
            'resource source tag has not moved')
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
        current=github.zip_members(archive,set(profiles)|{SOURCE,RECIPE,f'clang-{arch}.txt'})
        require(github.sha(current[SOURCE])==SOURCE_SHA
                and current[RECIPE]==Path('scripts',RECIPE).read_bytes(),'exact corresponding source and recipe')
        for name,profile in profiles.items():
            validate_media(current[name],arch,profile)
        for name,data in current.items():
            require(files.get(name,data)==data,'cross-architecture common source')
            files[name]=data
        proof[arch]=dict(artifactId=row['id'],sha256=github.sha(archive))
    files['provenance.json']=(json.dumps(dict(sourceCommit=sha,runId=run,attempt=attempt,artifacts=proof),
        sort_keys=True,indent=2)+'\n').encode()
    files['SHA256SUMS.txt']=''.join(f'{github.sha(data)}  {name}\n' for name,data in sorted(files.items())).encode()
    return files


def main():
    sha,run,attempt=prove()
    files=collect(sha,run,attempt)
    require(not any(r['tag_name']==TAG for page in github.gh('/releases?per_page=100',pages=True)
            for r in page),'existing media release never overwritten')
    require(prove()==(sha,run,attempt),'verified tag before writing draft')
    release=github.gh('/releases','POST',dict(tag_name=TAG,draft=True,prerelease=True,make_latest='false',
        name=f'HateCut FFmpeg {VERSION} · macOS 组件',
        body=('本页是固定构建用媒体组件，不是 HateCut 安装包。'
              '两个架构分别提供应用基础版与 CI 原生测试版。'
              '归档附 LGPL 条款；对应上游源码、构建配方、SHA-256 和构建记录见附件。')))
    endpoint=f'/releases/{release["id"]}'
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as root:
        for name,data in sorted(files.items()):
            path=Path(root)/name
            path.write_bytes(data)
            subprocess.run(['gh','release','upload',TAG,'--repo',REPO,str(path)],check=True)
        draft=github.gh(endpoint)
        require(draft['draft'] and draft['prerelease'] and draft['tag_name']==TAG,'same unpublished resource draft')
        github.verify_assets(draft['assets'],files)
        require(prove()==(sha,run,attempt),'verified tag before publication')
        result=github.gh(endpoint,'PATCH',dict(draft=False,prerelease=True,make_latest='false'))
        require(not result['draft'] and result['prerelease'] and result['tag_name']==TAG,'non-latest media resources only')
        github.verify_assets(result['assets'],files)
        print(result['html_url'])


if __name__=='__main__':
    main()
