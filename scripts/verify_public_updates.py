"""Read-only check of the anonymous stable desktop update channel."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import ci_public_macos as ci
from ci_release_watchdog import REPO

require = ci.require
api = f'https://api.github.com/repos/{REPO}/releases'


def download(url, limit):
    return subprocess.check_output(['curl','-q','--proto','=https','--proto-redir','=https',
        '-fsSL','--retry','2','--retry-all-errors','--connect-timeout','12','--max-time','300',
        '--max-filesize',str(limit),url])


def fetch(row, tag, name):
    url = f'https://github.com/{REPO}/releases/download/{tag}/{name}'
    require(row['browser_download_url'] == url and row['state'] == 'uploaded'
            and row['name'] == name and 0 < row['size'] <= ci.LIMIT, 'public asset metadata')
    data = download(url, row['size'])
    require(len(data) == row['size'] and 'sha256:'+ci.package.sha(data) == row['digest'],
            'public download size and digest')
    return data


def unpack(blob, arch):
    member = f'update-{arch}/{arch}.app.tar.gz'
    files = ci.package.zip_members(blob, {member,member+'.sig'})
    require(len(files[member+'.sig']) <= 8192, 'updater signature size')
    return files[member],files[member+'.sig'].decode()


def main():
    os.environ.setdefault("HATECUT_REPO_PRIVATE", "false")
    version = json.loads(Path('package.json').read_text())['version']
    tag = 'v'+version
    require(ci.package.TAG.fullmatch(tag) and os.environ['HATECUT_RELEASE_CHANNEL']=='public',
            'public version')
    latest = json.loads(download(api+'/latest', 2**21))
    listing = json.loads(download(api, 2**24))
    matches = [r for r in listing if r['tag_name']==tag and not r['draft'] and not r['prerelease']]
    require(len(matches)==1 and matches[0]['id']==latest['id'], 'latest stable release in client list')
    assets = {a['name']:a for a in matches[0]['assets']}
    require(len(assets)==len(matches[0]['assets'])==10,'complete release')
    sums = fetch(assets['SHA256SUMS.txt'],tag,'SHA256SUMS.txt').decode().splitlines()
    require(len(sums)==9 and {s[66:] for s in sums}==assets.keys()-{'SHA256SUMS.txt'}
            and all('sha256:'+s[:64]==assets[s[66:]]['digest'] for s in sums),'release checksums')
    with TemporaryDirectory() as tmp:
        for arch in (*ci.ARCHES,'windows'):
            name = ci.archive_name(arch,version)
            if arch == 'windows':
                require(assets[name+'.sig']['size'] <= 8192, 'Windows signature size')
                sig = fetch(assets[name+'.sig'],tag,name+'.sig').decode()
                data = fetch(assets[name],tag,name)
            else:
                zip_name = f'podcast-update-{version}-{arch}.zip'
                data,sig = unpack(fetch(assets[zip_name],tag,zip_name),arch)
            target = Path(tmp)/name
            target.write_bytes(data)
            ci.package.verify_signature(target,version,sig,arch=arch)
            print(tag,arch,'verified',ci.package.sha(data),flush=True)


if __name__ == '__main__':
    main()
