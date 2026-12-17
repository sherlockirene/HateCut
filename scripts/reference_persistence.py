"""Hosted test only: retain A's real models/project across the normal signed update."""
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

from reference_receipts import BUNDLE, digest


ROOT = 'https://github.com/sherlockirene/HateCut/releases/download/dependencies'
SOURCE_AUDIO_SHA = '559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432'
SLOT_FILES = {
    'runtime-libs-v1': ('libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib'),
    'sensevoice': ('model.int8.onnx', 'tokens.txt'),
    'align': ('align.onnx',),
    'vad': ('vad.onnx',),
    'punctuate': ('punc.onnx',),
}
SIGNATURE_FILES = ('manifest.json', 'public.pem', 'signature')
MODEL_IDS = {'runtime', 'sensevoice', 'align', 'vad', 'punctuate'}
NAME = 'Reference update acceptance'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def regular_identity(path):
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_size > 0, 'expected a nonempty regular component file')
    return [s.st_dev, s.st_ino, s.st_size, digest(path)]


def component_receipt(store):
    require(not (store/'runtime.active').exists() and not (store/'speech.active').exists(),
            'cold installed client must not leave a downloadable worker slot')
    receipt = {}
    for slot, payload in SLOT_FILES.items():
        pointer = store/f'{slot}.active'
        require(stat.S_ISREG(pointer.lstat().st_mode), 'expected a regular active pointer')
        active = pointer.read_text()
        require(re.fullmatch(re.escape(slot) + '-[A-Za-z0-9]+', active), 'invalid active component path')
        dir = store/active
        expected = set(payload + SIGNATURE_FILES)
        require(stat.S_ISDIR(dir.lstat().st_mode) and set(x.name for x in dir.iterdir()) == expected,
                'wrong installed library or model file inventory')
        receipt[slot] = {
            'name': active,
            'files': {name: regular_identity(dir/name) for name in sorted(expected)},
        }
    return receipt


def worker_location(store, receipt, mac):
    worker = mac/'PodcastSpeech'/'podcast-speech'
    sha = regular_identity(worker)[-1]
    runtime = store/receipt['runtime-libs-v1']['name']
    capsule = store/'speech-programs-v1'/runtime.name/sha
    return runtime, capsule/'podcast-speech', sha


def require_worker(runtime, capsule_worker, sha):
    require(regular_identity(capsule_worker)[-1] == sha, 'runtime did not use this app bundled worker')
    for name in SLOT_FILES['runtime-libs-v1']:
        base, loaded = runtime/name, capsule_worker.with_name(name)
        require(regular_identity(loaded) == regular_identity(base),
                'worker did not reuse the original library file')


def policy(expected=None, offline=False):
    rules = '(version 1)(allow default)(deny process-exec (regex #"/gh$"))'
    if offline:
        rules += '(deny network*)'
    if expected:
        # No old capsule, third-party worker, or alternative bundle may execute.
        selector = json.dumps(str(expected), ensure_ascii=False)
        rules += ('(deny process-exec (require-all (regex #"/podcast-speech$") '
                  f'(require-not (literal {selector}))))')
    return rules


class Installed:
    def __init__(self, scratch, app):
        root = Path(os.environ.get('RUNNER_TEMP', '.')).resolve()
        self.scratch = Path(scratch).resolve()
        self.app = Path(app).resolve()
        self.stable = os.getenv('ACCEPTANCE_CHANNEL') == 'stable'
        channel = 'stable' if self.stable else 'reference'
        bundle = 'HateCut.app' if self.stable else BUNDLE
        self.bundle_id = 'com.hatecut.desktop' if self.stable else 'com.hatecut.reference'
        require(os.environ.get('GITHUB_ACTIONS') == 'true'
                and os.environ.get('GITHUB_REPOSITORY') == 'sherlockirene/HateCut'
                and os.environ.get('GITHUB_REPOSITORY_ID') == '1498136827'
                and self.scratch.parent == root and self.scratch.name.startswith(f'installed-{channel}.')
                and self.app == self.scratch/'Applications'/bundle,
                'expected exact disposable hosted test copy')
        self.home = self.scratch/'home'
        if os.environ.get('ACCEPTANCE_USE_HOSTED_HOME') == '1':
            self.home = Path.home().resolve()
            require(os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted'
                    and self.home == Path('/Users/runner'),
                    'the live update must share HOME with the disposable hosted GUI')
        self.mac = self.app/'Contents'/'MacOS'
        self.store = self.home/'Library'/'Application Support'/self.bundle_id/'components'
        self.audio = self.scratch/'acceptance.wav'
        self.audio16 = self.scratch/'acceptance16.wav'
        self.project = self.scratch/'Acceptance.podedit'
        self.record = self.scratch/'a-persistence.json'
        self.env = {'HOME': str(self.home), 'TMPDIR': str(self.scratch/'home'),
                    'PATH': '/usr/bin:/bin', 'LC_ALL': 'en_US.UTF-8'}

    def invoke(self, rules, program, *arguments, payload=None):
        return subprocess.check_output(
            ['/usr/bin/sandbox-exec', '-p', rules, program, *arguments],
            env=self.env, cwd=self.home, input=payload, timeout=420, text=True)

    def cli(self, rules, *arguments):
        data = json.loads(self.invoke(rules, self.mac/'podcastctl', *arguments))
        require(data.get('ok') is True, 'the released app CLI did not accept this operation')
        return data['result']

    def installed_models(self, rules):
        state = self.cli(rules, 'components', 'list')
        active = {x['id'] for x in state['models'] if x['installed']}
        permitted = ('referenceConsent' not in state if self.stable else state['referenceConsent']['accepted'] is True)
        require(active == MODEL_IDS and state['source'] == ROOT and permitted and not state['override'],
                'the released app did not expose five installed components on the correct channel')

    def infer(self, project, receipt, identity, rules):
        profiles = self.cli(rules, 'components', 'profiles')
        require(profiles['nativeReady'] is True and profiles['automatic'] and not profiles['python']['pinned'],
                'the installed client did not select its default native backend')
        def edit(*args):
            return self.cli(rules, '--project', project, *args)
        require(not project.exists(), 'test must run new inference rather than reading old transcript')
        edit('project', 'create')
        edit('asset', 'add', '--input', self.audio)
        edit('speech', 'prepare')
        [track] = edit('speech', 'run')
        for stage in ('transcription', 'alignment', 'punctuation'):
            require(track[stage]['done'] > 0 and track[stage]['failed'] == 0, f'real inference: {stage}')
        require(edit('document', 'read')['charCount'] > 0, 'real inference generated no text')
        require_worker(*identity)
        vad = self.store/receipt['vad']['name']
        request = json.dumps({'op': 'vad', 'audio': str(self.audio16)}) + '\n'
        spans = json.loads(self.invoke(rules, identity[1], 'vad', vad, payload=request))['spans']
        require(bool(spans) and all(0 <= row['startMs'] < row['endMs'] <= 27000 for row in spans),
                'real offline VAD did not detect valid speech spans')

    def seed(self):
        online = policy()
        require(not self.store.exists() and not self.record.exists(), 'A did not start in a clean HOME')
        state = self.cli(online, 'components', 'list')
        require(not any(x['installed'] for x in state['models']), 'A must start with no installed models')
        if self.stable:
            require(state['source'] == ROOT and 'referenceConsent' not in state,
                    'A must expose the stable anonymous model source, not reference consent')
        else:
            consent = state['referenceConsent']
            require(consent['configured'] is True and consent['accepted'] is False and not state['source'],
                    'A must start empty with explicit reference consent available')
            self.cli(online, 'components', 'accept-reference', '--id', consent['terms'])
        self.cli(online, 'components', 'setup')
        self.installed_models(online)
        receipt = component_receipt(self.store)
        identity = worker_location(self.store, receipt, self.mac)
        offline = policy(identity[1], True)
        source = self.app/'Contents'/'Resources'/'intro-demo'/'recording.flac'
        require(digest(source) == SOURCE_AUDIO_SHA, 'expected the public fictional speech fixture')
        self.invoke(offline, self.mac/'PodcastMedia'/'ffmpeg', '-v', 'error', '-i', source,
                    '-t', '27', '-c:a', 'pcm_s16le', self.audio)
        self.invoke(offline, self.mac/'PodcastMedia'/'ffmpeg', '-v', 'error', '-i', self.audio,
                    '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', self.audio16)
        self.infer(self.project, receipt, identity, offline)
        self.cli(offline, '--project', self.project, 'snapshot', 'create', '--text', NAME)
        self.record.write_text(json.dumps({'models': receipt, 'project': digest(self.project)}))
        print('Actual installed A initialized an empty HOME, anonymously installed all five '
              'components, then processed fictional speech offline and saved a project snapshot.')

    def verify(self):
        before = json.loads(self.record.read_text())
        receipt = component_receipt(self.store)
        require(receipt == before['models'], 'A/B changed the model or library files before reuse')
        require(digest(self.project) == before['project'], 'the update changed the previously saved project')
        identity = worker_location(self.store, receipt, self.mac)
        offline = policy(identity[1], True)
        self.installed_models(offline)
        saved = self.cli(offline, '--project', self.project, 'snapshot', 'list')
        require(NAME in json.dumps(saved) and digest(self.project) == before['project'],
                'B could not read A project and snapshot without changing them')
        self.infer(self.scratch/'B-inference.podedit', receipt, identity, offline)
        require(component_receipt(self.store) == before['models'],
                'offline B replaced an existing library/model file')
        print('Actual installed B read the same A project and reused the exact model/library '
              'inodes and bytes; new inference passed offline with only the B-bundled worker allowed.')


if __name__ == '__main__':
    try:
        op, scratch, app = sys.argv[1:]
        test = Installed(scratch, app)
        {'seed': test.seed, 'verify': test.verify}[op]()
    except (KeyError, ValueError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit(f'Reference persistence acceptance: {error}') from None
