"""Validate the explicitly pinned GitHub reference builds before claiming acceptance."""
import hashlib
import os
from pathlib import Path
import re
import sys
import tarfile


DIGEST = re.compile(r'[0-9a-f]{64}')
PART = r'(0|[1-9][0-9]{0,5})'
TAG = re.compile(rf'v{PART}\.{PART}\.{PART}-reference')
REHEARSAL = (0, 1, 20)
STABLE_TAG = re.compile(rf'v{PART}\.{PART}\.{PART}')


def version(tag, stable=False):
    match = (STABLE_TAG if stable else TAG).fullmatch(tag)
    if not match:
        raise ValueError('expected a numeric stable or exact reference tag for the requested channel')
    return tuple(map(int, match.groups()))


def plan(phase, first, second, dmg_sha, update_sha, stable=False):
    a, b = version(first, stable), version(second, stable)
    if stable and (a,b) != ((0,1,23),(0,1,24)):
        raise ValueError('pin the exact first stable migration 0.1.23 to 0.1.24')
    if not REHEARSAL < a < b:
        raise ValueError('acceptance requires two increasing builds newer than the 0.1.20 rehearsal')
    if not DIGEST.fullmatch(dmg_sha):
        raise ValueError('pin the original A DMG SHA-256 for this architecture')
    if phase == 'before' and not update_sha:
        return
    if phase != 'after' or not DIGEST.fullmatch(update_sha):
        raise ValueError('pin B verified updater archive SHA-256 only for the after check')


def digest(path):
    with Path(path).open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def verify_dmg(folder, filename, pinned):
    folder = Path(folder)
    rows = [line.split('  ', 1) for line in (folder/'SHA256SUMS.txt').read_text().splitlines()]
    declared = [row[0] for row in rows if len(row) == 2 and row[1] == filename]
    if not DIGEST.fullmatch(pinned) or declared != [pinned] or digest(folder/filename) != pinned:
        raise ValueError('A DMG must match both the pinned SHA-256 and its unique release checksum')


def verify_update(archive, pinned):
    if not DIGEST.fullmatch(pinned) or digest(archive) != pinned:
        raise ValueError('A downloaded a different B archive than the signed build pinned for this test')


BUNDLE = 'HateCut Reference.app'
APP_FILES = ('Contents/MacOS/podcast-desktop', 'Contents/MacOS/podcastctl',
             'Contents/MacOS/PodcastSpeech/podcast-speech')


def verify_installed(archive, app, bundle=BUNDLE):
    app = Path(app)
    expected = {f'{bundle}/{relative}': app/relative for relative in APP_FILES}
    seen = set()
    # Inspect regular member contents without extracting any archive paths.
    with tarfile.open(archive, 'r|gz') as members:
        for entry in members:
            if entry.name not in expected:
                continue
            file = expected[entry.name]
            if (entry.name in seen or not entry.isfile() or not 0 < entry.size <= 256 * 1024**2
                    or file.is_symlink() or not file.is_file() or entry.size != file.stat().st_size):
                raise ValueError('unexpected B archive or installed application member')
            with members.extractfile(entry) as stream:
                actual = hashlib.sha256()
                for data in iter(lambda: stream.read(65536), b''):
                    actual.update(data)
            if digest(file) != actual.hexdigest():
                raise ValueError('installed B executable does not match the pin-verified update archive')
            seen.add(entry.name)
    if seen != expected.keys():
        raise ValueError('signed B updater does not contain all three installed executables')


if __name__ == '__main__':
    try:
        stable = os.getenv('ACCEPTANCE_CHANNEL') == 'stable'
        action = sys.argv[1]
        if action == 'plan':
            plan(*sys.argv[2:], stable=stable)
        elif action == 'check-installed':
            verify_installed(*sys.argv[2:], bundle='HateCut.app' if stable else BUNDLE)
        else:
            {'check-dmg': verify_dmg, 'check-update': verify_update}[action](*sys.argv[2:])
    except (KeyError, TypeError, ValueError, OSError, tarfile.TarError) as error:
        raise SystemExit(f'Reference acceptance: {error}') from None
