"""Local gates only: no real publication, credentials, runner or model downloads."""
import base64
import io
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import ci_arm_release as package
import ci_public_macos as ci
import release_catalog as catalog

SHA = 'b' * 40
REPO = 'example/cut'
GROUP = 'speech'


class PublicCatalog(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, GITHUB_REPOSITORY=REPO, HATECUT_COMPONENT_REPOSITORY=REPO,
            HATECUT_PUBLIC_CATALOG='1', HATECUT_PUBLIC_COMPONENT_RELEASES_APPROVED='true',
            HATECUT_COMPONENT_TAG_ARM64='v2.0.0-components-arm64',
            HATECUT_COMPONENT_TAG_X64='v2.0.0-components-x64',
            HATECUT_COMPONENT_ALIGN_TAG='v2.0.0-components-common')
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_reviewed_catalog_loads_and_only_arm_checks_it_in_stable_builds(self):
        import neutral_speech
        import public_coreml_catalog as coreml
        lock, body = coreml.load_reviewed()
        self.assertEqual(coreml.sha(body), lock["manifestSha256"])
        with patch.dict(os.environ, HATECUT_RELEASE_CHANNEL='public',
                        HATECUT_COMPONENT_DEPENDENCY_PREFIX=catalog.PRODUCTION_PREFIX,
                        HATECUT_ENABLE_COREML_ASR='1'), \
                patch.object(neutral_speech, 'validate_catalog'), \
                patch.object(coreml, 'require_signed_public') as check:
            catalog.production_dependencies('x64', 'sherlockirene/HateCut', b'fixture')
            check.assert_not_called()
            catalog.production_dependencies('arm64', 'sherlockirene/HateCut', b'fixture')
            check.assert_called_once_with(b'fixture')

    def test_missing_license_approval_tag_or_separate_key_is_closed(self):
        fixture = b'-----BEGIN PUBLIC KEY-----\n' + b'x'*100 + b'\n-----END PUBLIC KEY-----\n'
        with patch.dict(os.environ, HATECUT_COMPONENT_PUBLIC_KEY_B64=base64.b64encode(fixture).decode()):
            self.assertEqual(catalog.config()[0]['x64'], 'v2.0.0-components-x64')
            for bad in [dict(HATECUT_COMPONENT_TAG_ARM64='v2.0.0'),
                        dict(HATECUT_COMPONENT_ALIGN_TAG='wrong'),
                        dict(HATECUT_COMPONENT_REPOSITORY='another/repository'),
                        dict(HATECUT_COMPONENT_PUBLIC_KEY_B64=''),
                        dict(HATECUT_PUBLIC_COMPONENT_RELEASES_APPROVED='')]:
                with patch.dict(os.environ, bad), self.assertRaises(ValueError):
                    catalog.config()

    def test_dependencies_require_canonical_signed_reference_namespace(self):
        fixture = b'-----BEGIN PUBLIC KEY-----\n' + b'x'*100 + b'\n-----END PUBLIC KEY-----\n'
        with patch.dict(os.environ,GITHUB_REPOSITORY='sherlockirene/HateCut',
            HATECUT_COMPONENT_REPOSITORY='sherlockirene/HateCut',
            HATECUT_RELEASE_CHANNEL='reference',HATECUT_REFERENCE_COMPONENTS_APPROVED='true',
            HATECUT_COMPONENT_TAG_ARM64='dependencies',HATECUT_COMPONENT_TAG_X64='dependencies',
            HATECUT_COMPONENT_ALIGN_TAG='dependencies',
            HATECUT_COMPONENT_DEPENDENCY_PREFIX=catalog.DEPENDENCY_PREFIX,
            HATECUT_COMPONENT_PUBLIC_KEY_B64=base64.b64encode(fixture).decode()):
            self.assertEqual(catalog.config()[1],'dependencies')
            with patch.object(catalog,'reference_dependencies') as check:
                catalog.main('arm64')
                check.assert_called_once_with('arm64','sherlockirene/HateCut',fixture,None)
            for bad in [dict(HATECUT_RELEASE_CHANNEL='public'),
                        dict(HATECUT_COMPONENT_ALIGN_TAG='different'),
                        dict(HATECUT_COMPONENT_DEPENDENCY_PREFIX=''),
                        dict(HATECUT_COMPONENT_DEPENDENCY_PREFIX='another-prefix')]:
                with patch.dict(os.environ,bad), self.assertRaises(ValueError):
                    catalog.config()

    def test_official_stable_dependency_namespace_never_dispatches_reference_preflight(self):
        fixture = b'-----BEGIN PUBLIC KEY-----\n' + b'x'*100 + b'\n-----END PUBLIC KEY-----\n'
        with patch.dict(os.environ, GITHUB_REPOSITORY='sherlockirene/HateCut',
            HATECUT_COMPONENT_REPOSITORY='sherlockirene/HateCut', HATECUT_RELEASE_CHANNEL='public',
            HATECUT_COMPONENT_TAG_ARM64='dependencies', HATECUT_COMPONENT_TAG_X64='dependencies',
            HATECUT_COMPONENT_ALIGN_TAG='dependencies',
            HATECUT_COMPONENT_DEPENDENCY_PREFIX=catalog.PRODUCTION_PREFIX,
            HATECUT_COMPONENT_PUBLIC_KEY_B64=base64.b64encode(fixture).decode()):
            with patch.object(catalog, 'production_dependencies') as check, \
                    patch.object(catalog, 'reference_dependencies') as rejected:
                catalog.main('x64')
                check.assert_called_once_with('x64','sherlockirene/HateCut',fixture,None)
                rejected.assert_not_called()
            with patch.dict(os.environ, HATECUT_COMPONENT_DEPENDENCY_PREFIX=catalog.DEPENDENCY_PREFIX), \
                    self.assertRaises(ValueError):
                catalog.config()

    def test_direct_reference_fallback_cannot_authorize_a_stable_catalog(self):
        with patch.dict(os.environ, HATECUT_RELEASE_CHANNEL='public'):
            with self.assertRaisesRegex(ValueError,'exact approved public reference catalog'):
                catalog.reviewed_reference('arm64','sherlockirene/HateCut','v0.1.1-components-arm64',
                    'v0.1.0-components-common',b'fixture')

    def test_direct_public_asset_head_keeps_exact_size_and_no_credential_environment(self):
        with patch.object(subprocess,'check_output',return_value=b'200 146747530') as request:
            catalog.asset_head('https://github.com/example/cut/releases/download/common/file.gz',146747530)
            self.assertEqual(request.call_args.kwargs['env'],{'PATH':'/usr/bin:/bin'})
        with patch.object(subprocess,'check_output',return_value=b'200 146747529'):
            with self.assertRaisesRegex(ValueError,'direct public alignment asset size'):
                catalog.asset_head('https://github.com/example/cut/releases/download/common/file.gz',146747530)

    def test_model_tag_must_be_public_non_app_release(self):
        tag = 'v2.0.0-components-x64'
        mock = dict(tag_name=tag, prerelease=True, draft=False, assets=[dict(
            name="speech.json", size=22, digest="sha256:"+"a"*64, state="uploaded")])
        for change in [{'prerelease':False}, {'draft':True}, {'tag_name':'v2.0.0'}, {'assets':mock['assets']*2}]:
            with patch.object(catalog, 'get', return_value=json.dumps(dict(mock, **change)).encode()):
                with self.assertRaises(ValueError):
                    catalog.assets(REPO, tag)
        with patch.object(catalog, 'get', side_effect=subprocess.CalledProcessError(22, 'curl')):
            with self.assertRaises(subprocess.CalledProcessError):
                catalog.assets(REPO, tag)

    def test_dual_arch_signed_manifest_and_missing_common_alignment(self):
        rows = [dict(name=n, size=1245151 if n=='vad.onnx' else 7, packed=3,
                     sha256=catalog.UPSTREAM.get(n, 'a'*64)) for n in catalog.GROUPS[GROUP]]
        body = json.dumps(dict(arch='x86_64', id=GROUP, version='2.0.0', files=rows, purpose='production')).encode()
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            pem, pub, doc, file = [root/name for name in ('fixture.key','fixture.pem','test.json','test.sig')]
            subprocess.run(['/usr/bin/openssl', 'genrsa', '-out', pem, '2048'], check=True, stderr=subprocess.DEVNULL)
            subprocess.run(['/usr/bin/openssl', 'rsa', '-in', pem, '-pubout','-out', pub], check=True, stderr=subprocess.DEVNULL)
            doc.write_bytes(body)
            subprocess.run(['/usr/bin/openssl', 'dgst', '-sha256', '-sign', pem, '-out', file, doc], check=True)
            sig = file.read_bytes()

            def meta(d, s):
                return {f'{GROUP}.json'+ext: {'size':len(data), 'digest':'sha256:'+package.sha(data)}
                        for ext,data in (('',d), ('.sig',s))}

            with patch.object(catalog, 'get', side_effect=[body,sig]):
                self.assertEqual(catalog.signed(REPO, 'tag', 'x64', GROUP, meta(body,sig), pub.read_bytes()), rows)
            reference = json.dumps(dict(arch='x86_64', id=GROUP, version='2.0.0',
                                        files=rows, purpose='reference-only')).encode()
            doc.write_bytes(reference)
            subprocess.run(['/usr/bin/openssl', 'dgst', '-sha256', '-sign', pem, '-out', file, doc], check=True)
            ref_sig = file.read_bytes()
            with patch.object(catalog, 'get', side_effect=[reference,ref_sig]):
                with self.assertRaisesRegex(ValueError, 'reference-only'):
                    catalog.signed(REPO, 'tag', 'x64', GROUP, meta(reference,ref_sig), pub.read_bytes())
            with patch.object(catalog, 'get', side_effect=[body,sig]):
                with self.assertRaises(ValueError):
                    catalog.signed(REPO, 'tag','arm64', GROUP, meta(body,sig), pub.read_bytes())
            modified = body.replace(b'"size": 7', b'"size": 8', 1)
            with patch.object(catalog, 'get', side_effect=[modified,sig]):
                with self.assertRaises(subprocess.CalledProcessError):
                    catalog.signed(REPO, 'tag','x64', GROUP, meta(modified,sig), pub.read_bytes())
        runtime = {'speech-'+name+'.gz':{'size':3} for name in catalog.GROUPS[GROUP][:3]}
        with self.assertRaisesRegex(ValueError, 'align.onnx'):
            catalog.payloads(GROUP, rows, runtime, {})
        catalog.payloads(GROUP, rows, runtime, {'speech-align.onnx.gz':{'size':3}})


class PublicRelease(unittest.TestCase):
    def test_one_draft_promoted_only_after_both_platforms_upload(self):
        version = json.loads(Path('package.json').read_text())['version']
        exe = f'HateCut_{version}_x64-setup.exe'
        files = {name:b'fixture' for name in (
            package.MEDIA, package.BUILD, 'build-media-windows.sh', 'SHA256SUMS.txt', exe, exe+'.sig',
            *(ci.release_dmg(version, a) for a in ci.ARCHES),
            *(f'podcast-update-{version}-{a}.zip' for a in ci.ARCHES))}
        calls, assets = [], []
        release = dict(id=7, assets=assets)

        def github(path, method='GET', payload=None):
            if method == 'POST':
                self.assertEqual(path, '/releases')
                self.assertTrue(payload['draft'])
                self.assertEqual(payload['tag_name'], 'v'+version)
                self.assertIn('Windows', payload['name'])
                self.assertIn('Apple Silicon', payload['name'])
            elif method == 'PATCH':
                self.assertEqual(path, '/releases/7')
                self.assertEqual({a['name'] for a in assets}, set(files))
                self.assertEqual(payload, dict(draft=False, prerelease=False, make_latest='true'))
            else:
                self.assertIn(path, ('/releases/7', '/releases/latest'))
                return release
            calls.append(method)
            release.update(payload)
            return release

        def upload(args, check):
            self.assertEqual(args[:4], ['gh', 'release', 'upload', 'v'+version])
            path = Path(args[-1])
            data = path.read_bytes()
            assets.append(dict(name=path.name, state='uploaded', size=len(data),
                               digest='sha256:'+package.sha(data)))

        with TemporaryDirectory() as tmp, patch.object(package, 'gh', side_effect=github), \
                patch.object(ci, 'releases', return_value=[]), patch.object(ci, 'check_catalogs'), \
                patch.object(ci.channel, 'repository', return_value=REPO), \
                patch.object(subprocess, 'run', side_effect=upload):
            ci.upload_complete_draft(version, SHA, Path(tmp), files, source_check=lambda _: SHA)
        self.assertEqual(calls, ['POST', 'PATCH'])

    def test_windows_and_mac_share_one_signed_release(self):
        from ci_sign import test_sign
        version = '0.1.33'
        name = 'HateCut_0.1.33_x64-setup.exe'
        body = b'MZsynthetic test installer'
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            path = folder/name
            path.write_bytes(body)
            sig, key = test_sign(path, version, local=True)
            with patch.object(package.channel, 'verification_key', return_value=key):
                package.verify_signature(path, version, sig, arch='windows')
                for wrong in ('x64', 'arm64'):
                    with self.assertRaises(subprocess.CalledProcessError):
                        package.verify_signature(path, version, sig, arch=wrong)
                path.write_bytes(body+b'changed')
                with self.assertRaises(subprocess.CalledProcessError):
                    package.verify_signature(path, version, sig, arch='windows')

            def restore(v, arch, commit, directory):
                archive = directory/f'{arch}.app.tar.gz'
                archive.write_bytes(arch.encode())
                return archive, b'dmg', b'media', b'mac recipe'

            def get(kind, arch, names):
                return {n: (sig.encode() if kind == 'signature' else
                            body if arch == 'windows' else arch.encode()) for n in names}

            with patch.object(package, 'verify_signature') as verify:
                files = ci.assemble(version, SHA, folder, get, restore_build=restore)
                self.assertEqual(verify.call_count, 3)
                self.assertEqual(files[name], body)
                self.assertEqual(files[name+'.sig'], sig.encode())
                self.assertIn('build-media-windows.sh', files)
                self.assertIn('podcast-update-0.1.33-x64.zip', files)
                for n, data in files.items():
                    if n != 'SHA256SUMS.txt':
                        self.assertIn(f'{package.sha(data)}  {n}\n'.encode(), files['SHA256SUMS.txt'])
                with patch.object(package, 'gh') as gh:
                    for missing in (name, name+'.sig', 'build-media-windows.sh'):
                        with self.assertRaises(ValueError):
                            ci.upload_complete_draft(version, SHA, folder,
                                {n:data for n,data in files.items() if n != missing})
                    gh.assert_not_called()
                with patch.object(ci.channel, 'reference', return_value=True):
                    reference = ci.assemble(version, SHA, folder, get, restore_build=restore)
                    self.assertNotIn(name, reference)
                    self.assertNotIn('build-media-windows.sh', reference)

    def test_windows_inventory_matches_the_release_commit(self):
        name = 'HateCut_0.1.33_x64-setup.exe'
        body = b'MZinstaller'
        info = dict(name=name, version='0.1.33', commit=SHA, sha256=package.sha(body),
                    bytes=len(body), platform='windows', arch='x64', channel='unsigned-test')
        with patch.object(package, 'MEDIA_SHA', package.sha(b'source')):
            def read(**changes):
                files = {name:body, package.MEDIA:b'source',
                         'build-media-windows.sh':Path('scripts/build-media-windows.sh').read_bytes(),
                         'windows-release.json':json.dumps(dict(info, **changes)).encode()}
                with patch.object(ci, 'artifact', return_value=files):
                    return ci.windows_installer('0.1.33', SHA)
            self.assertEqual(read(), body)
            for wrong in (dict(commit='0'*40), dict(arch='arm64'), dict(version='0.1.32'),
                          dict(sha256='b'*64), dict(bytes=1)):
                with self.assertRaises(ValueError):
                    read(**wrong)

    def test_only_complete_catalog_can_enter_publisher(self):
        with patch.object(ci,'context',return_value='0.1.17'), patch.object(ci,'exact_commit',return_value=SHA), \
                patch.object(ci,'releases',return_value=[]), patch.object(ci,'check_catalogs',side_effect=ValueError('missing catalog')), \
                patch.object(ci,'upload_complete_draft') as publish:
            with self.assertRaisesRegex(ValueError, 'missing catalog'):
                ci.run('publish')
            publish.assert_not_called()

    def test_incomplete_architecture_set_cannot_create_a_draft(self):
        with patch.object(package, 'gh') as gh, TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError, 'complete two-architecture asset set'):
                ci.upload_complete_draft('0.1.17', SHA, Path(tmp), {
                    'podcast-desktop-0.1.17-arm64.dmg': b'unsigned test',
                })
            gh.assert_not_called()

    def test_reference_track_isolated_and_never_upgrades_stable_tags(self):
        with patch.dict(os.environ, HATECUT_RELEASE_CHANNEL='reference'):
            self.assertEqual(ci.app_tag('0.1.18'), 'v0.1.18-reference')
            self.assertEqual(ci.identity()[1], 'com.hatecut.reference')
            ci.fresh('0.1.18', [dict(tag_name='v9.1.0'), dict(tag_name='v0.1.17-reference')])
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                ci.fresh('0.1.18', [dict(tag_name='v0.1.18-reference')])
        with patch.dict(os.environ, HATECUT_RELEASE_CHANNEL='public'):
            ci.fresh('0.1.18', [dict(tag_name='v99.1.0-reference')])
            self.assertEqual(ci.app_tag('0.1.18'), 'v0.1.18')
            self.assertEqual(ci.identity()[1], 'com.hatecut.desktop')

    def test_recovery_requires_exact_origin_and_independently_approved_attempts(self):
        origin = dict(head_sha=ci.channel.RECOVERY_COMMIT, head_branch=ci.channel.RECOVERY_RELEASE,
                      event='push', path=ci.WORKFLOW, head_repository=dict(id=1498136827), status='completed')
        ref = dict(object=dict(type='commit', sha=ci.channel.RECOVERY_COMMIT))
        def source_job(arch, attempt):
            return dict(jobs=[dict(name=f'Build credential-free {arch} DMG', conclusion='success',
                status='completed', run_attempt=attempt, run_id=int(ci.channel.RECOVERY_RUN),
                head_sha=ci.channel.RECOVERY_COMMIT,
                steps=[dict(name='Verify unsigned artifact inventory', conclusion='success')])])
        arm, intel = source_job('arm64', 1), source_job('x64', 2)
        with patch.object(package, 'gh', side_effect=[origin,ref,arm,intel]):
            self.assertEqual(ci.recovery_source(1498136827), ci.channel.RECOVERY_COMMIT)
        for field, value in [('head_sha','f'*40),('run_id',1),('run_attempt',1),('conclusion','failure')]:
            bad = source_job('x64', 2)
            bad['jobs'][0][field] = value
            with patch.object(package, 'gh', side_effect=[origin,ref,arm,bad]), self.assertRaises(ValueError):
                ci.recovery_source(1498136827)

    def test_arm_reuses_only_a_successful_original_same_run_attempt(self):
        rows = [dict(name='release-dmg-x64-2',expired=False),
                dict(name='release-dmg-arm64-1',expired=False)]
        original = dict(name='Build credential-free arm64 DMG',run_id=202,run_attempt=1,head_sha=SHA,
                        conclusion='success',status='completed',
                        steps=[dict(name='Verify unsigned artifact inventory',conclusion='success')])
        with patch.object(package,'gh',return_value={'jobs':[original]}) as github:
            self.assertEqual(ci.passed_artifact_attempt('release-dmg','arm64',rows,'202','2',SHA),'1')
            self.assertIn('/attempts/1/jobs',github.call_args.args[0])
        for field,value in [('head_sha','f'*40),('run_id',1),('run_attempt',2),('conclusion','failure')]:
            with patch.object(package,'gh',return_value={'jobs':[dict(original,**{field:value})]}):
                with self.assertRaises(ValueError):
                    ci.passed_artifact_attempt('release-dmg','arm64',rows,'202','2',SHA)

    def test_reject_foreign_or_modified_actions_container(self):
        with io.BytesIO() as out:
            with ZipFile(out,'w') as z:
                z.writestr('x64.app.tar.gz',b'fixture')
            blob = out.getvalue()
        meta=dict(name='unsigned-x64-1', expired=False, size_in_bytes=len(blob), id=171,
                  workflow_run=dict(id=202,head_sha=SHA),digest='sha256:'+package.sha(blob))
        with patch.dict(os.environ,GITHUB_RUN_ATTEMPT='1',GITHUB_RUN_ID='202',GITHUB_SHA=SHA):
            for bad in [dict(workflow_run=dict(id=999,head_sha=SHA)), dict(digest='sha256:'+'0'*64),
                        dict(name='unsigned-arm64-1'),dict(expired=True)]:
                with patch.object(package,'gh',side_effect=[dict(artifacts=[dict(meta, **bad)]),blob]):
                    with self.assertRaises(ValueError):
                        ci.artifact('unsigned','x64',('x64.app.tar.gz',))
            with patch.object(package,'gh',side_effect=[dict(artifacts=[meta]),blob]):
                self.assertEqual(ci.artifact('unsigned','x64',('x64.app.tar.gz',)),{'x64.app.tar.gz':b'fixture'})

    def test_same_signer_preserves_system_version_and_arch_contract(self):
        from ci_sign import test_sign
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for arch in ci.ARCHES:
                path = root/f'{arch}.app.tar.gz'
                path.write_bytes(b'synthetic fixture update '+arch.encode())
                version = '0.1.17'
                sig, key = test_sign(path, version, local=True)
                with patch.object(package.channel, 'verification_key',return_value=key):
                    package.verify_signature(path, version, sig, arch=arch)
                    with self.assertRaises(subprocess.CalledProcessError):
                        package.verify_signature(path, version, sig, arch=('x64' if arch=='arm64' else 'arm64'))
                    with self.assertRaises(subprocess.CalledProcessError):
                        package.verify_signature(path, '0.1.18', sig, arch=arch)
                    data = package.signed_zip(path,sig,arch)
                    member=f'update-{arch}/{arch}.app.tar.gz'
                    self.assertEqual(package.zip_members(data,{member,member+'.sig'})[member],path.read_bytes())
                    path.write_bytes(b'corrupted')
                    with self.assertRaises(subprocess.CalledProcessError):
                        package.verify_signature(path, version, sig, arch=arch)

    def test_release_gate_preserves_owner_and_permits_only_bot_reruns(self):
        gate = Path('.github/workflows/macos-public.yml').read_text().split('  gate:', 1)[1].split('runs-on:', 1)[0]
        self.assertIn("github.actor == github.repository_owner &&", gate)
        self.assertIn("(github.triggering_actor == github.repository_owner || "
                      "(github.run_attempt > 1 && github.triggering_actor == 'github-actions[bot]'))", gate)
        self.assertIn("vars.HATECUT_PUBLIC_RELEASE_ENABLED == 'true'", gate)

    def test_verified_recovery_is_not_skipped_merely_because_build_was_not_requested(self):
        workflow = Path('.github/workflows/macos-public.yml').read_text()
        _, after = workflow.split('\n  sign:\n')
        signing, publish = after.split('\n  publish:\n')
        self.assertIn("always() && !cancelled() && needs.verify.result == 'success'", signing)
        self.assertIn("always() && !cancelled() && needs.sign.result == 'success'", publish)

    def test_only_protected_signer_and_promotion_have_extra_permissions(self):
        workflow = Path('.github/workflows/macos-public.yml').read_text()
        before, tail = workflow.split('\n  sign:\n')
        signer, publisher = tail.split('\n  publish:\n')
        self.assertIn("tags:", before)
        self.assertIn("macos-15-intel", before)
        self.assertIn("HATECUT_PUBLIC_RELEASE_ENABLED == 'true'", before)
        self.assertIn("public-release-signing", signer)
        self.assertIn("sparse-checkout: scripts/ci_sign.py", signer)
        self.assertNotIn("secrets.", before+publisher)
        self.assertNotIn("contents: write", before+signer)
        self.assertIn("contents: write", publisher)
        self.assertNotIn("--clobber", workflow)


if __name__ == '__main__':
    unittest.main()
