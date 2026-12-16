"""Materialize release resources, with no upstream/runtime build fallback."""

import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

from pack_ffmpeg_resource import ARCH, FILES, PROFILES, SOURCE, SOURCE_SHA, VERSION, digest, inspect

REPO = 'sherlockirene/HateCut'
TAG = 'dependencies'
RECIPE = f'ffmpeg-{VERSION}-build-media-mac.sh'
TRACKED = Path('scripts/media-resource.lock.json')
CAP = 64*1024*1024


def download(name, item, path):
    assert re.fullmatch(r'[A-Za-z0-9._-]+', name)
    assert type(item['bytes']) is int and 0 < item['bytes'] <= CAP
    assert re.fullmatch(r'[0-9a-f]{64}',item['sha256'])
    uri=f'https://github.com/{REPO}/releases/download/{TAG}/{name}'
    subprocess.run(['/usr/bin/curl','-q','-fLsS','--proto','=https','--proto-redir','=https',
                    '--max-redirs','4','--retry','2','--retry-connrefused','--connect-timeout','12',
                    '--max-time','120','--max-filesize',str(item['bytes']),'-o',path,uri],
                   check=True,env={'PATH':'/usr/bin:/bin'})
    assert path.stat().st_size == item['bytes'] and digest(path) == item['sha256'], name


def unpack(archive, arch, profile, target):
    target.mkdir(mode=0o700)
    with tarfile.open(archive,mode='r:gz') as tar:
        records=tar.getmembers()
        assert len(records)==len(FILES)+1 and {r.name for r in records}==FILES|{'manifest.json'}
        assert all(r.isfile() and 0 < r.size <= 32*1024*1024 for r in records)
        assert sum(r.size for r in records) <= CAP
        for member in records:
            assert member.mode==(0o755 if member.name in {'ffmpeg','ffprobe'} else 0o644)
            data=tar.extractfile(member).read(member.size+1)
            assert len(data)==member.size
            file=target/member.name
            with file.open('xb') as out:
                out.write(data)
            file.chmod(member.mode)
    row=json.loads((target/'manifest.json').read_text())
    assert row==dict(arch=arch,profile=profile,version=VERSION,sourceSha256=SOURCE_SHA,
                     files={name:digest(target/name) for name in sorted(FILES)}), 'manifest binding'
    # Additional inspection after verifying release digest and all members.
    inspect(target,arch)


def validate_lock(lock):
    assert lock['repository']==REPO and lock['tag']==TAG and lock['version']==VERSION
    expected={SOURCE,RECIPE}|{f'ffmpeg-{VERSION}-macos-{arch}-{profile}.tar.gz'
                             for arch in ARCH for profile in PROFILES}
    assert set(lock['assets'])==expected
    for record in lock['assets'].values():
        assert set(record)=={'bytes','sha256'}
        assert type(record['bytes']) is int and 0<record['bytes']<=CAP
        assert re.fullmatch(r'[0-9a-f]{64}',record['sha256'])
    assert lock['assets'][SOURCE]['sha256']==SOURCE_SHA
    assert lock['assets'][RECIPE]['sha256']==digest(Path('scripts/build-media-mac.sh'))


if __name__=='__main__':
    arch=sys.argv[1]
    assert arch in ARCH
    output=Path(sys.argv[2]).resolve()
    parent=output.parent
    lock=json.loads(TRACKED.read_text())
    validate_lock(lock)
    assert not output.exists()
    with TemporaryDirectory(dir=parent) as name:
        staging=Path(name)
        bundles=staging/'ready'; bundles.mkdir(mode=0o700)
        for profile in PROFILES:
            asset=f'ffmpeg-{VERSION}-macos-{arch}-{profile}.tar.gz'
            tmp=staging/asset
            download(asset,lock['assets'][asset],tmp)
            unpack(tmp,arch,profile,bundles/profile)
        download(SOURCE,lock['assets'][SOURCE],bundles/'base'/SOURCE)
        bundles.rename(output)
    print(f'Bound both {arch} profiles to the exact pinned GitHub release without upstream fallback.')
