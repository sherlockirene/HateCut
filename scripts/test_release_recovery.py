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
