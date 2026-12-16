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
DEPENDENCY_PREFIX = 'speech-reference-0.1.0'
PRODUCTION_PREFIX = 'speech-production-0.1.0'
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
    expected_prefix = DEPENDENCY_PREFIX if reference() else PRODUCTION_PREFIX
    prefix = os.getenv('HATECUT_COMPONENT_DEPENDENCY_PREFIX', '')
    require(not prefix or (repository() == 'sherlockirene/HateCut' and prefix == expected_prefix and
            set(tags.values()) == {common} == {'dependencies'}), 'exact channel dependency namespace')
    for arch, tag in {**tags, **({'common': common} if common else {})}.items():
        if prefix:
            continue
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


def signed(repo, tag, arch, group, listing, key, expected=None, prefix=''):
    root = f'https://github.com/{repo}/releases/download/{tag}'
    body = get(f'{root}/{prefix}{group}.json', 65536)
    signing = get(f'{root}/{prefix}{group}.json.sig', 4096)
    if expected is not None:
        require(reference() and sha256(body).hexdigest() == expected, 'exact reviewed reference manifest')
    else:
        for name, data in [(group+'.json', body), (group+'.json.sig', signing)]:
            require_file(listing, prefix + name, len(data), sha256(data).hexdigest())
    with TemporaryDirectory() as tmp:
        file = Path(tmp)/'manifest.json'
        sig = Path(tmp)/'manifest.sig'
        pem = Path(tmp)/'verify.pem'
        file.write_bytes(body); sig.write_bytes(signing); pem.write_bytes(key)
        subprocess.run(['/usr/bin/openssl', 'dgst', '-sha256', '-verify', pem,
            '-signature', sig, file], check=True, stdout=subprocess.DEVNULL)
    result = json.loads(body)
    purpose = result.get('purpose')
    require(purpose == ('reference-only' if reference() else 'production'),
            'only an explicit matching purpose is valid; reference-only manifests cannot authorize stable')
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


REFERENCE_RUNTIME = {
    'arm64': 'b5f72fa02ff79ea580d3fabd867b33f4ce6eece09aa69188afc0f9ab773d7305',
    'x64': '4a6e01f28de7587f8a9dcb8fe01d270e18a599afd33a8eb4d20ca7656600296e',
}
REFERENCE_MANIFESTS = {
    ('arm64','speech'): 'a653b9398195ed3a892d1d6fe81e16435e65ac6f9cb5e50f0bcdb0d192768e51',
    ('arm64','punctuate'): 'ee9873a10af81b4b9952fef3f62a11fe007784004632ccf976681c9d546f51ee',
    ('x64','speech'): '1f1305e327b685f7f6107de88a3e9b0257c791dd77ba7bfaac494e59a12015b2',
    ('x64','punctuate'): 'b1cd7b622b385c6281c1783407db86d7d7cec40e925d6838fe67dfba18494edb',
}
ALIGN_SHA = '4ff378310b9f03af78fd6d726d541a1e330a084bd9607ecec59d69f29bc6d89a'
ALIGN_SIZE = 146747530


def asset_head(uri, size):
    result = subprocess.check_output(['/usr/bin/curl','-q','--proto','=https','--proto-redir','=https',
        '--head','--location','--max-redirs','4','--fail','--silent','--show-error','--retry','2',
        '--retry-connrefused','--retry-all-errors','--connect-timeout','8','--max-time','35','-o','/dev/null',
        '-w','%{http_code} %header{content-length}',uri],env={'PATH':'/usr/bin:/bin'}).decode().strip()
    require(result == f'200 {size}', 'direct public alignment asset size')


def reviewed_reference(arch, repo, tag, common, key, shared=None):
    require(reference() and repo == 'sherlockirene/HateCut'
            and tag == 'v0.1.1-components-'+arch and common == 'v0.1.0-components-common',
            'exact approved public reference catalog')
    release = f'https://github.com/{repo}/releases/download'
    base = f'{release}/{tag}'
    proof = get(f'{base}/runtime-candidate.json',65536)
    require(sha256(proof).hexdigest() == REFERENCE_RUNTIME[arch], 'exact original native runtime proof')
    compiled = json.loads(proof)['files'][:3]
    require(tuple(row['name'] for row in compiled) == GROUPS['speech'][:3], 'exact runtime payload inventory')
    for group in GROUPS:
        rows = signed(repo,tag,arch,group,None,key,expected=REFERENCE_MANIFESTS[arch,group])
        if group == 'speech':
            for entry, built in zip(rows[:3],compiled,strict=True):
                require(all(entry[key] == built[key] for key in ('name','size','packed','sha256')),
                        'signed native runtime identity')
                payload = get(f'{base}/speech-{entry["name"]}.gz',entry['packed'])
                require(len(payload)==entry['packed'] and sha256(payload).hexdigest()==built['packedSha256'],
                        'direct native runtime compressed checksum')
        # The known vendor assets still use their pinned installer paths. Alignment
        # source is rechecked anonymously here; its full bytes were verified by both app jobs.
        runtime = {f'speech-{r["name"]}.gz':{'size':r['packed']} for r in compiled}
        alignment = {'speech-align.onnx.gz':{'size':ALIGN_SIZE,'digest':'sha256:'+ALIGN_SHA}}
        payloads(group,rows,runtime,alignment)
    shared = set() if shared is None else shared
    location = f'{release}/{common}'
    if location not in shared:
        sums = get(f'{location}/SHA256SUMS.txt',2048)
        require(sha256(sums).hexdigest()=='d08a60d8b508b55fc7f1193324722858252dc691c696193b51bb85eee031eaba'
                and f'{ALIGN_SHA}  speech-align.onnx.gz' in sums.decode().splitlines(), 'public align archive checksum')
        asset_head(f'{location}/speech-align.onnx.gz', ALIGN_SIZE)
        shared.add(location)
    print(f'Exact signed reference catalog and pinned native assets fetched anonymously: {arch}')



def reference_dependencies(arch, repo, key, shared=None):
    require(reference() and repo == 'sherlockirene/HateCut'
            and os.getenv('HATECUT_COMPONENT_DEPENDENCY_PREFIX') == DEPENDENCY_PREFIX,
            'only the explicit reference dependency namespace')
    root = f'https://github.com/{repo}/releases/download/dependencies'
    prefix = f'{DEPENDENCY_PREFIX}-{arch}-'
    proof = get(f'{root}/{prefix}runtime-candidate.json', 65536)
    require(sha256(proof).hexdigest() == REFERENCE_RUNTIME[arch], 'exact original native runtime proof')
    compiled = json.loads(proof)['files'][:3]
    require(tuple(row['name'] for row in compiled) == GROUPS['speech'][:3], 'exact dependency runtime inventory')
    for group in GROUPS:
        rows = signed(repo,'dependencies',arch,group,None,key,expected=REFERENCE_MANIFESTS[arch,group],prefix=prefix)
        if group == 'speech':
            for entry, built in zip(rows[:3],compiled,strict=True):
                require(all(entry[k] == built[k] for k in ('name','size','packed','sha256')),
                        'signed dependency runtime identity')
                payload = get(f'{root}/{prefix}speech-{entry["name"]}.gz', entry['packed'])
                require(len(payload)==entry['packed'] and sha256(payload).hexdigest()==built['packedSha256'],
                        'direct dependency runtime compressed checksum')
    shared = set() if shared is None else shared
    if root not in shared:
        # The actual app acceptance downloads and verifies the complete compressed and uncompressed model.
        asset_head(f'{root}/{DEPENDENCY_PREFIX}-speech-align.onnx.gz', ALIGN_SIZE)
        shared.add(root)
    print(f'Exact signed reference dependency catalog fetched anonymously: {arch}')



def production_dependencies(arch, repo, key, shared=None):
    require(not reference() and repo == 'sherlockirene/HateCut'
            and os.getenv('HATECUT_COMPONENT_DEPENDENCY_PREFIX') == PRODUCTION_PREFIX,
            'only the explicit stable dependency namespace')
    listing = assets(repo, 'dependencies')
    prefix = f'{PRODUCTION_PREFIX}-{arch}-'
    runtime_prefix = f'{DEPENDENCY_PREFIX}-{arch}-'
    root = f'https://github.com/{repo}/releases/download/dependencies'
    proof = get(f'{root}/{runtime_prefix}runtime-candidate.json', 65536)
    require(sha256(proof).hexdigest() == REFERENCE_RUNTIME[arch], 'pinned native runtime proof')
    compiled = {row['name']:row for row in json.loads(proof)['files'][:3]}
    for group in GROUPS:
        rows = signed(repo, 'dependencies', arch, group, listing, key, prefix=prefix)
        for entry in rows:
            name = entry['name']
            if name == 'vad.onnx':
                require(entry['sha256'] == UPSTREAM[name] and entry['size'] == 1245151,
                        'pinned upstream Silero VAD')
            elif name in compiled:
                pinned = compiled[name]
                require(all(entry[k] == pinned[k] for k in ('name', 'size', 'packed','sha256')),
                        'production uses existing reviewed native ABI')
                if name != 'podcast-speech':
                    require_file(listing, f'{runtime_prefix}speech-{name}.gz', entry['packed'],
                                 pinned['packedSha256'])
            else:
                archive = f'{PRODUCTION_PREFIX}-{group}-{name}.gz'
                require_file(listing, archive, entry['packed'])
                checked = set() if shared is None else shared
                if archive not in checked:
                    asset_head(f'{root}/{archive}', entry['packed'])
                    checked.add(archive)
    print(f'Exact production catalog verified anonymously: {arch}')


def main(arch, shared=None):
    tags, common, key = config()
    repo = repository()
    if tags[arch] == 'dependencies':
        check = reference_dependencies if reference() else production_dependencies
        return check(arch, repo, key, shared)
    if reference() and repo == 'sherlockirene/HateCut' and tags[arch] == 'v0.1.1-components-'+arch:
        return reviewed_reference(arch,repo,tags[arch],common,key,shared)
    listing = assets(repo, tags[arch])
    align = assets(repo, common) if common else None
    for group in GROUPS:
        payloads(group, signed(repo, tags[arch], arch, group, listing, key), listing, align)
    print(f'Anonymous signed component catalog and declared payloads verified: {arch} ({tags[arch]})')


if __name__ == '__main__':
    main(sys.argv[1])
