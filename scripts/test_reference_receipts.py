"""Small acceptance fixtures; no real releases and no network."""
import hashlib
from pathlib import Path
import tempfile
import tarfile
import unittest

from reference_receipts import APP_FILES, BUNDLE, plan, verify_dmg, verify_installed, verify_update


A = 'v2.1.9-reference'
B = 'v2.1.10-reference'
PIN = 'a' * 64


class ReferenceReceipts(unittest.TestCase):
    def test_before_accepts_only_a_dmg_pin_and_after_requires_b_archive_pin(self):
        plan('before', A, B, PIN, '')
        plan('after', A, B, PIN, 'b' * 64)
        for phase, a, b in [('before', '', ''), ('before', PIN, PIN),
                            ('after', PIN, ''), ('after', PIN, 'g' * 64),
                            ('after', 'a' * 63, PIN), ('unknown', PIN, PIN)]:
            with self.subTest(phase=phase, length=(len(a), len(b))), self.assertRaises(ValueError):
                plan(phase, A, B, a, b)

    def test_no_stable_noncanonical_same_older_or_rehearsal_tags(self):
        for a, b in [('v2.1.9', B), ('v0.1.20-reference', B), ('v2.01.9-reference', B),
                     ('v2.1.9-reference/other', B), (A, 'v2.1.10-beta.1'), (A, A), (B, A),
                     (A, 'v2.1.10-reference\n')]:
            with self.subTest(a=a, b=b), self.assertRaises(ValueError):
                plan('before', a, b, PIN, '')

    def test_dmg_needs_bytes_matching_both_external_pin_and_exact_unique_manifest_entry(self):
        with tempfile.TemporaryDirectory() as loc:
            root = Path(loc)
            name = 'HateCut-Reference-2.1.9-arm64.dmg'
            blob = root/name
            sums = root/'SHA256SUMS.txt'
            blob.write_bytes(b'fictional ARM DMG')
            pinned = hashlib.sha256(blob.read_bytes()).hexdigest()
            ok = f'{pinned}  {name}\n'
            sums.write_text(ok)
            verify_dmg(root, name, pinned)
            for invalid in ['', ok*2, ok.replace('arm64', 'x64'), f'{PIN}  {name}\n']:
                sums.write_text(invalid)
                with self.assertRaises(ValueError):
                    verify_dmg(root, name, pinned)
            sums.write_text(ok)
            blob.write_bytes(b'different DMG')
            with self.assertRaises(ValueError):
                verify_dmg(root, name, pinned)

    def test_downloaded_archive_must_match_the_pinned_real_b_build(self):
        with tempfile.TemporaryDirectory() as loc:
            archive = Path(loc)/'archive.tar.gz'
            archive.write_bytes(b'after verification')
            verify_update(archive, hashlib.sha256(archive.read_bytes()).hexdigest())
            with self.assertRaises(ValueError):
                verify_update(archive, PIN)


    def test_installed_binaries_are_the_same_as_the_pinned_update_not_just_same_version(self):
        with tempfile.TemporaryDirectory() as loc:
            root = Path(loc)
            app = root/BUNDLE
            for path in (app/name for name in APP_FILES):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(path.name.encode())
            archive = root/'update.tar.gz'
            with tarfile.open(archive, 'w:gz') as tar:
                tar.add(app, arcname=BUNDLE)
            verify_installed(archive, app)
            (app/APP_FILES[-1]).write_bytes(b'another version of the worker')
            with self.assertRaises(ValueError):
                verify_installed(archive, app)
            with tarfile.open(archive, 'w:gz') as tar:
                for name in APP_FILES[:-1]:
                    tar.add(app/name, arcname=f'{BUNDLE}/{name}')
            with self.assertRaises(ValueError):
                verify_installed(archive, app)


if __name__ == '__main__':
    unittest.main()
