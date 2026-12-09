"""Exercise local updates without running Stash or a translation provider."""
import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('update_local_plugins', Path(__file__).resolve().parents[1] / 'scripts/update_local_plugins.py')
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)


class LocalUpdateTest(unittest.TestCase):
    def setUp(self):
        self.output = contextlib.redirect_stdout(io.StringIO())
        self.output.__enter__()
        self.addCleanup(self.output.__exit__, None, None, None)
        self.expected = {'example': '1.2.3'}
        self.index = {'example': {'version': '1.2.3-new'}}
        self.plugin = {'id': 'example', 'name': 'Example', 'version': '1.2.3', 'enabled': False}
        self.package = {'package_id': 'example', 'version': '1.2.3-old', 'sourceURL': updater.SOURCE_URL}
        self.calls = []

    def request(self, query, variables=None):
        self.calls.append((query, variables))
        if query == updater.PLUGINS:
            return {'plugins': [dict(self.plugin)]}
        if query == updater.PACKAGES:
            return {'installedPackages': [dict(self.package)]}
        if query == updater.RELOAD:
            return {'reloadPlugins': True}
        if query == updater.UPDATE:
            self.assertEqual(variables, {'packages': [{'id': 'example', 'sourceURL': updater.SOURCE_URL}]})
            return {'updatePackages': 'job-1'}
        if query == updater.JOB:
            self.package['version'] = self.index['example']['version']
            return {'findJob': {'status': 'FINISHED', 'error': None}}
        self.fail('Unexpected operation: ' + query)

    def test_development_reload_preserves_disabled_state(self):
        updater.update_dev(self.request, self.expected)
        self.assertEqual([query for query, _ in self.calls], [updater.PLUGINS, updater.RELOAD, updater.PLUGINS])
        self.assertFalse(self.plugin['enabled'])

    def test_acceptance_updates_only_selected_installed_local_packages(self):
        updater.update_accept(self.request, {**self.expected, 'not-installed': '0.1.0'}, self.index, 5)
        self.assertEqual(self.package['version'], '1.2.3-new')
        self.assertFalse(self.plugin['enabled'])
        self.assertEqual(sum(query == updater.UPDATE for query, _ in self.calls), 1)

    def test_unchanged_packages_are_not_downloaded_again(self):
        self.package['version'] = '1.2.3-new'
        updater.update_accept(self.request, self.expected, self.index, 5)
        self.assertNotIn(updater.UPDATE, [query for query, _ in self.calls])
        self.assertIn(updater.RELOAD, [query for query, _ in self.calls])

    def test_another_source_is_rejected_before_mutation(self):
        self.package['sourceURL'] = 'https://another-source.invalid/index.yml'
        with self.assertRaisesRegex(updater.UpdateError, 'another source'):
            updater.update_accept(self.request, self.expected, self.index, 5)
        self.assertEqual([query for query, _ in self.calls], [updater.PLUGINS, updater.PACKAGES])

    def test_enable_state_and_installed_version_mismatches_fail_verification(self):
        before = {'example': dict(self.plugin)}
        with self.assertRaisesRegex(updater.UpdateError, 'enabled state changed'):
            updater.verify_plugins(before, {'example': {**self.plugin, 'enabled': True}}, self.expected)
        with self.assertRaisesRegex(updater.UpdateError, 'expected manifest version'):
            updater.verify_plugins(before, {'example': {**self.plugin, 'version': 'old'}}, self.expected)
        def stale_package(query, variables=None):
            result = self.request(query, variables)
            if query == updater.JOB:
                self.package['version'] = 'stale'
            return result
        with self.assertRaisesRegex(updater.UpdateError, 'does not match'):
            updater.update_accept(stale_package, self.expected, self.index, 5)

    def test_failed_cancelled_and_timed_out_jobs_do_not_report_success(self):
        for status in ('FAILED', 'CANCELLED'):
            with self.subTest(status=status):
                with self.assertRaisesRegex(updater.UpdateError, status.lower()):
                    updater.wait_for_job(lambda *_: {'findJob': {'status': status, 'error': 'Synthetic failure'}}, 'job-1', 5)
        with patch.object(updater.time, 'monotonic', side_effect=[0, 6]):
            with self.assertRaisesRegex(updater.UpdateError, 'did not finish'):
                updater.wait_for_job(lambda *_: self.fail('Expired job was queried'), 'job-1', 5)

    def test_missing_and_queued_jobs_can_finish(self):
        results = iter([{'findJob': None}, {'findJob': {'status': 'READY'}}, {'findJob': {'status': 'FINISHED'}}])
        with patch.object(updater.time, 'sleep'):
            updater.wait_for_job(lambda *_: next(results), 'job-1', 5)

    def test_compose_published_port_is_used_instead_of_a_hardcoded_port(self):
        with patch.object(updater.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stdout='127.0.0.1:12345\n')) as run:
            self.assertEqual(updater.instance_url('accept'), 'http://127.0.0.1:12345')
            self.assertEqual(run.call_args.args[0][-3:], ['port', 'stash-accept', '9999'])
        with patch.object(updater.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stdout='[::]:23456\n')):
            self.assertEqual(updater.instance_url('dev'), 'http://127.0.0.1:23456')


if __name__ == '__main__':
    unittest.main()
