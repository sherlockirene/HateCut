"""The signing worker never installs the app or runs a project package script."""
import base64
from hashlib import sha256, sha512
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
from zipfile import ZipFile

# Exact native CLI from pnpm-lock.yaml, no package manager or lifecycle scripts.
CLI = 'https://registry.npmjs.org/@tauri-apps/cli-darwin-arm64/-/cli-darwin-arm64-2.13.0.tgz'
INTEGRITY = 'xqWG7E1j6HEcU0ZMXIxNP5MqtR3LKfvb+6iH5bvG6e3QgpaEP1Syz/j1fnX7M55Raqi6Rs4FJGTHlsG8C65Mtg=='
LINUX_SHA = 'Riq+64bPGAFoLjgnqcslFIb0Rijnm5oCjLCX6xZETWClNPMADmHflCyNwLO7XO3s97Uv6ZX2yTnpwULAyII08A=='
NATIVE = 'darwin-arm64'
if sys.platform == 'linux':
    NATIVE = 'linux-x64-gnu'
    CLI = CLI.replace('darwin-arm64', NATIVE)
    INTEGRITY = LINUX_SHA
ARCHIVE = 'arm64.app.tar.gz'
RUN = 'require(process.argv[1]).run(process.argv.slice(2),"tauri",err=>{if(err)process.exit(1)})'


def require(ok):
    if not ok:
        raise ValueError('signer precondition failed')


def install_cli(folder, cache=None):
    if sys.platform == 'linux':
        require(os.uname().machine == 'x86_64')
    if cache is not None and cache.is_file():
        package = cache.read_bytes()
    else:
        package = subprocess.check_output(['curl', '-q', '--proto', '=https', '--fail', '--silent',
                                          '--show-error', '--retry', '2', '--max-time', '90', CLI])
    require(sha512(package).digest() == base64.b64decode(INTEGRITY))
    if cache is not None and not cache.exists():
        with cache.open('xb') as stream:
            stream.write(package)
    with tarfile.open(fileobj=io.BytesIO(package), mode='r:gz') as tar:
        entry = tar.getmember(f'package/cli.{NATIVE}.node')
        require(entry.isfile())
        (folder/'cli.node').write_bytes(tar.extractfile(entry).read())


def signer(folder, *args, local=False, env=None):
    cli = ['node', '-e', RUN, str(folder/'cli.node')]
    if local:
        cli = ['node', str(Path('node_modules/@tauri-apps/cli/tauri.js').resolve())]
    # Neither the CLI's key-generation output nor its error messages are logs.
    result = subprocess.run([*cli, 'signer', *args], cwd=folder, env=env, timeout=90,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
    require(result.returncode == 0)


def archive_name(arch, version):
    if arch == 'windows':
        require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version))
        return f'HateCut_{version}_x64-setup.exe'
    require(arch in ('arm64', 'x64'))
    return f'{arch}.app.tar.gz'


def sign(archive, version, **kwargs):
    require(not archive.is_symlink() and (archive.name in (ARCHIVE, 'x64.app.tar.gz')
            or archive.name == archive_name('windows', version)))
    signer(archive.parent, 'sign', '--app-version', version, archive.name, **kwargs)
    signature = archive.with_name(archive.name+'.sig').read_text().strip()
    require(len(signature) < 4096 and re.fullmatch('[A-Za-z0-9+/]+={0,2}', signature))
    return signature


def test_sign(archive, version, local=False):
    # This path has no access to the protected Environment. Only a new fixture
    # under the unique temporary directory may supply the test credential.
    with tempfile.TemporaryDirectory() as d:
        key = Path(d)/'throwaway.key'
        env = {'PATH': os.environ['PATH'], 'HOME': d, 'CI': 'true',
               'TAURI_SIGNING_PRIVATE_KEY_PASSWORD': ''}
        signer(archive.parent, 'generate', '--ci', '-p', '', '-w', str(key), local=local, env=env)
        env['TAURI_SIGNING_PRIVATE_KEY'] = key.read_text().strip()
        return sign(archive, version, local=local, env=env), Path(str(key)+'.pub').read_text().strip()


def fetch_unsigned(folder, arch='arm64', public=False):
    """Only one exact file from this run. Never extract an archive path."""
    artifact = os.environ['ARTIFACT_ID']
    require(artifact.isdigit())
    repo = os.environ['GITHUB_REPOSITORY']
    path = f'repos/{repo}/actions/artifacts/{artifact}'
    meta = json.loads(subprocess.check_output(['gh', 'api', path]))
    archive = archive_name(arch, os.environ.get('VERSION', ''))
    prefix = f'unsigned-{arch}-' if public else 'unsigned-'
    attempt = os.environ['GITHUB_RUN_ATTEMPT']
    if public and meta['name'] != prefix + attempt:
        match = re.fullmatch(re.escape(prefix)+r'([1-9][0-9]*)',meta['name'])
        require(match and int(match[1]) < int(attempt))
        previous = match[1]
        run_id = os.environ['GITHUB_RUN_ID']
        jobs = json.loads(subprocess.check_output(['gh','api',
            f'repos/{repo}/actions/runs/{run_id}/attempts/{previous}/jobs?per_page=100']))['jobs']
        checked = [job for job in jobs if job['name'] == 'verify']
        require(len(checked) == 1 and checked[0]['conclusion'] == 'success'
                and checked[0]['status'] == 'completed' and str(checked[0]['run_attempt']) == previous
                and str(checked[0]['run_id']) == run_id and checked[0]['head_sha'] == os.environ['GITHUB_SHA']
                and any(step['name'].startswith('Validate source and readonly DMG')
                        and step['conclusion'] == 'success' for step in checked[0]['steps']))
        attempt = previous
    require(meta['name'] == prefix + attempt
            and str(meta['workflow_run']['id']) == os.environ['GITHUB_RUN_ID']
            and meta['workflow_run']['head_sha'] == os.environ['GITHUB_SHA']
            and not meta['expired'] and 0 < meta['size_in_bytes'] <= 2**28)
    data = subprocess.check_output(['gh', 'api', path+'/zip'])
    require('sha256:'+sha256(data).hexdigest() == meta['digest'])
    with ZipFile(io.BytesIO(data)) as z:
        require(z.namelist() == [archive] and 0 < z.getinfo(archive).file_size <= 2**28)
        body = z.read(archive)
    require(sha256(body).hexdigest() == os.environ['ARCHIVE_SHA'])
    (folder/archive).write_bytes(body)
    install_cli(folder, folder.parent / "signing-cli.tgz" if public else None)


def public(action):
    env = os.environ
    repo = env.get('GITHUB_REPOSITORY', '')
    arch = env.get('RELEASE_ARCH')
    version = env.get('VERSION', '')
    mode = env.get('HATECUT_RELEASE_CHANNEL')
    reference = mode == 'reference'
    recovery = env.get('HATECUT_RECOVERY_SOURCE_RUN', '')
    if recovery:
        require(recovery == '49735545420' and version == '0.1.20' and reference
                and repo == 'sherlockirene/HateCut' and env.get('GITHUB_REPOSITORY_ID') == '1498136827')
    tag = 'refs/tags/v0.1.20-finish-reference' if recovery else (
        'refs/tags/v' + version + ('-reference' if reference else ''))
    approved = env.get('HATECUT_REFERENCE_PREVIEW_ENABLED') == '1' if reference else (
        mode == 'public' and env.get('HATECUT_PUBLIC_RELEASE_ENABLED') == 'true')
    require((arch in ('arm64', 'x64') or (arch == 'windows' and mode == 'public' and not recovery))
            and re.fullmatch(r'\d+\.\d+\.\d+', version)
            and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}', repo)
            and env.get('GITHUB_REPOSITORY_ID', '').isdigit()
            and env.get('GITHUB_ACTOR') == repo.split('/')[0]
            and env.get('GITHUB_ACTIONS') == 'true' and env.get('GITHUB_SERVER_URL') == 'https://github.com'
            and env.get('GITHUB_EVENT_NAME') == 'push' and env.get('GITHUB_REF') == tag
            and env.get('GITHUB_WORKFLOW_REF') == repo+'/.github/workflows/macos-public.yml@'+tag
            and env.get('HATECUT_REPO_PRIVATE') == 'false' and env.get('HATECUT_REPO_FORK') == 'false'
            and approved
            and re.fullmatch(r'[a-f0-9]{64}', env.get('ARCHIVE_SHA', '')))
    folder = Path(env['RUNNER_TEMP'])/f'isolated-signer-{arch}'
    if action == 'fetch':
        require(env.get('GH_TOKEN') and 'TAURI_SIGNING_PRIVATE_KEY' not in env)
        folder.mkdir()
        fetch_unsigned(folder, arch, public=True)
    else:
        require(action == 'sign' and 'GH_TOKEN' not in env and 'GITHUB_TOKEN' not in env
                and env.get('TAURI_SIGNING_PRIVATE_KEY'))
        archive = folder/archive_name(arch, version)
        require(sha256(archive.read_bytes()).hexdigest() == env['ARCHIVE_SHA'])
        signature = sign(archive, version)
        dest = Path(env['RUNNER_TEMP'])/'signed'
        dest.mkdir(exist_ok=True)
        (dest/(archive.name+'.sig')).write_text(signature)
        print(f'Signed verified {arch} bytes without executing app content.')


def main(action):
    os.umask(0o077)
    if action in ('public-fetch', 'public-sign'):
        return public(action.split('-')[1])
    mode = os.environ.get('HATECUT_RELEASE_CHANNEL')
    require(mode in ('internal', 'public')
            and os.environ.get('HATECUT_REPO_PRIVATE') == ('true' if mode == 'internal' else 'false')
            and os.environ.get('HATECUT_REPO_FORK') == 'false'
            and os.environ.get('GITHUB_ACTIONS') == 'true'
            and os.environ.get('GITHUB_SERVER_URL') == 'https://github.com'
            and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}', os.environ['GITHUB_REPOSITORY'])
            and os.environ['GITHUB_REPOSITORY_ID'].isdigit()
            and os.environ['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
            and os.environ['GITHUB_SHA'] == os.environ['APPROVED_SHA']
            and os.environ['GITHUB_REF'] == 'refs/tags/v'+os.environ['VERSION']
            and re.fullmatch(r'\d+\.\d+\.\d+', os.environ['VERSION']))
    folder = Path(os.environ['RUNNER_TEMP'])/'isolated-signer'
    if action == 'fetch':
        folder.mkdir()
        fetch_unsigned(folder)
    elif action == 'sign':
        require('GH_TOKEN' not in os.environ and 'TAURI_SIGNING_PRIVATE_KEY' in os.environ)
        archive = folder/ARCHIVE
        require(sha256(archive.read_bytes()).hexdigest() == os.environ['ARCHIVE_SHA'])
        signature = sign(archive, os.environ['VERSION'])
        with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
            print('signature='+signature, file=out)
    else:
        raise ValueError('unknown action')


if __name__ == '__main__':
    main(sys.argv[1])
