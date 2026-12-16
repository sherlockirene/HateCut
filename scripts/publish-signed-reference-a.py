"""Give the exact previously approved A signatures a no-secret publish-only retry."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import ci_arm_release as package
import ci_public_macos as release
import release_channel as channel

WORKFLOW='.github/workflows/publish-signed-reference-a.yml'
SIGNED_RUN='49745805862'
SIGNED_COMMIT='ffe79557e4d9b0ce6d1d10fb3dc6a9004d62cc98'
SIGNED_TAG='v0.1.20-finish-reference'
PINNED={
    'unsigned-arm64-1':(16974082348,'sha256:d0db4fe60e4153d1f1d12394323a804b12f2763f1e8656ec63d588da6e08b853'),
    'unsigned-x64-1':(16972884823,'sha256:846cf8de239bae7bebc9227e02f204877913a9efafdc7e619f0d815d5d7d52bd'),
    'signature-arm64-1':(16975071746,'sha256:9800c2d8a2c69fa9a94990e52631c45fc177e84e5c883d0dbf7473188446d0de'),
    'signature-x64-1':(16975260882,'sha256:46c7d4a39cea50cef5eb84c4173f72e184a6a2837d356edab46bdf12fbc7ac93'),
}
require=package.require


def source(v):
    env=os.environ
    repo=channel.repository()
    require(v=='0.1.20' and channel.recovery() and channel.RECOVERY_TRACK==SIGNED_TAG
            and env.get('GITHUB_ACTIONS')=='true' and env.get('GITHUB_SERVER_URL')=='https://github.com'
            and env.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and env.get('GITHUB_REF')=='refs/heads/main'
            and env.get('GITHUB_WORKFLOW_REF')==f'{repo}/{WORKFLOW}@refs/heads/main'
            and env.get('GITHUB_ACTOR')=='sherlockirene' and env.get('GITHUB_TRIGGERING_ACTOR')=='sherlockirene'
            and 'TAURI_SIGNING_PRIVATE_KEY' not in env and 'HATECUT_PUBLIC_UPDATER_PRIVATE_KEY' not in env,
            'exact owner dispatch, no signing secret')
    here=package.gh('/actions/runs/'+env['GITHUB_RUN_ID'])
    original=package.gh('/actions/runs/'+SIGNED_RUN)
    ref=package.gh('/git/ref/tags/'+SIGNED_TAG)['object']
    main=package.gh('/git/ref/heads/main')['object']
    require(here['path']==WORKFLOW and here['event']=='workflow_dispatch'
            and here['head_sha']==main['sha']==env['GITHUB_SHA']
            and str(here['head_repository']['id'])==channel.RECOVERY_REPO_ID
            and ref['type']=='commit' and ref['sha']==SIGNED_COMMIT
            and original['status']=='completed' and original['conclusion']=='failure'
            and original['head_sha']==SIGNED_COMMIT and original['head_branch']==SIGNED_TAG
            and original['run_attempt']==1 and original['path']==release.WORKFLOW and original['event']=='push'
            and str(original['head_repository']['id'])==channel.RECOVERY_REPO_ID,
            'exact owner-approved signing run and unchanged reviewed source')
    jobs=package.gh('/actions/runs/'+SIGNED_RUN+'/attempts/1/jobs?per_page=100')['jobs']
    states={job['name']:job['conclusion'] for job in jobs}
    require(states.get('gate')=='success' and states.get('verify')=='success'
            and states.get('sign')=='success' and states.get('publish')=='failure',
            'old protected approval and signatures complete; publication only is retried')
    return release.recovery_source(int(channel.RECOVERY_REPO_ID))


def signed_asset(kind,arch,names):
    name=f'{kind}-{arch}-1'
    rows=package.gh('/actions/runs/'+SIGNED_RUN+'/artifacts?per_page=100')['artifacts']
    matches=[row for row in rows if row['name']==name and not row['expired']]
    require(len(matches)==1,'exact previously approved signing artifact')
    row=matches[0]
    require((row['id'],row['digest'])==PINNED[name] and str(row['workflow_run']['id'])==SIGNED_RUN
            and row['workflow_run']['head_sha']==SIGNED_COMMIT and 0<row['size_in_bytes']<=release.LIMIT,
            'signed-run asset ID, immutable origin and digest')
    archive=package.gh(f'/actions/artifacts/{row["id"]}/zip',raw=True)
    require(len(archive)==row['size_in_bytes'] and 'sha256:'+package.sha(archive)==row['digest'],
            'pinned signature archive bytes')
    return package.zip_members(archive,set(names))


def main():
    os.umask(0o077)
    v='0.1.20'
    commit=source(v)
    release.fresh(v,release.releases())
    release.check_catalogs()
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as folder:
        root=Path(folder)
        files=release.assemble(v,commit,root,signed_artifact=signed_asset)
        release.upload_complete_draft(v,commit,root,files,source_check=source)


if __name__=='__main__':
    main()
