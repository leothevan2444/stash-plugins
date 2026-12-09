"""Exercise the actual Go Raw Plugin process against local synthetic services."""
import hashlib
import json
import os
from pathlib import Path
import platform
import sqlite3
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
ARCH = 'arm64' if platform.machine() in ('aarch64', 'arm64') else 'amd64'
BINARY = ROOT / 'plugins/metadata-translator/bin' / f'linux-{ARCH}' / 'metadata-translator'


@unittest.skipUnless(BINARY.exists(), 'Run make build-backend before the Raw Plugin runtime test')
class MetadataTranslatorRuntimeTest(unittest.TestCase):
    def test_raw_protocol_stash_session_automatic_directory_and_persistent_cache(self):
        calls = []
        sessions = []
        jobs = {}
        scene = {'id': '1', 'title': 'Synthetic Japanese title ABP-123', 'details': 'Synthetic details\nSecond paragraph'}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if self.path == '/v1/chat/completions':
                    calls.append(body)
                    fields = json.loads(body['messages'][-1]['content'])['fields']
                    result = {name: {'source_locale': 'ja', 'result': 'translated', 'text': 'Translated ' + text} for name, text in fields.items()}
                    response = {'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(result)}}]}
                else:
                    sessions.append(self.headers.get('Cookie', ''))
                    query = body['query']
                    if 'findScenes' in query:
                        response = {'data': {'findScenes': {'scenes': [scene]}}}
                    elif 'runPluginTask' in query:
                        job = str(len(jobs) + 1)
                        jobs[job] = body['variables']['description']
                        response = {'data': {'runPluginTask': job}}
                    elif 'findJob' in query:
                        job = body['variables']['input']['id']
                        response = {'data': {'findJob': {'status': 'READY', 'description': jobs[job]} if job in jobs else None}}
                    elif 'plugins' in query:
                        response = {'data': {'plugins': [{'id': 'metadata-translator', 'enabled': True}]}}
                    else:
                        response = {'errors': [{'message': 'Unexpected GraphQL operation'}]}
                raw = json.dumps(response).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory(prefix='metadata-config ?# ') as config_dir:
                connection = {'Scheme': 'http', 'Host': '127.0.0.1', 'Port': server.server_port, 'Dir': config_dir, 'SessionCookie': {'Name': 'session', 'Value': 'synthetic-session'}}

                def operation(name, payload=None):
                    result = subprocess.run([str(BINARY)], input=json.dumps({'server_connection': connection, 'args': {'version': 1, 'operation': name, 'payload': payload or {}}}), capture_output=True, text=True, check=True, timeout=40)
                    output = json.loads(result.stdout)['output']
                    self.assertTrue(output['ok'], output)
                    self.assertNotIn('synthetic-secret', result.stdout + result.stderr)
                    return output['data']

                defaults = operation('settings.get')
                self.assertTrue(defaults['config']['auto_translate'])
                self.assertEqual(defaults['config']['language'], 'interface')
                self.assertEqual(defaults['config']['fields'], ['title', 'details'])
                self.assertNotIn('follow_ui', defaults['config'])
                self.assertNotIn('target', defaults['config'])
                config = dict(defaults['config'], base_url=f'http://127.0.0.1:{server.server_port}/v1', model='mock-model')
                operation('settings.update', {'config': config, 'api_key': 'synthetic-secret'})
                preview = operation('jobs.preview', {'ids': ['1'], 'target_locale': 'en'})
                submitted = operation('jobs.submit', {'plan_id': preview['plan_id']})
                database = Path(config_dir) / 'plugin-data/metadata-translator/translations.sqlite'
                with sqlite3.connect(database) as db:
                    token = db.execute('SELECT token FROM worker').fetchone()[0]
                operation('worker', {'token': token})
                self.assertEqual(len(calls), 1)
                key = {'entity_id': '1', 'field': 'title', 'source_hash': hashlib.sha256(scene['title'].encode()).hexdigest(), 'target_locale': 'en'}
                lookup = operation('translations.lookup', {'keys': [key]})
                self.assertEqual(lookup[0]['text'], 'Translated ' + scene['title'])
                job_fields = operation('jobs.get', {'id': submitted['job_id']})
                self.assertTrue(all(item['state'] == 'succeeded' for item in job_fields))
                operation('jobs.submit', {'ids': ['1'], 'target_locale': 'en'})
                self.assertEqual(len(calls), 1)
                operation('translations.delete', {'keys': [key]})
                self.assertEqual(operation('translations.lookup', {'keys': [key]})[0]['state'], 'missing')
                self.assertEqual(os.stat(database).st_mode & 0o777, 0o600)
                self.assertEqual(os.stat(database.parent / 'secrets.json').st_mode & 0o777, 0o600)
                self.assertEqual(scene['title'], 'Synthetic Japanese title ABP-123')
                self.assertTrue(sessions and all('session=synthetic-session' in value for value in sessions))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)
