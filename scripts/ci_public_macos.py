"""Same-run, desktop public release with isolated signing and a complete draft."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ci_arm_release as package
from ci_sign import archive_name
import release_catalog
import release_channel as channel

ARCHES = ('arm64', 'x64')
WORKFLOW = '.github/workflows/macos-public.yml'
LIMIT = 2**28
require = package.require


def app_tag(v):
    return 'v' + v + ('-reference' if channel.reference() else '')


def fresh(v, rows):
    if not channel.reference():
        return package.fresh(app_tag(v), rows)
    target = tuple(map(int, v.split('.')))
    for row in rows:
        tag = row['tag_name']
        if tag.endswith('-reference') and package.TAG.fullmatch(tag[:-10]):
            require(target > tuple(map(int, tag[1:-10].split('.'))),
                    'duplicate, draft or downgraded reference release')


def identity():
    return ('HateCut Reference', 'com.hatecut.reference') if channel.reference() else (
        package.PRODUCT, 'com.hatecut.desktop')


def release_dmg(v, arch):
    product = 'HateCut-Reference' if channel.reference() else 'podcast-desktop'
    return f'{product}-{v}-{arch}.dmg'


def context():
    env = os.environ
    repo = channel.repository()
    metadata = channel.validate('push')
    approved = env.get('HATECUT_REFERENCE_PREVIEW_ENABLED') == '1' if channel.reference() else (
        metadata['channel'] == 'public' and env.get('HATECUT_PUBLIC_RELEASE_ENABLED') == 'true')
    require(approved and env.get('HATECUT_PUBLIC_CATALOG') == '1',
            'public release track must be explicitly enabled')
    tag = env.get('GITHUB_REF_NAME', '')
    base = channel.RECOVERY_RELEASE[:-10] if channel.recovery() else (
        tag[:-10] if channel.reference() else tag)
    expected_tag = channel.RECOVERY_TRACK if channel.recovery() else app_tag(base[1:])
    require(package.TAG.fullmatch(base) and tag == expected_tag and env.get('GITHUB_REF') == 'refs/tags/'+tag
            and env.get('GITHUB_WORKFLOW_REF') == f'{repo}/{WORKFLOW}@refs/tags/{tag}'
            and re.fullmatch(r'[a-f0-9]{40}', env.get('GITHUB_SHA', ''))
            and re.fullmatch(r'[1-9][0-9]*', env.get('GITHUB_RUN_ID', ''))
            and re.fullmatch(r'[1-9][0-9]*', env.get('GITHUB_RUN_ATTEMPT', ''))
            and env.get('GITHUB_ACTOR') == repo.split('/')[0], 'owner tag source')
    release_catalog.config()
    v = base[1:]
    require(json.loads(Path('package.json').read_text())['version'] == v, 'tag version matches reviewed tree')
    return v


def exact_commit(v):
    env = os.environ
    repo = package.gh('')
    require(repo['full_name'] == channel.repository() and not repo['private'] and not repo['fork']
            and str(repo['id']) == env['GITHUB_REPOSITORY_ID'] and repo['default_branch'] == 'main',
            'exact public release repository')
    commit = env['GITHUB_SHA']
    control_tag = channel.RECOVERY_TRACK if channel.recovery() else app_tag(v)
    for ref in ('heads/main', 'tags/'+control_tag):
        obj = package.gh('/git/ref/'+ref)['object']
        if ref.startswith('tags/') and obj['type'] == 'tag':
            obj = package.gh('/git/tags/'+obj['sha'])['object']
        require(obj['type'] == 'commit' and obj['sha'] == commit, 'reviewed main and tag have not moved')
    run = package.gh('/actions/runs/'+env['GITHUB_RUN_ID'])
    require(run['head_sha'] == commit and run['event'] == 'push' and run['path'] == WORKFLOW
            and run['head_repository']['id'] == repo['id'], 'same reviewed tag workflow')
    return recovery_source(repo['id']) if channel.recovery() else commit


RECOVERY_ATTEMPTS = {'arm64': 1, 'x64': 2}
RECOVERY_ASSETS = {
    'arm64': (16971301731, 'sha256:4a160e850c728e2f9925c9767da9c15e88755af487ab50e2de3bdc9f0e61e47d'),
    'x64': (16974111301, 'sha256:44832f84b706062b426fa0921db75cffc7ad8112270818daf50e2463b4ee1605'),
}


def recovery_source(repository_id):
    origin = package.gh('/actions/runs/'+channel.RECOVERY_RUN)
    ref = package.gh('/git/ref/tags/'+channel.RECOVERY_RELEASE)['object']
    require(ref['type'] == 'commit' and ref['sha'] == channel.RECOVERY_COMMIT
            and origin['head_sha'] == channel.RECOVERY_COMMIT
            and origin['head_branch'] == channel.RECOVERY_RELEASE and origin['event'] == 'push'
            and origin['path'] == WORKFLOW and origin['head_repository']['id'] == repository_id
            and origin['status'] == 'completed', 'exact unchanged app tag and original release run')
    for arch, attempt in RECOVERY_ATTEMPTS.items():
        jobs = package.gh(f'/actions/runs/{channel.RECOVERY_RUN}/attempts/{attempt}/jobs?per_page=100')['jobs']
        matches = [job for job in jobs if job['name'] == 'Build credential-free '+arch+' DMG']
        require(len(matches) == 1 and matches[0]['conclusion'] == 'success'
                and matches[0]['status'] == 'completed' and matches[0]['run_attempt'] == attempt
                and str(matches[0]['run_id']) == channel.RECOVERY_RUN
                and matches[0]['head_sha'] == channel.RECOVERY_COMMIT
                and any(step['name'].startswith('Verify unsigned artifact inventory')
                        and step['conclusion'] == 'success' for step in matches[0]['steps']),
                'architecture package and its inventory passed in the original approved attempt')
    return channel.RECOVERY_COMMIT


def passed_artifact_attempt(kind, arch, artifacts, run_id, current, commit):
    if int(current) <= 1:
        return current
    prefix = f'{kind}-{arch}-'
    attempts = sorted({int(a['name'][len(prefix):]) for a in artifacts
        if a['name'].startswith(prefix) and a['name'][len(prefix):].isdigit()
           and not a['expired'] and 0 < int(a['name'][len(prefix):]) < int(current)}, reverse=True)
    if not attempts:
        return current
    candidate = attempts[0]
    job_name, step_prefix = {
        'release-nsis': ('windows / installer', 'Install, exercise packaged binaries and uninstall'),
        'release-dmg': (f'Build credential-free {arch} DMG','Verify unsigned artifact inventory'),
        'unsigned': ('verify','Validate source and readonly DMG'),
        'signature': ('sign',f'Sign only verified {arch} bytes'),
    }[kind]
    rows = package.gh(f'/actions/runs/{run_id}/attempts/{candidate}/jobs?per_page=100')['jobs']
    matches = [job for job in rows if job['name'] == job_name]
    require(len(matches) == 1 and matches[0]['conclusion'] == 'success'
            and matches[0]['status'] == 'completed' and matches[0]['run_attempt'] == candidate
            and str(matches[0]['run_id']) == run_id and matches[0]['head_sha'] == commit
            and any(step['name'].startswith(step_prefix) and step['conclusion'] == 'success'
                    for step in matches[0]['steps']),
            'previous same-run artifact step and its exact source completed successfully')
    print(f'Using verified {kind} {arch} from attempt {candidate} of the same run and commit.')
    return str(candidate)


def artifact(kind, arch, names, origin=None):
    env = os.environ
    run_id, attempt, commit = origin or (env['GITHUB_RUN_ID'], env['GITHUB_RUN_ATTEMPT'], env['GITHUB_SHA'])
    name = f'{kind}-{arch}-{attempt}'
    rows = package.gh('/actions/runs/'+run_id+'/artifacts?per_page=100')['artifacts']
    matches = [a for a in rows if a['name'] == name]
    if not matches and origin is None:
        previous = passed_artifact_attempt(kind,arch,rows,run_id,attempt,commit)
        name = f'{kind}-{arch}-{previous}'
        matches = [a for a in rows if a['name'] == name]
    require(len(matches) == 1, 'single expected artifact: '+name)
    item = matches[0]
    run = item['workflow_run']
    if origin:
        require(channel.recovery() and (item['id'], item['digest']) == RECOVERY_ASSETS[arch],
                'exact previously verified A artifact ID and digest')
    require(not item['expired'] and str(run['id']) == run_id
            and run['head_sha'] == commit and 0 < item['size_in_bytes'] <= LIMIT,
            'same-run artifact origin')
    blob = package.gh(f'/actions/artifacts/{item["id"]}/zip', raw=True)
    require(len(blob) == item['size_in_bytes'] and item['digest'] == 'sha256:'+package.sha(blob),
            'Actions archive integrity')
    return package.zip_members(blob, set(names))


def check_pair(manifest, image, update):
    require(image and update and manifest['sha256'] == package.sha(image)
            and manifest['updateSha256'] == package.sha(update), 'DMG and update archive binding')


def prepare(v, arch, commit):
    require(arch in ARCHES and not channel.reference(), 'native stable archive')
    folder = Path('release', v, arch)
    image = folder / package.source_name(v, arch, identity()[0])
    manifest = folder / 'manifest.json'
    data = json.loads(manifest.read_bytes())
    package.verify_manifest(data, v, commit, image.read_bytes(), arch, identifier=identity()[1])
    target = folder / f'{arch}.app.tar.gz'
    require(not target.exists() and not target.is_symlink(), 'fresh update archive')
    package.archive_app(image, v, target, arch, identifier=identity()[1])
    data['updateSha256'] = package.sha(target.read_bytes())
    manifest.write_text(json.dumps(data))


def restore(v, arch, commit, folder):
    product, identifier = identity()
    name = package.source_name(v, arch, product)
    origin = (channel.RECOVERY_RUN, RECOVERY_ATTEMPTS[arch], channel.RECOVERY_COMMIT) if channel.recovery() else None
    names = (name, 'manifest.json', 'checksums.txt', package.BUILD, package.MEDIA)
    archive = folder/f'{arch}.app.tar.gz'
    if not channel.reference():
        names += (archive.name,)
    files = artifact('release-dmg', arch, names, origin)
    body = files[name]
    package.verify_manifest(json.loads(files['manifest.json']), v, commit, body, arch,
                            identifier=identifier, product=product)
    require(files['checksums.txt'].decode().strip() == package.sha(body)+'  '+name
            and package.sha(files[package.MEDIA]) == package.MEDIA_SHA
            and files[package.BUILD] == Path('scripts', package.BUILD).read_bytes(),
            'DMG digest and FFmpeg corresponding source')
    if channel.reference():
        mounted = folder/f'{arch}.dmg'
        mounted.write_bytes(body)
        package.archive_app(mounted, v, archive, arch, identifier=identifier)
    else:
        update = files[archive.name]
        check_pair(json.loads(files['manifest.json']), body, update)
        archive.write_bytes(update)
    return archive, body, files[package.MEDIA], files[package.BUILD]


WINDOWS_BUILD = 'build-media-windows.sh'


def windows_installer(v, commit):
    name = archive_name('windows', v)
    names = (name, 'windows-release.json', 'windows-speech.md', 'SHA256SUMS', WINDOWS_BUILD, package.MEDIA)
    files = artifact('release-nsis', 'windows', names)
    info = json.loads(files['windows-release.json'])
    body = files[name]
    require(info['commit'] == commit and info['version'] == v and info['name'] == name
            and info['platform'] == 'windows' and info['arch'] == 'x64'
            and info['channel'] == 'unsigned-test' and info['bytes'] == len(body)
            and info['sha256'] == package.sha(body) and body.startswith(b'MZ')
            and package.sha(files[package.MEDIA]) == package.MEDIA_SHA
            and files[WINDOWS_BUILD] == Path('scripts', WINDOWS_BUILD).read_bytes(),
            'Windows installer inventory, commit and FFmpeg source')
    return body


def verify(v, arch):
    commit = exact_commit(v)
    folder = Path(os.environ['RUNNER_TEMP'])/f'unsigned-{arch}'
    folder.mkdir()
    if arch == 'windows':
        archive = folder/archive_name(arch, v)
        archive.write_bytes(windows_installer(v, commit))
    else:
        archive, _, _, _ = restore(v, arch, commit, folder)
        if channel.reference():
            (folder/f'{arch}.dmg').unlink()
    digest = package.sha(archive.read_bytes())
    with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
        print(f'sha_{arch}={digest}', file=out)
    print(f'Verified {arch} update SHA-256: {digest}')


def assemble(v, commit, folder, signed_artifact=artifact, *, restore_build=None):
    restore_build = restore_build or restore
    all_files = {}
    for arch in ARCHES:
        archive, app, media, recipe = restore_build(v, arch, commit, folder)
        name = f'{arch}.app.tar.gz'
        approved = signed_artifact('unsigned', arch, (name,))[name]
        require(package.sha(archive.read_bytes()) == package.sha(approved), 'identical archive after signing')
        sig = signed_artifact('signature', arch, (name+'.sig',))[name+'.sig'].decode()
        package.verify_signature(archive, v, sig, arch=arch)
        all_files[release_dmg(v, arch)] = app
        all_files[f'podcast-update-{v}-{arch}.zip'] = package.signed_zip(archive, sig, arch)
        for file, data in ((package.MEDIA, media), (package.BUILD, recipe)):
            require(all_files.get(file, data) == data, 'cross-architecture corresponding source mismatch')
            all_files[file] = data
    if not channel.reference():
        name = archive_name('windows', v)
        installer = folder/name
        body = signed_artifact('unsigned', 'windows', (name,))[name]
        if restore_build is restore:
            require(body == windows_installer(v, commit), 'verified Windows installer input')
        installer.write_bytes(body)
        sig = signed_artifact('signature', 'windows', (name+'.sig',))[name+'.sig']
        package.verify_signature(installer, v, sig.decode(), arch='windows')
        all_files[name] = body
        all_files[name+'.sig'] = sig
        all_files[WINDOWS_BUILD] = Path('scripts', WINDOWS_BUILD).read_bytes()
    all_files['SHA256SUMS.txt'] = ''.join(f'{package.sha(all_files[n])}  {n}\n' for n in sorted(all_files)).encode()
    return all_files


def check_catalogs():
    shared = set()
    for arch in ARCHES:
        release_catalog.main(arch, shared)


def resume_assets(rel, tag, name, body, files):
    require(rel['draft'] and not rel['prerelease'] and rel['tag_name'] == tag
            and rel['name'] == name and rel['body'] == body, 'matching release draft')
    uploaded = {a['name']:files[a['name']] for a in rel['assets'] if a['name'] in files}
    package.verify_assets(rel['assets'], uploaded)
    return uploaded


def upload_complete_draft(v, commit, folder, files, source_check=None, *, resume=False):
    source_check = source_check or exact_commit
    tag = app_tag(v)
    reference = channel.reference()
    expected = {package.MEDIA, package.BUILD, 'SHA256SUMS.txt'}
    for arch in ARCHES:
        expected.update((release_dmg(v, arch), f'podcast-update-{v}-{arch}.zip'))
    platforms = 'Intel / Apple Silicon'
    if not reference:
        name = archive_name('windows', v)
        expected.update((name, name+'.sig', WINDOWS_BUILD))
        platforms = 'macOS Intel / Apple Silicon / Windows x64'
    require(set(files) == expected and all(files.values()), 'complete two-architecture asset set and all required platform assets')
    notes = json.loads(Path('scripts/release-notes.json').read_text()).get(tag[1:])
    require(isinstance(notes, list) and 1 <= len(notes) <= 7 and all(
        isinstance(line, str) and 0 < len(line) <= 220 and '\n' not in line for line in notes),
        'release notes for exact release tag')
    require(source_check(v) == commit, 'unchanged source before draft')
    rows = releases()
    name = f'{package.PRODUCT if reference else identity()[0]} {v}（{platforms}）'
    body = '\n'.join('- '+line for line in notes)
    existing = [r for r in rows if r['tag_name'] == tag]
    if existing and resume and not reference:
        require(len(existing) == 1, 'unique draft to resume')
        rel = existing[0]
        fresh(v, [r for r in rows if r['id'] != rel['id']])
        uploaded = resume_assets(rel, tag, name, body, files)
    else:
        fresh(v, rows)
        rel = package.gh('/releases', 'POST', dict(tag_name=tag, name=name,
            body=body, draft=True, prerelease=reference))
        uploaded = {}
    url = f'/releases/{rel["id"]}'

    def draft():
        seen = package.gh(url)
        require(seen['draft'] and seen['prerelease'] == reference and seen['tag_name'] == tag
                and seen['id'] == rel['id'], 'same incomplete draft')
        if resume:
            resume_assets(seen, tag, name, body, files)
        return seen['assets']

    package.verify_assets(draft(), uploaded)
    for asset in sorted(files.keys() - uploaded.keys(), key=lambda n: (n.endswith('.zip'), n)):
        path = folder/asset
        path.write_bytes(files[asset])
        subprocess.run(['gh','release','upload',tag,'--repo',channel.repository(),str(path)], check=True)
        uploaded[asset] = files[asset]
        package.verify_assets(draft(), uploaded)
    require(source_check(v) == commit, 'unchanged source before publication')
    fresh(v, [r for r in releases() if r['id'] != rel['id']])
    check_catalogs()
    package.verify_assets(draft(), files)
    package.gh(url, 'PATCH', dict(draft=False, prerelease=reference,
                                  make_latest='false' if reference else 'true'))
    latest = package.gh(url if reference else '/releases/latest')
    require(latest['id'] == rel['id'] and latest['tag_name'] == tag
            and not latest['draft'] and latest['prerelease'] == reference, 'complete release on expected track')
    package.verify_assets(latest['assets'], files)
    print(f'Published {tag} with {len(files)} assets.')


def releases():
    return [r for page in package.gh('/releases?per_page=100', pages=True) for r in page]


def run(action, arch=None):
    os.umask(0o077)
    v = context()
    if action == 'prepare':
        prepare(v, arch, os.environ['GITHUB_SHA'])
    elif action == 'gate':
        exact_commit(v)
        fresh(v, releases())
        check_catalogs()
    elif action == 'publish':
        commit = exact_commit(v)
        fresh(v, releases())
        check_catalogs()
        with TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
            folder = Path(tmp)
            upload_complete_draft(v, commit, folder, assemble(v, commit, folder))
    else:
        require((arch in ARCHES or (arch == 'windows' and not channel.reference())) and action == 'verify', 'known release stage')
        verify(v, arch)


if __name__ == '__main__':
    run(*sys.argv[1:])
