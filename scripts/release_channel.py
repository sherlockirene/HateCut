"""GitHub identity and verification policy for the tag builder and publisher."""
from base64 import b64decode
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys

SLUG = re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}')
INTERNAL_KEY_SHA = '55355ba846654e599f6e9cf621b1c6be0913d8cf4ac292a3c6b9ce828a0e69c3'


def require(ok, label):
    if not ok:
        raise ValueError('release configuration: ' + label)


def repository():
    repo = os.environ.get('GITHUB_REPOSITORY', '')
    require(SLUG.fullmatch(repo), 'expected owner/repository')
    return repo


def internal():
    mode = os.environ.get('HATECUT_RELEASE_CHANNEL')
    require(mode in ('internal', 'public', 'reference'), 'expected internal, public stable, or reference preview channel')
    require(os.environ.get('HATECUT_REPO_PRIVATE') == ('true' if mode == 'internal' else 'false'),
            'visibility does not match channel')
    return mode == 'internal'


def reference():
    return os.environ.get('HATECUT_RELEASE_CHANNEL') == 'reference'


RECOVERY_RUN = '49735545420'
RECOVERY_TRACK = 'v0.1.20-finish-reference'
RECOVERY_RELEASE = 'v0.1.20-reference'
RECOVERY_COMMIT = 'a4f78f80171ba22ce22dc3a84ef3b672145468b2'
RECOVERY_REPO = 'sherlockirene/HateCut'
RECOVERY_REPO_ID = '1498136827'


def recovery():
    chosen = os.environ.get('HATECUT_RECOVERY_SOURCE_RUN', '')
    if not chosen:
        return False
    require(reference() and chosen == RECOVERY_RUN and repository() == RECOVERY_REPO
            and os.environ.get('GITHUB_REPOSITORY_ID') == RECOVERY_REPO_ID,
            'exact owner-approved A artifact recovery')
    return True


def verification_key():
    if internal():
        conf = Path(__file__).resolve().parents[1] / 'src-tauri' / 'tauri.conf.json'
        key = json.loads(conf.read_text())['plugins']['updater']['pubkey']
        require(sha256(key.encode()).hexdigest() == INTERNAL_KEY_SHA, 'untrusted internal updater key')
        return key
    key = os.environ.get('HATECUT_UPDATER_PUBLIC_KEY', '')
    require(re.fullmatch(r'[a-zA-Z0-9+/]{64,2046}={0,2}', key), 'set HATECUT_UPDATER_PUBLIC_KEY')
    try:
        lines = b64decode(key, validate=True).decode('utf8').splitlines()
        data = b64decode(lines[1], validate=True)
    except (ValueError, IndexError):
        raise ValueError('invalid updater public key format') from None
    require(len(lines) == 2 and lines[0].startswith('untrusted comment: ')
            and len(data) == 42 and data.startswith(b'Ed'), 'expected Tauri updater public key')
    return key


def metadata():
    sources = [os.environ.get(k, '') for k in ('HATECUT_COMPONENT_REPOSITORY', 'HATECUT_OSS_BUCKET')]
    if os.environ.get('HATECUT_PUBLIC_CATALOG') == '1':
        sources.extend(os.environ.get(k, '') for k in (
            'HATECUT_COMPONENT_TAG_ARM64', 'HATECUT_COMPONENT_TAG_X64',
            'HATECUT_COMPONENT_ALIGN_TAG', 'HATECUT_COMPONENT_PUBLIC_KEY_B64'))
    if os.getenv('HATECUT_COMPONENT_DEPENDENCY_PREFIX'):
        sources.append(os.environ['HATECUT_COMPONENT_DEPENDENCY_PREFIX'])
    return {'repository': repository(), 'repositoryId': os.environ['GITHUB_REPOSITORY_ID'],
            'channel': os.environ['HATECUT_RELEASE_CHANNEL'],
            'sourceConfigSha256': sha256(json.dumps(sources).encode()).hexdigest(),
            'publicKeySha256': sha256(verification_key().encode()).hexdigest()}


def validate(event):
    env = os.environ
    require(env.get('GITHUB_ACTIONS') == 'true' and env.get('GITHUB_SERVER_URL') == 'https://github.com'
            and env.get('GITHUB_EVENT_NAME') == event and env.get('HATECUT_REPO_FORK') == 'false'
            and re.fullmatch(r'[1-9][0-9]*', env.get('GITHUB_REPOSITORY_ID', '')),
            'expected trusted GitHub Actions repository')
    if event == 'push':
        pattern = r'refs/tags/v\d+\.\d+\.\d+' + (r'(?:-beta\.[1-9]\d*)?' if internal() else '-reference' if reference() else '')
        if reference():
            require(env.get('HATECUT_REFERENCE_PREVIEW_ENABLED') == '1', 'reference preview opt-in')
        if recovery():
            pattern = 'refs/tags/' + re.escape(RECOVERY_TRACK)
        require(re.fullmatch(pattern, env.get('GITHUB_REF', '')), 'expected release tag')
    components = env.get('HATECUT_COMPONENT_REPOSITORY', '')
    require(not components or SLUG.fullmatch(components), 'invalid component repository')
    bucket = env.get('HATECUT_OSS_BUCKET', '')
    require(not bucket or (internal() and re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', bucket)),
            'invalid internal OSS bucket')
    return metadata()


if __name__ == '__main__':
    print(json.dumps(validate(sys.argv[1] if len(sys.argv) > 1 else 'push')))
