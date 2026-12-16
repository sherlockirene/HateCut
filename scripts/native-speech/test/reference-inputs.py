"""Fetch pinned learning/reference inputs into disposable CI storage; never host these sources."""
import json
import os
from pathlib import Path
from hashlib import file_digest
import subprocess
import sys
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor

LOCK = json.loads(Path('scripts/native-speech/inputs.lock.json').read_text())
PUBLIC = 'https://github.com/sherlockirene/HateCut/releases/download/v0.1.0-components-'
ARCH = {'arm64': 'aarch64', 'x64': 'x86_64'}
NAMES = ('podcast-speech', 'libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib')
USER_WEIGHTS = {
    'model.int8.onnx': (239233841, 163002883, 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'),
    'punc.onnx': (75519198, 64717756, '65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1'),
    'align.onnx': (158726621, 146747530, '7d196f7d3be148b6a0add92754467d1e647d0fccd4c59e5e53e89beef97b2d00'),
}
TOKENS = 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'
RUNTIME = {
    'arm64': 'b5f72fa02ff79ea580d3fabd867b33f4ce6eece09aa69188afc0f9ab773d7305',
    'x64': '4a6e01f28de7587f8a9dcb8fe01d270e18a599afd33a8eb4d20ca7656600296e',
}

def digest(file):
    with file.open('rb') as data:
        return file_digest(data, 'sha256').hexdigest()


def request(source, dest, digest_expected, limit, size=None):
    assert urlsplit(source).netloc in {'github.com','raw.githubusercontent.com'}
    subprocess.run(['/usr/bin/curl','-q','--proto','=https','--proto-redir','=https','-fLsS',
        '--connect-timeout','15','--max-time','175','--max-redirs','4','--retry','2',
        '--max-filesize',str(limit),'-o',dest,source],check=True,env={'PATH':'/usr/bin:/bin'})
    assert digest(dest) == digest_expected and (size is None or dest.stat().st_size == size), dest.name


def prepare(root, arch):
    root.mkdir(mode=0o700)
    files, payloads = root/'files', root/'catalog'
    files.mkdir(); payloads.mkdir()
    # Manifest construction starts only after the same source/size checks users will receive.
    rmeta = root/'runtime.json'
    request(PUBLIC+arch+'/runtime-candidate.json',rmeta,RUNTIME[arch],65536)
    runtime = json.loads(rmeta.read_text())
    assert runtime['arch'] == ARCH[arch] and runtime['status'] == 'partial-runtime-candidate'
    part = [entry for entry in runtime['files'] if entry['name'] in NAMES]
    assert tuple(entry['name'] for entry in part) == NAMES
    for row in part:
        name = 'speech-'+row['name']+'.gz'
        request(PUBLIC+arch+'/'+name,payloads/name,row['packedSha256'],row['packed'],row['packed'])
        del row['packedSha256']
    archive = root/'sensevoice.tar.bz2'
    align_name = 'speech-align.onnx.gz'
    sense = LOCK['onHold']['sensevoice']
    with ThreadPoolExecutor(max_workers=3) as tasks:
        pending = [
            tasks.submit(request,sense['url'],archive,sense['sha256'],163002883,163002883),
            tasks.submit(request,PUBLIC+'common/'+align_name,payloads/align_name,
                         '4ff378310b9f03af78fd6d726d541a1e330a084bd9607ecec59d69f29bc6d89a',146747530,146747530),
            tasks.submit(request,LOCK['vad']['url'],files/'vad.onnx',LOCK['vad']['sha256'],1245151,1245151),
        ]
        for task in pending:
            task.result()
    # A local manifest source cannot deliver the token companion from the official archive;
    # stage only that exact file for the isolated reference proof. Nothing is uploaded.
    folder=Path(urlsplit(sense['url']).path).name.removesuffix('.tar.bz2')
    with (files/'tokens.txt').open('xb') as tokens:
        subprocess.run(['/usr/bin/tar','-xOf',archive,folder+'/tokens.txt'],check=True,stdout=tokens)
    assert digest(files/'tokens.txt') == TOKENS and (files/'tokens.txt').stat().st_size==315894
    archive.unlink()
    (root/'entries.json').write_text(json.dumps({
        'runtime':part,
        'models':{name:dict(name=name,size=r[0],packed=r[1],sha256=r[2]) for name,r in USER_WEIGHTS.items()},
    }))
    (payloads/'upstream.txt').write_text('Pinned upstream downloads; local reference/learning install proof only.\n')
    print(f'{arch}: pinned public runtime, published fa-zh, upstream Silero and exact SenseVoice tokens verified. Model archives fetched by the real CLI next.')


if __name__=='__main__':
    os.umask(0o077)
    prepare(Path(sys.argv[1]).resolve(),sys.argv[2])
