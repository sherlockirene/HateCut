"""Public-only neutral runtime / stable catalog, without anonymous REST quota."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

LOCK = Path(__file__).resolve().parent / 'native-speech' / 'neutral-speech.lock.json'
REPO = 'sherlockirene/HateCut'
RELEASE_ID = 484474769
BASE = f'https://github.com/{REPO}/releases/download/dependencies'
LIBRARIES = ('libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib')


def require(ok, reason):
    if not ok:
        raise ValueError('neutral speech: '+reason)


def encode(doc):
    return json.dumps(doc, ensure_ascii=False, separators=(',',':')).encode() + b'\n'


def loaded():
    lock = json.loads(LOCK.read_text())
    require(lock['repository'] == REPO and lock['releaseId'] == RELEASE_ID
            and lock['tag'] == 'dependencies' and len(lock['manifests']) == 4,
            'exact official catalog inventory')
    return lock


def digest(data):
    return sha256(data).hexdigest()


def read_exact(get, name, row):
    data = get(f'{BASE}/{name}', row['size'])
    require(len(data) == row['size'] and digest(data) == row['sha256'], f'fixed asset changed: {name}')
    return data


def verify_signature(public, body, sig):
    require(0 < len(sig) <= 4096, 'bounded signature')
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        for name,data in (('public.pem',public),('manifest',body),('signature',sig)):
            (folder/name).write_bytes(data)
        subprocess.run(['/usr/bin/openssl','dgst','-sha256','-verify',folder/'public.pem',
                        '-signature',folder/'signature',folder/'manifest'],
                       check=True,stdout=subprocess.DEVNULL)


def validate_catalog(get, asset_head, arch, key, shared=None):
    lock = loaded()
    shared = set() if shared is None else shared
    runtime = lock['runtime'][arch]
    proof = f'{lock["runtimePrefix"]}-{arch}-proof.json'
    require(get(f'{BASE}/{proof}',65536) == encode(runtime), 'neutral runtime proof mismatch')
    libs = {r['name']:r for r in runtime['files']}
    require(tuple(libs) == LIBRARIES, 'only two checked external libraries')
    for name, row in libs.items():
        archive = f'{lock["runtimePrefix"]}-{arch}-{name}.gz'
        asset = lock['runtimeCopies'][archive]
        require(asset['size'] == row['packed'] and asset['sha256'] == row['packedSha256'],
                'same pinned third-party ABI')
        read_exact(get, archive, asset)
    for group in ('speech','punctuate'):
        name = f'{lock["catalogPrefix"]}-{arch}-{group}.json'
        expected = lock['manifests'][name]
        data = get(f'{BASE}/{name}',65536)
        verify_signature(key, data, get(f'{BASE}/{name}.sig',4096))
        require(data == encode(expected) and expected['purpose'] == 'production'
                and expected['arch'] == runtime['arch'] and expected['version'] == '0.1.0'
                and expected['catalogVersion'] == '0.1.1', 'exact stable purpose, bytes and architecture')
        for row in expected['files']:
            fname = row['name']
            if fname in libs:
                require(all(row[k] == libs[fname][k] for k in ('size','packed','sha256')),
                        'signed library identity')
            elif fname == 'vad.onnx':
                require(row['size'] == 1245151 and row['sha256'] ==
                        '4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2',
                        'same official Silero VAD')
                asset = 'speech-production-0.1.0-speech-vad.onnx'
                if asset not in shared:
                    asset_head(f'{BASE}/{asset}', row['size'])
                    shared.add(asset)
            else:
                asset = f'speech-production-0.1.0-{group}-{fname}.gz'
                pin = lock['retainProduction'][asset]
                require(pin['size'] == row['packed'], 'same existing stable model archive')
                if asset not in shared:
                    asset_head(f'{BASE}/{asset}', pin['size'])
                    shared.add(asset)
    print(f'Neutral runtime and exact stable signed catalog verified anonymously: {arch}')
