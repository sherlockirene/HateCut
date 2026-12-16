"""Same-run, dual-architecture public release with isolated signing and a complete draft."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ci_arm_release as package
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
        package.PRODUCT, package.ID)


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
    base = tag[:-10] if channel.reference() else tag
    require(package.TAG.fullmatch(base) and tag == app_tag(base[1:]) and env.get('GITHUB_REF') == 'refs/tags/'+tag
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
    for ref in ('heads/main', 'tags/'+app_tag(v)):
        obj = package.gh('/git/ref/'+ref)['object']
        if ref.startswith('tags/') and obj['type'] == 'tag':
            obj = package.gh('/git/tags/'+obj['sha'])['object']
        require(obj['type'] == 'commit' and obj['sha'] == commit, 'reviewed main and tag have not moved')
    run = package.gh('/actions/runs/'+env['GITHUB_RUN_ID'])
    require(run['head_sha'] == commit and run['event'] == 'push' and run['path'] == WORKFLOW
            and run['head_repository']['id'] == repo['id'], 'same reviewed tag workflow')
    return commit


def artifact(kind, arch, names):
    env = os.environ
    name = f'{kind}-{arch}-{env["GITHUB_RUN_ATTEMPT"]}'
    rows = package.gh('/actions/runs/'+env['GITHUB_RUN_ID']+'/artifacts?per_page=100')['artifacts']
    matches = [a for a in rows if a['name'] == name]
    require(len(matches) == 1, 'single expected artifact: '+name)
    item = matches[0]
    run = item['workflow_run']
    require(not item['expired'] and str(run['id']) == env['GITHUB_RUN_ID']
            and run['head_sha'] == env['GITHUB_SHA'] and 0 < item['size_in_bytes'] <= LIMIT,
            'same-run artifact origin')
    blob = package.gh(f'/actions/artifacts/{item["id"]}/zip', raw=True)
    require(len(blob) == item['size_in_bytes'] and item['digest'] == 'sha256:'+package.sha(blob),
            'Actions archive integrity')
    return package.zip_members(blob, set(names))


def dmg(v, arch, commit):
    product, identifier = identity()
    name = package.source_name(v, arch, product)
    files = artifact('release-dmg', arch, (name, 'manifest.json', 'checksums.txt', package.BUILD, package.MEDIA))
    body = files[name]
    package.verify_manifest(json.loads(files['manifest.json']), v, commit, body, arch,
                            identifier=identifier, product=product)
    require(files['checksums.txt'].decode().strip() == package.sha(body)+'  '+name
            and package.sha(files[package.MEDIA]) == package.MEDIA_SHA
            and files[package.BUILD] == Path('scripts', package.BUILD).read_bytes(),
            'DMG digest and FFmpeg corresponding source')
    return body, files[package.MEDIA], files[package.BUILD]


def restore(v, arch, commit, folder):
    app, media, recipe = dmg(v, arch, commit)
    mounted = folder/f'{arch}.dmg'
    mounted.write_bytes(app)
    archive = folder/f'{arch}.app.tar.gz'
    package.archive_app(mounted, v, archive, arch, identifier=identity()[1])
    return archive, app, media, recipe


def verify(v, arch):
    commit = exact_commit(v)
    folder = Path(os.environ['RUNNER_TEMP'])/f'unsigned-{arch}'
    folder.mkdir()
    archive, _, _, _ = restore(v, arch, commit, folder)
    (folder/f'{arch}.dmg').unlink()
    digest = package.sha(archive.read_bytes())
    with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
        print(f'sha_{arch}={digest}', file=out)
    print(f'Verified read-only {arch} DMG and deterministic update SHA-256: {digest}')


def assemble(v, commit, folder):
    all_files = {}
    for arch in ARCHES:
        archive, app, media, recipe = restore(v, arch, commit, folder)
        name = f'{arch}.app.tar.gz'
        approved = artifact('unsigned', arch, (name,))[name]
        require(package.sha(archive.read_bytes()) == package.sha(approved), 'identical archive after signing')
        sig = artifact('signature', arch, (name+'.sig',))[name+'.sig'].decode()
        package.verify_signature(archive, v, sig, arch=arch)
        all_files[release_dmg(v, arch)] = app
        all_files[f'podcast-update-{v}-{arch}.zip'] = package.signed_zip(archive, sig, arch)
        for file, data in ((package.MEDIA, media), (package.BUILD, recipe)):
            require(all_files.get(file, data) == data, 'cross-architecture corresponding source mismatch')
            all_files[file] = data
    all_files['SHA256SUMS.txt'] = ''.join(f'{package.sha(all_files[n])}  {n}\n' for n in sorted(all_files)).encode()
    return all_files


def check_catalogs():
    for arch in ARCHES:
        release_catalog.main(arch)


def upload_complete_draft(v, commit, folder, files):
    tag = app_tag(v)
    reference = channel.reference()
    expected = {package.MEDIA, package.BUILD, 'SHA256SUMS.txt'}
    for arch in ARCHES:
        expected.update((release_dmg(v, arch), f'podcast-update-{v}-{arch}.zip'))
    require(set(files) == expected and all(files.values()), 'complete two-architecture asset set')
    notes = json.loads(Path('scripts/release-notes.json').read_text()).get(tag[1:])
    require(isinstance(notes, list) and 1 <= len(notes) <= 7 and all(
        isinstance(line, str) and 0 < len(line) <= 220 and '\n' not in line for line in notes),
        'release notes for exact release tag')
    require(exact_commit(v) == commit, 'unchanged source before draft')
    fresh(v, releases())
    rel = package.gh('/releases', 'POST', dict(tag_name=tag, target_commitish=commit,
        name=f'{identity()[0]} {v}（Intel / Apple Silicon）',
        body='\n'.join('- '+line for line in notes), draft=True, prerelease=reference))
    url = f'/releases/{rel["id"]}'

    def draft():
        seen = package.gh(url)
        require(seen['draft'] and seen['prerelease'] == reference and seen['tag_name'] == tag
                and seen['target_commitish'] == commit, 'same incomplete draft')
        return seen['assets']

    require(not draft(), 'empty new draft')
    uploaded = {}
    for name in sorted(files, key=lambda n: (n.endswith('.zip'), n)):
        path = folder/name
        path.write_bytes(files[name])
        subprocess.run(['gh','release','upload',tag,'--repo',channel.repository(),str(path)], check=True)
        uploaded[name] = files[name]
        package.verify_assets(draft(), uploaded)
    require(exact_commit(v) == commit, 'unchanged source before publication')
    fresh(v, [r for r in releases() if r['id'] != rel['id']])
    check_catalogs()
    package.verify_assets(draft(), files)
    package.gh(url, 'PATCH', dict(draft=False, prerelease=reference,
                                  make_latest='false' if reference else 'true'))
    latest = package.gh(url if reference else '/releases/latest')
    require(latest['id'] == rel['id'] and latest['tag_name'] == tag
            and not latest['draft'] and latest['prerelease'] == reference, 'complete release on expected track')
    package.verify_assets(latest['assets'], files)
    print(f'Published both architectures; validated {len(files)} assets for {tag}.')


def releases():
    return [r for page in package.gh('/releases?per_page=100', pages=True) for r in page]


def run(action, arch=None):
    os.umask(0o077)
    v = context()
    if action == 'gate':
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
        require(arch in ARCHES and action == 'verify', 'known release stage')
        verify(v, arch)


if __name__ == '__main__':
    run(*sys.argv[1:])
