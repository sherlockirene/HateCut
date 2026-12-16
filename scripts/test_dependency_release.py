"""The one dependency release is append-only, even on recovery."""
import os
import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory

import dependency_release as pub

SHA = 'a'*40


def row(name, data):
    return dict(name=name,size=len(data),digest='sha256:'+pub.github.sha(data),
                state='uploaded',id=42)


class DependencyPublisher(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        env = patch.dict(os.environ,GITHUB_ACTIONS='true',GITHUB_REPOSITORY=pub.REPO,
                         GITHUB_REPOSITORY_ID=str(pub.REPO_ID),RUNNER_TEMP=root.name)
        env.start()
        self.addCleanup(env.stop)
        self.release = dict(id=1,tag_name='dependencies',html_url='fixture',prerelease=True,
                            name=pub.TITLE,draft=False,assets=[row('already.gz',b'old')])

    def test_different_bytes_at_existing_name_fail_before_any_write(self):
        with patch.object(pub.github,'gh', side_effect=[[[self.release]],self.release]) as gh, \
                patch.object(pub.subprocess,'run') as cli:
            with self.assertRaisesRegex(ValueError,'immutable'):
                pub.publish(SHA,{'already.gz':b'replacement'},lambda:None)
            self.assertEqual(gh.call_count,2)
            cli.assert_not_called()

    def test_new_version_appends_and_unchanged_names_stay_put(self):
        contents = {'already.gz':b'old', 'new.gz':b'fresh'}
        newer = dict(self.release,assets=[*self.release['assets'],row('new.gz',b'fresh')])
        with patch.object(pub.github,'gh', side_effect=[[[self.release]],self.release,newer]), \
                patch.object(pub.subprocess,'run') as cli:
            pub.publish(SHA,contents,lambda:None)
            cli.assert_called_once()
            command=cli.call_args.args[0]
            self.assertNotIn('--clobber',command)
            self.assertEqual(Path(command[-1]).name,'new.gz')

    def test_cannot_overwrite_concurrent_release_inventory(self):
        newer = dict(self.release,assets=[row('new.gz',b'fresh')])
        with patch.object(pub.github,'gh', side_effect=[[[self.release]],self.release,newer]), \
                patch.object(pub.subprocess,'run'):
            with self.assertRaisesRegex(ValueError,'preserve every'):
                pub.publish(SHA,{'new.gz':b'fresh'},lambda:None)


if __name__ == '__main__':
    unittest.main()
