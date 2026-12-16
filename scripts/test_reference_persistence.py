"""Test the acceptance receipts and actual macOS offline/worker policy without user data."""
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest

from reference_persistence import (
    SIGNATURE_FILES, SLOT_FILES, component_receipt, policy, require_worker, worker_location,
)


class ReferencePersistence(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.store = self.root/'components'
        self.store.mkdir()
        for slot, payload in SLOT_FILES.items():
            leaf = f'{slot}-fixture'
            (self.store/f'{slot}.active').write_text(leaf)
            directory = self.store/leaf
            directory.mkdir()
            for name in payload + SIGNATURE_FILES:
                (directory/name).write_text(f'{slot}:{name}')

    def test_same_bytes_but_replaced_model_inode_is_not_reuse(self):
        before = component_receipt(self.store)
        model = self.store/'vad-fixture'/'vad.onnx'
        sibling = model.with_suffix('.new')
        sibling.write_bytes(model.read_bytes())
        sibling.replace(model)
        self.assertNotEqual(component_receipt(self.store), before)

    def test_extra_worker_and_invalid_pointer_are_rejected(self):
        old_worker = self.store/'runtime-libs-v1-fixture'/'podcast-speech'
        old_worker.write_bytes(b'not app-owned')
        with self.assertRaisesRegex(ValueError, 'inventory'):
            component_receipt(self.store)
        old_worker.unlink()
        (self.store/'runtime.active').write_text('runtime-legacy')
        with self.assertRaisesRegex(ValueError, 'downloadable worker slot'):
            component_receipt(self.store)
        (self.store/'runtime.active').unlink()
        (self.store/'align.active').write_text('../align-fixture')
        with self.assertRaisesRegex(ValueError, 'active component path'):
            component_receipt(self.store)

    def test_capsule_can_keep_same_worker_bytes_but_must_hardlink_both_libraries(self):
        mac = self.root/'MacOS'
        worker = mac/'PodcastSpeech'/'podcast-speech'
        worker.parent.mkdir(parents=True)
        worker.write_bytes(b'app-provided program')
        runtime, executable, hash_ = worker_location(self.store, component_receipt(self.store), mac)
        executable.parent.mkdir(parents=True)
        shutil.copyfile(worker, executable)
        for name in SLOT_FILES['runtime-libs-v1']:
            executable.with_name(name).hardlink_to(runtime/name)
        require_worker(runtime, executable, hash_)
        file = executable.with_name(SLOT_FILES['runtime-libs-v1'][0])
        file.unlink()
        shutil.copyfile(runtime/file.name, file)
        with self.assertRaisesRegex(ValueError, 'original library'):
            require_worker(runtime, executable, hash_)

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS product sandbox policy')
    def test_policy_actually_blocks_old_worker_and_network_but_allows_the_selected_worker(self):
        selected = self.root/'selected'/'podcast-speech'
        other = self.root/'old'/'podcast-speech'
        for path in (selected, other):
            path.parent.mkdir()
            shutil.copyfile('/usr/bin/true', path)
            path.chmod(0o700)
        fence = ['/usr/bin/sandbox-exec', '-p', policy(selected, True)]
        def execute(*args):
            return subprocess.run(fence + list(args), capture_output=True, timeout=6).returncode
        self.assertEqual(execute(selected), 0)
        self.assertNotEqual(execute(other), 0)
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            url = f'http://127.0.0.1:{listener.getsockname()[1]}'
            python = sys.executable
            # Verify there isn't merely a curl timeout: the sandbox must
            # reject socket creation/connection with a local listener present.
            code = ('import socket, sys; '
                    'socket.create_connection(("127.0.0.1",int(sys.argv[1])), 2).close()')
            port = str(listener.getsockname()[1])
            self.assertEqual(subprocess.run([python, '-c', code, port], timeout=6).returncode, 0)
            result = subprocess.run(fence + [python, '-c', code, port], capture_output=True, timeout=6)
            self.assertNotEqual(result.returncode, 0, url)
            self.assertRegex(result.stderr.decode(), '(Permission|Operation not permitted)')


if __name__ == '__main__':
    unittest.main()
