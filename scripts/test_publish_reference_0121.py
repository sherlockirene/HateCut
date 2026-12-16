"""Verify this specific same-run no-signing recovery fails closed."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import publish_reference_0121 as repair


class PinnedRecovery(unittest.TestCase):
    def test_artifact_rejects_duplicate_expired_swapped_id_or_different_source(self):
        name = 'signature-arm64-2'
        ident, size, sha = repair.PINS[name]
        row = dict(id=ident, size_in_bytes=size, digest='sha256:'+sha, name=name, expired=False,
                   workflow_run=dict(id=repair.RUN, head_sha=repair.APP_SHA))
        self.assertEqual(repair.select_asset([row], name), row)
        for payload in [[], [row,row], [dict(row,expired=True)], [dict(row,id=ident+1)],
                        [dict(row,digest='sha256:'+'1'*64)], [dict(row,size_in_bytes=size+1)],
                        [dict(row,workflow_run=dict(id=repair.RUN,head_sha='1'*40))],
                        [dict(row,workflow_run=dict(id=repair.RUN-1,head_sha=repair.APP_SHA))]]:
            with self.assertRaises(ValueError):
                repair.select_asset(payload,name)

    def test_prior_job_must_have_original_attempt_and_completed_required_steps(self):
        job = dict(name='sign', id=12, run_id=repair.RUN, run_attempt=2, head_sha=repair.APP_SHA,
                   status='completed', conclusion='success', steps=[
                       dict(name='Sign only verified x64 bytes',conclusion='success')])
        self.assertEqual(repair.check_job([job], 'sign', 12, 2, ('Sign only verified x64',)),job)
        for mutation in [dict(run_attempt=1),dict(conclusion='failure'),dict(steps=[]),dict(id=13),
                         dict(run_id=repair.RUN-1),dict(head_sha='a'*40)]:
            with self.assertRaises(ValueError):
                repair.check_job([dict(job, **mutation)], 'sign', 12, 2, ('Sign only verified x64',))

    def test_no_release_draft_if_original_signatures_or_archives_cannot_be_verified(self):
        import os
        with TemporaryDirectory() as d, patch.dict(os.environ,RUNNER_TEMP=d), \
                patch.object(repair,'source',return_value=repair.APP_SHA), \
                patch.object(repair.release,'releases',return_value=[]), \
                patch.object(repair.release,'check_catalogs'), \
                patch.object(repair.release,'assemble',side_effect=ValueError('wrong original archive')) as assemble, \
                patch.object(repair.release,'upload_complete_draft') as upload:
            with self.assertRaisesRegex(ValueError,'wrong original archive'):
                repair.main()
            self.assertEqual(assemble.call_args.kwargs,
                             dict(signed_artifact=repair.pinned_asset, restore_build=repair.restore))
            upload.assert_not_called()

    def test_restore_refuses_to_change_application_version_or_source(self):
        with patch.object(repair,'pinned_asset') as download:
            for v, sha in [('0.1.22',repair.APP_SHA),(repair.VERSION,'f'*40)]:
                with self.assertRaises(ValueError):
                    repair.restore(v,'arm64',sha,Path('.'))
            download.assert_not_called()


if __name__ == '__main__':
    unittest.main()
