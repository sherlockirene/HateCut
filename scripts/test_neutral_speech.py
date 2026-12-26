import copy
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import neutral_speech as n
import reference_receipts as ota
import release_catalog


class NeutralSpeechTests(unittest.TestCase):
    def test_exact_retirements_do_not_overlap_current_input_bytes(self):
        lock=n.loaded()
        self.assertEqual(len(lock['retire']),41)
        self.assertEqual(len(lock['retainProduction']),7)
        self.assertEqual(len(lock['runtimeCopies']),9)
        self.assertFalse(set(lock['retire']) & set(lock['retainProduction']))
        self.assertTrue(all(name.startswith('speech-runtime-0.1.0-') for name in lock['runtimeCopies']))
        self.assertEqual(release_catalog.PRODUCTION_PREFIX,lock['catalogPrefix'])
        for doc in lock['manifests'].values():
            self.assertEqual(doc['purpose'],'production')
            self.assertEqual((doc['catalogVersion'],doc['version']),('0.1.1','0.1.0'))
            self.assertNotIn('podcast-speech',{item['name'] for item in doc['files']})

    def test_direct_gate_rejects_other_signed_bytes_and_never_reads_old_runtime_urls(self):
        lock = copy.deepcopy(n.loaded())
        arch = 'arm64'
        selected = lock['runtime'][arch]
        bodies = {}
        for entry in selected['files']:
            name = f'speech-runtime-0.1.0-{arch}-{entry["name"]}.gz'
            payload = name.encode()
            entry.update(packed=len(payload),packedSha256=n.digest(payload))
            lock['runtimeCopies'][name].update(size=len(payload),sha256=n.digest(payload))
            bodies[name] = payload
        bodies['speech-runtime-0.1.0-arm64-proof.json']=n.encode(selected)
        stable_names = [key for key in lock['manifests'] if f'-{arch}-' in key]
        for name in stable_names:
            proof = lock['manifests'][name]
            for row in proof['files']:
                for selected_file in selected['files']:
                    if row['name']==selected_file['name']: row['packed']=selected_file['packed']
            bodies[name] = n.encode(proof)
        with TemporaryDirectory() as d:
            root = Path(d)
            private = root/'fixture.pem'
            subprocess.run(['/usr/bin/openssl','genrsa','-out',private,'2048'],check=True,
                           stderr=subprocess.DEVNULL)
            key = subprocess.check_output(['/usr/bin/openssl','rsa','-in',private,'-pubout'],
                                          stderr=subprocess.DEVNULL)

            def sign(name):
                doc=root/'doc'
                doc.write_bytes(bodies[name])
                bodies[name+'.sig']=subprocess.check_output(
                    ['/usr/bin/openssl','dgst','-sha256','-sign',private,doc])

            for name in stable_names: sign(name)
            heads=[]
            def get(url,limit):
                self.assertTrue(url.startswith(n.BASE+'/') and 'speech-reference-' not in url)
                value=bodies[url.rsplit('/',1)[1]]
                self.assertLessEqual(len(value),limit)
                return value
            with patch.object(n,'loaded',return_value=lock):
                n.validate_catalog(get,lambda url,size:heads.append((url,size)),arch,key)
                self.assertEqual(len(heads),5)
                self.assertIn((n.BASE+"/speech-production-0.1.0-speech-vad.onnx",1245151),heads)
                self.assertTrue(all('/speech-production-0.1.0-' in url for url,_ in heads))
                wrong=stable_names[0]
                bodies[wrong]=n.encode(dict(lock['manifests'][wrong],arch='x86_64'))
                sign(wrong)
                with self.assertRaisesRegex(ValueError,'exact stable purpose'):
                    n.validate_catalog(get,lambda *_:None,arch,key)

    def test_acceptance_plan_never_swaps_reference_or_unrelated_release_tags(self):
        digest='1'*64
        ota.plan('after','v0.1.23','v0.1.24',digest,digest,stable=True)
        for first,last in [('v0.1.23-reference','v0.1.24'),('v0.1.23','v0.1.25')]:
            with self.assertRaises(ValueError):
                ota.plan('after',first,last,digest,digest,stable=True)
