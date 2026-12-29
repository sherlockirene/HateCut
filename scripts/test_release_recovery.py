"""Offline checks for the stable release path. No release credentials."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ci_public_macos as ci
import ci_sign
import recover_release as recover


class Recovery(unittest.TestCase):
    def test_only_original_signed_run(self):
        sha = 'b'*40
        run = dict(head_sha=sha, head_branch='v1.2.3', status='completed', event='push',
                   path=ci.WORKFLOW, actor={'login':'sherlockirene'}, run_attempt=5, id=123,
                   head_repository={'id':1498136827})
        jobs = [dict(name=n, conclusion='success', head_sha=sha, run_id=123,
                     status='completed', run_attempt=1) for n in recover.REQUIRED]
        recover.validate(run, jobs, '1.2.3', sha, 123, 1)
        for bad in [dict(status='queued'), dict(head_sha='c'*40), dict(head_branch='v1.2.4'),
                    dict(actor={'login':'other'}), dict(event='workflow_dispatch'), dict(id=100)]:
            with self.assertRaises(ValueError):
                recover.validate(dict(run, **bad), jobs, '1.2.3', sha, 123, 1)
        for bad in [dict(conclusion='skipped'), dict(run_attempt=2), dict(head_sha='d'*40)]:
            with self.assertRaises(ValueError):
                recover.validate(run, [*jobs[:-1], dict(jobs[-1], **bad)], '1.2.3', sha, 123, 1)
        with self.assertRaises(ValueError):
            recover.validate(run, jobs[:-1], '1.2.3', sha, 123, 1)

    def test_only_matching_draft_may_resume(self):
        files = {'a': b'abc', 'b': b'def'}
        asset = dict(name='a', state='uploaded', size=3, digest='sha256:'+ci.package.sha(files['a']))
        draft = dict(tag_name='v1.2.3', id=7, draft=True, prerelease=False, body='notes',
                     name='release', assets=[asset])
        self.assertEqual(ci.resume_assets(draft,'v1.2.3','release','notes',files), {'a': b'abc'})
        for bad in [dict(draft=False),dict(body='changed'),dict(prerelease=True),
                    dict(assets=[dict(asset,name='unknown')]),dict(assets=[dict(asset,digest='wrong')])]:
            with self.assertRaises(ValueError):
                ci.resume_assets(dict(draft, **bad),'v1.2.3','release','notes',files)

    @patch.dict("os.environ", GITHUB_REPOSITORY="sherlockirene/HateCut")
    def test_resume_uploads_only_missing_file(self):
        version = json.loads(Path('package.json').read_text())['version']
        tag = 'v'+version
        exe = ci.archive_name('windows',version)
        files = {n:b"fixture" for n in (exe,exe+'.sig',ci.WINDOWS_BUILD,ci.package.MEDIA,ci.package.BUILD,
                 'SHA256SUMS.txt',*(ci.release_dmg(version,a) for a in ci.ARCHES),
                 *(f'podcast-update-{version}-{a}.zip' for a in ci.ARCHES))}
        def asset(name):
            return dict(name=name, size=7, state='uploaded',digest='sha256:'+ci.package.sha(files[name]))
        draft = dict(id=42, tag_name=tag, draft=True, prerelease=False,
                     name=f'HateCut {version}（macOS Intel / Apple Silicon / Windows x64）',
                     body='\n'.join('- '+line for line in json.loads(Path('scripts/release-notes.json').read_text())[version]),
                     assets=[asset(n) for n in files if n!=exe])
        def upload(args,check):
            self.assertEqual(Path(args[-1]).name,exe)
            draft['assets'].append(asset(exe))
        def api(path,method='GET',payload=None):
            self.assertIn(method,('GET','PATCH'))
            if method=='PATCH':
                self.assertEqual(len(draft['assets']),10)
                draft.update(payload)
            return draft
        with tempfile.TemporaryDirectory() as d, patch.object(ci,'releases',return_value=[draft]), \
                patch.object(ci.package,'gh',side_effect=api), patch.object(ci,'check_catalogs'), \
                patch.object(ci.subprocess,'run',side_effect=upload) as uploads:
            ci.upload_complete_draft(version,'abc',Path(d),files,source_check=lambda _: 'abc',resume=True)
            self.assertEqual(uploads.call_count,1)

    def test_native_archive_bound_to_dmg(self):
        manifest = {'sha256':ci.package.sha(b'image'), 'updateSha256':ci.package.sha(b'update')}
        ci.check_pair(manifest,b'image',b'update')
        for dmg, update in [(b'changed', b'update'), (b'image', b'bad')]:
            with self.assertRaises(ValueError):
                ci.check_pair(manifest,dmg,update)

    def test_linux_signer_and_native_boundaries(self):
        workflow = Path('.github/workflows/macos-public.yml').read_text()
        self.assertEqual(workflow.count('runner: macos-'),2)
        self.assertNotIn('runs-on: macos-',workflow)
        self.assertIn('ci_public_macos.py prepare',workflow)
        self.assertNotIn('retention-days: 1\n',workflow)
        self.assertIn('sha512-'+ci_sign.LINUX_SHA,Path('pnpm-lock.yaml').read_text())

    def test_signer_reuses_only_verified_package(self):
        import io
        import tarfile
        import hashlib
        import base64
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf,mode='w:gz') as tar:
            info = tarfile.TarInfo(f'package/cli.{ci_sign.NATIVE}.node')
            info.size = 3
            tar.addfile(info,io.BytesIO(b'cli'))
        blob = buf.getvalue()
        digest = base64.b64encode(hashlib.sha512(blob).digest()).decode()
        with tempfile.TemporaryDirectory() as d, patch.object(ci_sign,'INTEGRITY',digest), \
                patch.object(ci_sign.subprocess,'check_output',return_value=blob) as get:
            cache = Path(d)/'verified.tgz'
            for name in ('first','second'):
                folder = Path(d)/name
                folder.mkdir()
                ci_sign.install_cli(folder, cache)
                self.assertEqual((folder/'cli.node').read_bytes(),b'cli')
            self.assertEqual(get.call_count,1)
            cache.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                ci_sign.install_cli(folder, cache)

    def test_public_update_layout_and_digest(self):
        import verify_public_updates as checks
        tag = 'v1.2.3'
        data = b'fixture'
        name = 'podcast-update-1.2.3-arm64.zip'
        row = dict(name=name, state='uploaded', size=len(data), digest='sha256:'+ci.package.sha(data),
                   browser_download_url=f'https://github.com/sherlockirene/HateCut/releases/download/{tag}/{name}')
        with patch.object(checks,'download',return_value=data):
            self.assertEqual(checks.fetch(row, tag, name), data)
            for key, value in [('size', 1), ('digest', 'wrong'), ('browser_download_url', 'https://example.org')]:
                with self.assertRaises(ValueError):
                    checks.fetch(dict(row, **{key:value}), tag, name)
        with tempfile.TemporaryDirectory() as d:
            archive = Path(d)/'arm64.app.tar.gz'
            archive.write_bytes(data)
            blob = ci.package.signed_zip(archive,'test','arm64')
            self.assertEqual(checks.unpack(blob,'arm64'),(data,'test'))
            with self.assertRaises(ValueError):
                checks.unpack(blob,'x64')
