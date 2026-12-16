"""Deterministic, bounded packaging for source-reviewed macOS media tools."""
from gzip import GzipFile
from hashlib import file_digest, sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile

VERSION = '8.1.4'
PROFILES = ('base', 'ci-test')
ARCH = {'arm64': b'arm64', 'x64': b'x86_64'}
FILES = {'ffmpeg', 'ffprobe', 'COPYING.LGPLv2.1', 'LICENSE.md'}
SOURCE = f'ffmpeg-{VERSION}.tar.xz'
SOURCE_SHA = '8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac'


def digest(path):
    with path.open('rb') as content:
        return file_digest(content, 'sha256').hexdigest()


def inspect(tools, arch):
    for binary in ('ffmpeg','ffprobe'):
        path=tools/binary
        assert subprocess.check_output(['/usr/bin/lipo','-archs',path]).strip()==ARCH[arch], binary
        dependencies=subprocess.check_output(['/usr/bin/otool','-L',path],text=True).splitlines()[1:]
        assert dependencies and all(s.strip().startswith(('/System/Library/','/usr/lib/')) for s in dependencies), binary
        version=subprocess.check_output([path,'-version']).splitlines()[0]
        assert version.startswith(f'{binary} version {VERSION} '.encode()), binary


def archive(root, profile, arch, destination):
    assert profile in PROFILES and arch in ARCH
    assert digest(root/SOURCE) == SOURCE_SHA
    assert all((root/name).is_file() and not (root/name).is_symlink() for name in FILES)
    inspect(root,arch)
    with destination.open('xb') as outer, GzipFile(filename='',fileobj=outer,mode='wb',mtime=0) as stream:
        with tarfile.open(fileobj=stream,mode='w',format=tarfile.USTAR_FORMAT) as tar:
            for name in sorted(FILES|{'manifest.json'}):
                if name=='manifest.json':
                    payload=json.dumps(dict(arch=arch,profile=profile,version=VERSION,
                        sourceSha256=SOURCE_SHA, files={n:digest(root/n) for n in sorted(FILES)}),
                        sort_keys=True,separators=(',',':')).encode()+b'\n'
                else:
                    payload=(root/name).read_bytes()
                assert 0 < len(payload) <= 32*1024*1024
                entry=tarfile.TarInfo(name)
                entry.size=len(payload)
                entry.mode=0o755 if name in ('ffmpeg','ffprobe') else 0o644
                entry.mtime=0
                tar.addfile(entry,BytesIO(payload))
    print(f'{destination.name} {destination.stat().st_size} {digest(destination)}')


if __name__=='__main__':
    archive(Path(sys.argv[1]),sys.argv[2],sys.argv[3],Path(sys.argv[4]))
