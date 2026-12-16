"""Retry only publication of immutable, already signed A after runner admission failed."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import ci_arm_release as package
import ci_public_macos as release
import release_channel as channel

REPO = 'sherlockirene/HateCut'
REPO_ID = 1498136827
RUN = 49773374895
TAG = 'v0.1.21-reference'
VERSION = '0.1.21'
APP_SHA = 'ad0074cc280cae0be16350172aa08f070cc20a5e'
WORKFLOW = '.github/workflows/publish-reference-0121.yml'
# Exact GitHub archive sizes and SHA-256 from the original A run; never take input IDs.
PINS = {
    'release-dmg-arm64-1': (16988850122, 34535539, '88d967c5209e9fd794b476de142c25f3a6b51193a14e92c7eb6c108a12ea5630'),
    'release-dmg-x64-1': (16988857146, 36439127, '81944127e9596cbdce5a786aee2bf439a3d06bea8ef728c0a49c2ed7b87d67fa'),
    'unsigned-arm64-1': (16988792597, 21778515, '39eb97bed10a939f8b730b78971ac44cbddb1e4f82969712481cd807d7f2ce71'),
    'unsigned-x64-1': (16988612893, 23314688, '7db8f439d54b23fee66d8ecc840ad39eebcafdf4a39b0ba7fc94fc238e399749'),
    'signature-arm64-2': (16991131402, 482, '19aa101578b1d90e4c94b2bba946acee0fe153e071d34f38bf66e65633b37df3'),
    'signature-x64-2': (16990876660, 472, 'b57cf8c29703e25fce478c64e8766e4dbee9b5abd23cd542653b006b141f7278'),
}
ARCHIVES = {
    'arm64': 'c894a235383d5d7ab29861b8abc4b2c6aa166393b8650ff9be6ba2556921e65e',
    'x64': '36054f41fb4d1f53d211b23c1cec62fbfe086f4594c3635ee918b928e52c4fd8',
}
require = package.require


def check_job(rows, name, ident, attempt, markers=(), conclusion='success'):
    matches = [r for r in rows if r['name'] == name]
    require(len(matches) == 1, f'exact original job: {name}')
    job = matches[0]
    require((job['id'], job['run_id'], job['run_attempt'], job['head_sha'], job['status'], job['conclusion'])
            == (ident, RUN, attempt, APP_SHA, 'completed', conclusion), f'original job and attempt: {name}')
    require(all(any(s['name'].startswith(marker) and s['conclusion']=='success' for s in job['steps'])
                for marker in markers), f'original job passed required steps: {name}')
    return job


def original():
    tag = package.gh('/git/ref/tags/'+TAG)['object']
    run = package.gh(f'/actions/runs/{RUN}')
    require(tag['type'] == 'commit' and tag['sha'] == APP_SHA and run['head_sha'] == APP_SHA
            and run['id'] == RUN and run['head_branch'] == TAG and run['path'] == release.WORKFLOW
            and run['event'] == 'push' and run['head_repository']['id'] == REPO_ID
            and run['run_attempt'] == 2 and run['status'] == 'completed' and run['conclusion'] == 'failure',
            'exact immutable A tag and terminal original run')
    first = package.gh(f'/actions/runs/{RUN}/attempts/1/jobs?per_page=100')['jobs']
    second = package.gh(f'/actions/runs/{RUN}/attempts/2/jobs?per_page=100')['jobs']
    for arch, job in [('arm64', 153337772844), ('x64', 153337772872)]:
        check_job(first, f'Build credential-free {arch} DMG', job, 1,
                  ('Test, build normal Finder app', 'Verify unsigned artifact inventory'))
    check_job(first, 'gate', 153337555217, 1, ('Require reviewed main/tag',))
    check_job(first, 'verify', 153360203936, 1, ('Validate source and readonly DMG',))
    check_job(second, 'sign', 153362422211, 2, tuple(f'{prefix} {arch}'
              for arch in release.ARCHES for prefix in ('Verify exact', 'Sign only verified')))
    failed = check_job(second, 'publish', 153365754764, 2, conclusion='cancelled')
    annotations = package.gh('/check-runs/153365754764/annotations')
    require(not failed['runner_id'] and not failed['steps'] and any(
        x['annotation_level']=='failure' and x['message'].startswith(
            'The job was not acquired by Runner of type hosted') for x in annotations),
            'publisher failed only before hosted runner admission')


def source(v):
    env = os.environ
    require(v == VERSION and channel.repository() == REPO and channel.reference()
            and env.get('GITHUB_REPOSITORY_ID') == str(REPO_ID) and env.get('GITHUB_ACTIONS') == 'true'
            and env.get('GITHUB_SERVER_URL') == 'https://github.com' and env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch'
            and env.get('GITHUB_REF') == 'refs/heads/main'
            and env.get('GITHUB_WORKFLOW_REF') == f'{REPO}/{WORKFLOW}@refs/heads/main'
            and env.get('GITHUB_ACTOR') == env.get('GITHUB_TRIGGERING_ACTOR') == 'sherlockirene'
            and not {'TAURI_SIGNING_PRIVATE_KEY','HATECUT_PUBLIC_UPDATER_PRIVATE_KEY'} & set(env)
            and env.get('HATECUT_REFERENCE_PREVIEW_ENABLED') == '1'
            and env.get('HATECUT_COMPONENT_DEPENDENCY_PREFIX') == 'speech-reference-0.1.0',
            'owner dispatch, exact release, no signing secrets')
    launch = package.gh('/actions/runs/'+env['GITHUB_RUN_ID'])
    main = package.gh('/git/ref/heads/main')['object']
    repo = package.gh('')
    require(repo['id'] == REPO_ID and repo['full_name'] == REPO and not repo['private'] and not repo['fork']
            and repo['default_branch'] == 'main' and launch['path'] == WORKFLOW
            and launch['event'] == 'workflow_dispatch' and launch['head_repository']['id'] == REPO_ID
            and launch['head_sha'] == env['GITHUB_SHA'] == main['sha'], 'exact authorized continuation of main')
    require(subprocess.check_output(['git','rev-parse','HEAD^'], text=True).strip() == APP_SHA,
            'publisher-only follow-up is directly based on reviewed source')
    allowed = {WORKFLOW, 'scripts/publish_reference_0121.py', 'scripts/test_publish_reference_0121.py',
               'scripts/ci_public_macos.py', 'scripts/release-notes.json'}
    files = set(subprocess.check_output(['git','diff','--name-only',APP_SHA,'HEAD'], text=True).splitlines())
    require(files == allowed, 'only scoped publication workflow and its verifier changed')
    channel.validate('workflow_dispatch')
    original()
    return APP_SHA


def select_asset(rows, name):
    valid = [r for r in rows if r['name'] == name]
    require(len(valid) == 1, f'unique original artifact: {name}')
    row = valid[0]
    ident, size, sha = PINS[name]
    run = row['workflow_run']
    require(not row['expired'] and (row['id'], row['size_in_bytes'], row['digest']) == (ident, size, 'sha256:'+sha)
            and run['id'] == RUN and run['head_sha'] == APP_SHA, f'original ID, size, SHA and source: {name}')
    return row


def pinned_asset(kind, arch, names):
    name = f'{kind}-{arch}-' + ('2' if kind == 'signature' else '1')
    rows = package.gh(f'/actions/runs/{RUN}/artifacts?per_page=100')['artifacts']
    row = select_asset(rows, name)
    body = package.gh(f'/actions/artifacts/{row["id"]}/zip', raw=True)
    require(len(body) == row['size_in_bytes'] and 'sha256:'+package.sha(body) == row['digest'],
            f'exact pinned artifact bytes: {name}')
    return package.zip_members(body, set(names))


def restore(v, arch, commit, folder):
    require(v == VERSION and commit == APP_SHA, 'preserve original application source')
    product, ident = release.identity()
    name = package.source_name(v, arch, product)
    files = pinned_asset('release-dmg', arch, (name,'manifest.json','checksums.txt',package.BUILD,package.MEDIA))
    app, media, recipe = (files[key] for key in (name,package.MEDIA,package.BUILD))
    package.verify_manifest(json.loads(files['manifest.json']), v, commit, app, arch,
                            identifier=ident, product=product)
    require(files['checksums.txt'].decode().strip() == package.sha(app)+'  '+name
            and package.sha(media) == package.MEDIA_SHA and recipe == Path('scripts',package.BUILD).read_bytes(),
            'DMG and corresponding source proven by original manifest')
    dmg, archive = folder/f'{arch}.dmg', folder/f'{arch}.app.tar.gz'
    dmg.write_bytes(app)
    package.archive_app(dmg, v, archive, arch, identifier=ident)
    require(package.sha(archive.read_bytes()) == ARCHIVES[arch],
            f'{arch} update archive has exact originally verified bytes')
    print(f'Pinned {arch} update archive recovered from read-only DMG: {ARCHIVES[arch]}', flush=True)
    return archive, app, media, recipe


def main():
    os.umask(0o077)
    commit = source(VERSION)
    release.fresh(VERSION, release.releases())
    release.check_catalogs()
    with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as folder:
        root = Path(folder)
        files = release.assemble(VERSION, commit, root, signed_artifact=pinned_asset, restore_build=restore)
        release.upload_complete_draft(VERSION, commit, root, files, source_check=source)


if __name__=='__main__':
    main()
