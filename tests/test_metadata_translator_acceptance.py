"""Keep standalone integration startup independent of a warm Docker cache."""
import contextlib
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import metadata_translator_acceptance as acceptance


class IntegrationStartupTest(unittest.TestCase):
    def test_missing_image_can_be_pulled_and_startup_error_is_preserved(self):
        output = io.StringIO()
        failure = subprocess.CalledProcessError(
            125, ['docker', 'run'], stderr='Synthetic image registry unavailable.'
        )
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(acceptance, 'ROOT', Path(directory)), \
                    patch.object(acceptance.subprocess, 'run', side_effect=[failure, None]) as docker, \
                    contextlib.redirect_stdout(output):
                with self.assertRaises(subprocess.CalledProcessError):
                    acceptance.run('synthetic.invalid/stash:test')
        self.assertEqual(docker.call_count, 2)
        command = docker.call_args_list[0].args[0]
        self.assertEqual(docker.call_args_list[1].args[0][:3], ['docker', 'rm', '-f'])
        self.assertIn('--pull=missing', command)
        self.assertNotIn('--pull=never', command)
        self.assertIn('Synthetic image registry unavailable.', output.getvalue())
        self.assertNotIn('No such container', output.getvalue())


if __name__ == '__main__':
    unittest.main()
