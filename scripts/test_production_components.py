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

    def test_catalog_keeps_only_model_outputs_common_and_arch_abis_distinct(self):
        import json
        import production_component_catalog as publisher

        def digest(name):
            return sha256(name.encode()).hexdigest()

        def item(name, seed):
            return dict(name=name,size=27,packed=18,sha256=digest(seed+name))

        def result(_pin, role, lock):
            docs = dict(license='Apache-2.0', provenance=lock[role],
                        outputs=[item(name,role) for name in publisher.OUTPUTS[role]])
            return docs, {f'{publisher.PREFIX}-{name}':b'fixture'
                          for name in publisher.OUTPUTS[role].values()}

        runtime = {arch:json.dumps({'files':[item(x,arch) for x in publisher.catalog.GROUPS['speech'][:3]]}).encode()
                   for arch in publisher.catalog.ARCHES}
        license = b'fixture license text'
        known = {arch:sha256(body).hexdigest() for arch,body in runtime.items()}

        def read(url, _limit):
            if url.endswith('LICENSE-2.0.txt'):
                return license
            return runtime['arm64' if '-arm64-' in url else 'x64']

        with patch.object(publisher,'source_stage',return_value={'runId':42,'commit':'a'*40}), \
                patch.object(publisher,'stage_parts',side_effect=result), \
                patch.object(publisher.catalog,'get',side_effect=read), \
                patch.object(publisher.catalog,'REFERENCE_RUNTIME',known), \
                patch.object(publisher,'APACHE_SHA',sha256(license).hexdigest()):
            docs,files=publisher.assemble()
        self.assertEqual(set(docs),publisher.MANIFESTS)
        arm,x64=(json.loads(docs[f'{publisher.PREFIX}-{arch}-speech.json']) for arch in ('arm64','x64'))
        self.assertEqual([arm['purpose'],x64['purpose']],['production','production'])
        self.assertEqual([arm['arch'],x64['arch']],['aarch64','x86_64'])
        self.assertNotEqual(arm['files'][:3],x64['files'][:3])
        self.assertEqual(arm['files'][3:],x64['files'][3:])
        self.assertEqual(len([name for name in files if name.endswith('.gz')]),4)

    def test_protected_signer_uses_fixture_key_only_and_checks_each_scope(self):
        from base64 import b64encode
        import json
        import os
        import production_component_catalog as publisher

        with TemporaryDirectory() as tmp:
            root=Path(tmp)
            key=root/'fixture.pem'
            subprocess.run(['/usr/bin/openssl','genrsa','-out',key,'2048'],
                           check=True, stderr=subprocess.DEVNULL)
            public=subprocess.check_output(['/usr/bin/openssl','rsa','-in',key,'-pubout'],
                                           stderr=subprocess.DEVNULL)
            folder=root/'catalog'
            folder.mkdir()
            for arch,cpu in publisher.catalog.ARCHES.items():
                for group in publisher.catalog.GROUPS:
                    (folder/f'{publisher.PREFIX}-{arch}-{group}.json').write_text(
                        json.dumps(dict(purpose='production',arch=cpu,id=group)))
            with patch.object(publisher,'context'), patch.dict(os.environ, RUNNER_TEMP=tmp,
                    COMPONENT_SIGNING_KEY=key.read_text(),
                    COMPONENT_PUBLIC_KEY_B64=b64encode(public).decode()):
                publisher.sign(folder)
                self.assertNotIn('COMPONENT_SIGNING_KEY',os.environ)
            self.assertEqual({p.name for p in folder.glob('*.sig')},
                             {name+'.sig' for name in publisher.MANIFESTS})
            for file in folder.glob('*.sig'):
                file.unlink()
            first=folder/sorted(publisher.MANIFESTS)[0]
            row=json.loads(first.read_text())
            first.write_text(json.dumps(dict(row,purpose='reference-only')))
            with patch.object(publisher,'context'), patch.dict(os.environ, RUNNER_TEMP=tmp,
                    COMPONENT_SIGNING_KEY=key.read_text(),
                    COMPONENT_PUBLIC_KEY_B64=b64encode(public).decode()):
                with self.assertRaisesRegex(ValueError,'reviewed production purpose'):
                    publisher.sign(folder)
            self.assertFalse(list(folder.glob('*.sig')))
