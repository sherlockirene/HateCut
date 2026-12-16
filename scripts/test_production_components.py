"""No network, signing key, external model or repository writes."""
from hashlib import sha256
from pathlib import Path
import gzip
import runpy
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from production_component_catalog import unpack_sha

HELPER = runpy.run_path(str(Path(__file__).parent / 'native-speech/production-model-check.py'))


class DownloadTests(unittest.TestCase):
    def test_concurrent_parts_are_rebuilt_in_order_and_checked_as_one_published_file(self):
        data = b'a' * 8 + b'b' * 8 + b'c' * 3
        starts = []

        def read(args, **_):
            first,last = map(int,args[args.index('--range')+1].split('-'))
            starts.append(first)
            value = data[first:last+1]
            args[args.index('-o')+1].write_bytes(value)
            return f'206 {len(value)} bytes {first}-{last}/{len(data)}'.encode()

        fetch = HELPER['fetch']
        with TemporaryDirectory() as tmp, patch.dict(fetch.__globals__, CHUNK=8), \
                patch.object(subprocess, 'check_output', side_effect=read):
            path = Path(tmp)/'fixed.pt'
            fetch('https://example.invalid/model.pt',path,
                  {'bytes':len(data),'sha256':sha256(data).hexdigest()})
            self.assertEqual(path.read_bytes(),data)
            self.assertEqual(sorted(starts),[0,8,16])
            with self.assertRaisesRegex(AssertionError,'source digest'):
                fetch('https://example.invalid/model.pt',Path(tmp)/'wrong.pt',
                      {'bytes':len(data),'sha256':'0'*64})

    def test_successful_http_status_cannot_replace_wrong_range(self):
        with TemporaryDirectory() as tmp, patch.object(subprocess,'check_output',
                return_value=b'206 8 bytes 9-16/19'):
            with self.assertRaisesRegex(AssertionError,'unexpected official range'):
                HELPER['request']('https://example.invalid/model.pt',Path(tmp)/'model.pt',
                                  8,start=8,end=15,size=19)


class CatalogPayloadTests(unittest.TestCase):
    def test_catalog_requires_exact_expanded_length_and_digest(self):
        tex = b'synthetic-model-fixture'
        part = gzip.compress(tex,mtime=0)
        self.assertEqual(unpack_sha(part,len(tex)),sha256(tex).hexdigest())
        with self.assertRaisesRegex(ValueError,'signed size'):
            unpack_sha(part,len(tex)-1)
        with self.assertRaisesRegex(ValueError,'expanded size'):
            unpack_sha(part,len(tex)+1)
