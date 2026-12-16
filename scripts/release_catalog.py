"""Fail a public macOS release closed until its full signed model catalog is anonymously available."""
from base64 import b64decode
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

from release_channel import reference, repository, require

GROUPS = {
    'speech': ('podcast-speech', 'libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib',
               'model.int8.onnx', 'tokens.txt', 'align.onnx', 'vad.onnx'),
    'punctuate': ('punc.onnx',),
}
ARCHES = {'arm64': 'aarch64', 'x64': 'x86_64'}
UPSTREAM = {
    'model.int8.onnx': 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
    'punc.onnx': '65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1',
    'vad.onnx': '4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2',
}


def config():
    require(os.getenv('HATECUT_PUBLIC_CATALOG') == '1'
            and os.getenv('HATECUT_COMPONENT_REPOSITORY') == repository()
            and os.getenv('HATECUT_REFERENCE_COMPONENTS_APPROVED' if reference()
                          else 'HATECUT_PUBLIC_COMPONENT_RELEASES_APPROVED') == 'true',
            'same public model repository and distinct reviewed-use approval required')
    tags = {arch: os.environ.get('HATECUT_COMPONENT_TAG_'+arch.upper(), '')
            for arch in ARCHES}
    common = os.environ.get('HATECUT_COMPONENT_ALIGN_TAG', '')
    for arch, tag in {**tags, **({'common': common} if common else {})}.items():
        require(re.fullmatch(r'v(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}-components-'+arch, tag)
                and len(tag) < 80, f'configured public component tag ({arch})')
    try:
        key = b64decode(os.environ.get('HATECUT_COMPONENT_PUBLIC_KEY_B64', ''), validate=True)
    except ValueError:
        raise ValueError('invalid component verification key encoding') from None
    require(128 <= len(key) <= 3072 and key.startswith(b'-----BEGIN PUBLIC KEY-----\n')
            and key.rstrip().endswith(b'-----END PUBLIC KEY-----'), 'public component verification key')
    return tags, common, key


def get(url, maximum):
    # No default curl config, token, local cookie or private-repo fallback.
    data = subprocess.check_output(['/usr/bin/curl', '-q', '--proto', '=https',
        '--proto-redir', '=https', '--location', '--max-redirs', '4', '--fail', '--silent',
        '--show-error', '--connect-timeout', '7', '--max-time', '30', '--retry', '2',
        '--max-filesize', str(maximum), url],
        env={'PATH':'/usr/bin:/bin'})
    require(0 < len(data) <= maximum, 'anonymous file size')
    return data


def assets(repo, tag):
    info = json.loads(get(f'https://api.github.com/repos/{repo}/releases/tags/{tag}', 1048576))
    require(info['tag_name'] == tag and info['prerelease'] is True and info['draft'] is False,
            'published component-only prerelease')
    result = {}
    for item in info['assets']:
        name = item['name']
        require(name not in result and item['state'] == 'uploaded'
                and re.fullmatch(r'sha256:[0-9a-f]{64}', item.get('digest') or '') and item['size'] > 0,
                'component asset identity')
        result[name] = item
    return result


def require_file(items, name, size=None, digest=None):
    entry = items.get(name)
    require(entry is not None and (size is None or entry['size'] == size)
            and (digest is None or entry['digest'] == 'sha256:'+digest),
            'missing or changed public model asset: '+name)


def signed(repo, tag, arch, group, listing, key):
    root = f'https://github.com/{repo}/releases/download/{tag}'
    body = get(f'{root}/{group}.json', 65536)
    signing = get(f'{root}/{group}.json.sig', 4096)
    for name, data in [(group+'.json', body), (group+'.json.sig', signing)]:
        require_file(listing, name, len(data), sha256(data).hexdigest())
    with TemporaryDirectory() as tmp:
        file = Path(tmp)/'manifest.json'
        sig = Path(tmp)/'manifest.sig'
        pem = Path(tmp)/'verify.pem'
        file.write_bytes(body); sig.write_bytes(signing); pem.write_bytes(key)
        subprocess.run(['/usr/bin/openssl', 'dgst', '-sha256', '-verify', pem,
            '-signature', sig, file], check=True, stdout=subprocess.DEVNULL)
    result = json.loads(body)
    purpose = result.get('purpose', 'production')
    require(purpose == ('reference-only' if reference() else 'production'),
            'reference-only manifests do not authorize the stable app catalog')
    require(result['arch'] == ARCHES[arch] and result['id'] == group
            and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', result['version'])
            and tuple(e['name'] for e in result['files']) == GROUPS[group], 'complete signed model manifest')
    for e in result['files']:
        require(type(e['size']) is int and 0 < e['size'] <= 4_000_000_000
                and type(e['packed']) is int and 0 < e['packed'] <= 4_000_000_000
                and re.fullmatch(r'[0-9a-f]{64}', e['sha256']), 'signed model file fields')
    return result['files']


def payloads(group, rows, listing, common):
    sizes = {e['name']: e for e in rows}
    upstream_asr = group == 'speech' and sizes['model.int8.onnx']['sha256'] == UPSTREAM['model.int8.onnx']
    for e in rows:
        name = e['name']
        if name == 'vad.onnx':
            require(e['sha256'] == UPSTREAM[name] and e['size'] == 1245151, 'pinned upstream Silero VAD')
        elif ((name in UPSTREAM and e['sha256'] == UPSTREAM[name])
              or (name == 'tokens.txt' and upstream_asr)):
            # The normal app fetches the exact fixed official archive and verifies each member.
            # CI then actually runs the installed models before any release publication.
            continue
        else:
            require_file(common if (name == 'align.onnx' and common is not None) else listing,
                         f'{group}-{name}.gz', e['packed'])


def main(arch):
    tags, common, key = config()
    repo = repository()
    listing = assets(repo, tags[arch])
    align = assets(repo, common) if common else None
    for group in GROUPS:
        payloads(group, signed(repo, tags[arch], arch, group, listing, key), listing, align)
    print(f'Anonymous signed component catalog and declared payloads verified: {arch} ({tags[arch]})')


if __name__ == '__main__':
    main(sys.argv[1])
