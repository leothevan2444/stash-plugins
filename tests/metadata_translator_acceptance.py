"""Run an isolated real-Stash integration test with synthetic metadata and a local model."""
import argparse
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]


def run(image):
    calls = []
    observer = None
    block_next = threading.Event()
    request_started = threading.Event()
    release_request = threading.Event()

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            fields = json.loads(request['messages'][-1]['content'])['fields']
            calls.append(fields)
            if block_next.is_set():
                block_next.clear()
                request_started.set()
                release_request.wait(timeout=30)
            content = {key: {'source_locale': 'ja', 'result': 'translated', 'text': 'Translated ' + value} for key, value in fields.items()}
            for key, value in fields.items():
                if value == 'Synthetic Series Ω':
                    content[key] = {'source_locale': 'en', 'result': 'preserve_original'}
            raw = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(content)}}]}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            try:
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError):
                pass

    provider = ThreadingHTTPServer(('127.0.0.1', 0), Provider)
    provider_thread = threading.Thread(target=provider.serve_forever, daemon=True)
    provider_thread.start()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    container = 'metadata-translator-check-' + uuid.uuid4().hex[:10]
    state_root = ROOT / '.local'
    state_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='translator-check-', dir=state_root) as directory:
        state = Path(directory)
        (state / 'plugins/local').mkdir(parents=True)
        container_started = False
        try:
            # Use a non-root custom path to verify the backend follows Stash's supplied directory.
            # Integration tests must also run on a clean runner before any UI tests.
            subprocess.run(['docker', 'run', '-d', '--pull=missing', '--name', container, '--network', 'host', '--user', f'{os.getuid()}:{os.getgid()}', '-e', f'STASH_PORT={port}', '-e', 'STASH_HOST=127.0.0.1', '-e', 'STASH_CONFIG_FILE=/config/config.yml', '-e', 'HOME=/config', '-e', 'USER=translator-test', '-v', f'{state}:/config', '-v', f'{ROOT / "plugins"}:/config/plugins/local:ro', '-w', '/config', image], check=True, capture_output=True, text=True)
            container_started = True
            endpoint = f'http://127.0.0.1:{port}/graphql'

            def gql(query, variables=None):
                request = urllib.request.Request(endpoint, data=json.dumps({'query': query, 'variables': variables or {}}).encode(), headers={'Content-Type': 'application/json'})
                with urllib.request.urlopen(request, timeout=30) as response:
                    result = json.load(response)
                if result.get('errors'):
                    raise AssertionError(result['errors'])
                return result['data']

            for _ in range(60):
                try:
                    gql('{systemStatus{status}}')
                    break
                except (OSError, ValueError):
                    time.sleep(0.5)
            else:
                raise TimeoutError('Isolated Stash did not start')
            gql('mutation($input:SetupInput!){setup(input:$input)}', {'input': {'configLocation': '/config/config.yml', 'stashes': [{'path': '/config', 'excludeVideo': False, 'excludeImage': True}], 'databaseFile': '/config/stash.sqlite', 'generatedLocation': '/config/generated', 'cacheLocation': '/config/cache', 'storeBlobsInDatabase': False, 'blobsLocation': '/config/blobs'}})
            gql('mutation{reloadPlugins}')

            def operation(name, payload=None):
                result = gql('mutation($args:Map!){runPluginOperation(plugin_id:"metadata-translator",args:$args)}', {'args': {'version': 1, 'operation': name, 'payload': payload or {}}})['runPluginOperation']
                assert result['ok'], result
                return result['data']

            manual = gql('mutation{runPluginTask(plugin_id:"metadata-translator",task_name:"Resume translation queue") }')['runPluginTask']
            for _ in range(60):
                task = gql('query($id:ID!){findJob(input:{id:$id}){status error}}', {'id': manual})['findJob']
                if task and task['status'] == 'FINISHED':
                    break
                assert not task or task['status'] not in ('FAILED', 'CANCELLED'), task
                time.sleep(0.2)
            else:
                raise TimeoutError('Native manual task did not finish with the current protocol')
            config = operation('settings.get')['config']
            config.update(base_url=f'http://127.0.0.1:{provider.server_port}/v1', model='synthetic-model', language='en-GB')
            operation('settings.update', {'config': config})
            scene = gql('mutation($input:SceneCreateInput!){sceneCreate(input:$input){id title details}}', {'input': {'title': '日本語 Synthetic TEST-001', 'details': 'Synthetic paragraph\nSecond paragraph', 'code': 'TEST-001'}})['sceneCreate']
            observer = subprocess.Popen(['node', str(ROOT / 'tests/native-job-events.cjs'), f'ws://127.0.0.1:{port}/graphql'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            assert observer.stdout.readline().strip() == 'ready', 'Native job subscription did not connect'
            preview = operation('jobs.preview', {'filter': {'filter': {}, 'scene_filter': {}}, 'target_locale': 'en'})
            assert preview['count'] == 1
            submitted = operation('jobs.submit', {'plan_id': preview['plan_id']})
            for _ in range(100):
                fields = operation('jobs.get', {'id': submitted['job_id']})
                if fields and all(item['state'] == 'succeeded' for item in fields):
                    break
                if any(item['state'] in ('failed', 'stale') for item in fields):
                    raise AssertionError(fields)
                time.sleep(0.3)
            else:
                with sqlite3.connect(state / 'plugin-data/metadata-translator/translations.sqlite') as db:
                    print('Worker:', db.execute('SELECT * FROM worker').fetchall())
                    print('Items:', db.execute('SELECT state,attempts,error,owner FROM items').fetchall())
                print('Native jobs:', gql('{jobQueue{id status description}}'))
                raise TimeoutError('Native queue did not complete translation')
            time.sleep(0.3)
            observer.terminate()
            updates, _ = observer.communicate(timeout=5)
            observer = None
            events = [json.loads(line) for line in updates.splitlines() if line.startswith('{')]
            assert events and any(isinstance(event['progress'], (int, float)) and 0 <= event['progress'] <= 1 for event in events), events
            assert len(calls) == 1
            translations = operation('translations.list')['items']
            assert len(translations) == 2 and all(item['text'].startswith('Translated ') for item in translations)
            unchanged = gql('query($id:ID!){findScene(id:$id){id title details}}', {'id': scene['id']})['findScene']
            assert unchanged == scene
            operation('jobs.submit', {'ids': [scene['id']], 'target_locale': 'en'})
            assert len(calls) == 1
            subprocess.run(['docker', 'restart', container], check=True, capture_output=True)
            for _ in range(60):
                try:
                    if gql('{systemStatus{status}}')['systemStatus']['status'] == 'OK':
                        break
                except (OSError, ValueError):
                    pass
                time.sleep(0.5)
            assert len(operation('translations.list')['items']) == 2
            assert operation('settings.get')['config']['model'] == 'synthetic-model'
            # Interrupt a request after dispatch, then verify a new host invocation
            # resumes it with the existing attempt budget and a fresh native job ID.
            second = gql('mutation($input:SceneCreateInput!){sceneCreate(input:$input){id}}', {'input': {'title': 'Synthetic restart TEST-002', 'details': 'Synthetic recovery paragraph'}})['sceneCreate']
            block_next.set()
            recovery_job = operation('jobs.submit', {'ids': [second['id']], 'target_locale': 'en'})
            assert request_started.wait(timeout=15), 'Provider request did not start'
            subprocess.run(['docker', 'restart', container], check=True, capture_output=True)
            release_request.set()
            for _ in range(60):
                try:
                    if gql('{systemStatus{status}}')['systemStatus']['status'] == 'OK':
                        break
                except (OSError, ValueError):
                    pass
                time.sleep(0.5)
            operation('settings.get')
            for _ in range(100):
                fields = operation('jobs.get', {'id': recovery_job['job_id']})
                if fields and all(item['state'] == 'succeeded' for item in fields):
                    break
                time.sleep(0.3)
            else:
                with sqlite3.connect(state / 'plugin-data/metadata-translator/translations.sqlite') as db:
                    print('Recovery worker:', db.execute('SELECT * FROM worker').fetchall())
                    print('Recovery items:', db.execute('SELECT state,attempts,error,owner FROM items').fetchall())
                print('Recovery native jobs:', gql('{jobQueue{id status description}}'))
                raise TimeoutError('Interrupted work did not recover')
            assert all(item['attempts'] == 2 for item in fields), fields
            assert len(calls) == 3, calls
            # The all-library workflow must enumerate through the real Stash filter
            # API, prepare without provider calls, then incrementally enqueue on confirmation.
            third = gql('mutation($input:SceneCreateInput!){sceneCreate(input:$input){id}}', {'input': {'title': 'Synthetic incremental TEST-003'}})['sceneCreate']
            before = len(calls)
            plan = operation('library.begin', {'target_locale': 'en', 'fields': ['title', 'details']})['plan']
            for _ in range(100):
                plan = operation('library.get', {'plan_id': plan['plan_id']})
                assert plan['phase'] not in ('failed', 'expired', 'cancelled'), plan
                if plan['phase'] == 'ready':
                    break
                time.sleep(.2)
            else:
                raise TimeoutError('Whole-library preparation did not finish')
            assert plan['total_scenes'] == 3 and plan['missing_fields'] == 1 and plan['cached_fields'] == 4 and plan['empty_fields'] == 1, plan
            assert len(calls) == before, 'Preview sent a provider request'
            receipt = operation('library.confirm', {'plan_id': plan['plan_id']})
            assert operation('library.confirm', {'plan_id': plan['plan_id']})['job_id'] == receipt['job_id']
            for _ in range(100):
                fields = operation('jobs.get', {'id': receipt['job_id']})
                if len(fields) == 1 and fields[0]['state'] == 'succeeded':
                    break
                time.sleep(.2)
            else:
                raise TimeoutError('Confirmed whole-library work did not complete')
            assert fields[0]['entity_id'] == third['id'] and fields[0]['field'] == 'title', fields
            assert len(calls) == before + 1, calls
            cancelled = operation('library.begin', {'target_locale': 'en', 'fields': ['title']})['plan']
            operation('library.cancel', {'plan_id': cancelled['plan_id']})
            assert operation('library.get', {'plan_id': cancelled['plan_id']})['phase'] == 'cancelled'
            assert len(calls) == before + 1
            failed_native = gql('mutation($args:Map!){runPluginTask(plugin_id:"metadata-translator",task_name:"Resume translation queue",description:"Metadata Translator ffffffffffffffffffffffffffffffff",args_map:$args)}', {'args': {'version': 1, 'operation': 'worker', 'payload': {'token': []}}})['runPluginTask']
            for _ in range(100):
                failed_status = gql('query($id:ID!){findJob(input:{id:$id}){status}}', {'id': failed_native})['findJob']
                if failed_status and failed_status['status'] in ('FAILED', 'FINISHED'):
                    break
                time.sleep(.05)
            else:
                raise TimeoutError('Fatal worker did not reach a native terminal status')
            with sqlite3.connect(state / 'plugin-data/metadata-translator/translations.sqlite') as db:
                assert db.execute('SELECT count(*) FROM worker').fetchone()[0] == 0
                db.execute("INSERT INTO worker VALUES(1,?,?,?,'running')", ('f' * 32, str(failed_native), int(time.time() * 1000) + 120000))
            operation('resume', {'automatic': True})
            with sqlite3.connect(state / 'plugin-data/metadata-translator/translations.sqlite') as db:
                assert db.execute("SELECT value FROM meta WHERE key='worker_interruptions'").fetchone()[0] == '1'
                assert db.execute('SELECT count(*) FROM worker').fetchone()[0] == 0
            assert len(calls) == before + 1
            preserved = gql('mutation($input:SceneCreateInput!){sceneCreate(input:$input){id}}', {'input': {'title': 'Synthetic Series Ω'}})['sceneCreate']
            before_preservation = len(calls)
            receipt = operation('jobs.submit', {'ids': [preserved['id']], 'target_locale': 'zh-Hans', 'fields': ['title']})
            for _ in range(100):
                fields = operation('jobs.get', {'id': receipt['job_id']})
                if fields and fields[0]['state'] == 'succeeded':
                    break
                time.sleep(.1)
            else:
                raise TimeoutError('Model-preserved series name did not succeed')
            assert fields[0]['attempts'] == 1 and len(calls) == before_preservation + 1, fields
            with sqlite3.connect(state / 'plugin-data/metadata-translator/translations.sqlite') as db:
                cached = db.execute("SELECT unchanged,text FROM translations WHERE entity=? AND field='title' AND locale='zh-Hans'", ('scene:' + str(preserved['id']),)).fetchone()
                assert cached == (1, ''), cached
            operation('jobs.submit', {'ids': [preserved['id']], 'target_locale': 'zh-Hans', 'fields': ['title']})
            assert len(calls) == before_preservation + 1, 'Preserved cached name was resent'
            config = operation('settings.get')['config']
            assert not config['translate_on_create']
            config.update(translate_on_create=True, auto_translate=False, fields=['title'], language='interface')
            operation('settings.update', {'config': config})
            before = len(calls)
            gql('mutation($input:SceneCreateInput!){sceneCreate(input:$input){id}}',
                {'input': {'title': 'Automatic TEST-005', 'details': 'Excluded details'}})
            for _ in range(100):
                if len(calls) > before:
                    break
                time.sleep(.25)
            assert calls[before:] == [{'title': 'Automatic TEST-005'}], 'Unexpected import translation scope'
            print('Automatic translation on create passed')
            config.update(translate_on_create=False, tag_fields=['name', 'description'])
            operation('settings.update', {'config': config})
            def create_tag(name):
                return gql('mutation($input:TagCreateInput!){tagCreate(input:$input){id}}',
                           {'input': {'name': name, 'description': 'Synthetic description'}})['tagCreate']['id']

            def completed(receipt):
                for _ in range(120):
                    items = operation('jobs.get', {'id': receipt['job_id']})
                    if items and all(x['state'] == 'succeeded' for x in items):
                        return items
                    time.sleep(.2)
                raise AssertionError('Tag work did not complete')

            tags = [create_tag('Alpha'), create_tag('Beta')]
            gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}',
                {'input': {'id': scene['id'], 'tag_ids': tags}})
            before = len(calls)
            items = completed(operation('translations.retranslate', {'ids': [scene['id']], 'target_locale': 'en'}))
            assert sum(x['entity_type'] == 'tag' for x in items) == 4
            assert len(calls) == before + 2 and any(len(x) == 4 for x in calls[before:])
            before = len(calls)
            completed(operation('translations.retranslate', {'ids': [scene['id']], 'target_locale': 'en'}))
            assert calls[before:] == [{'title': scene['title']}]
            operation('translations.delete_scene', {'id': scene['id'], 'target_locale': 'en'})
            entries = operation('translations.list', {'entity_type': 'tag'})['items']
            assert len(entries) == 4 and all(e['tag_name'] in ('Alpha', 'Beta') for e in entries)
            preview = operation('jobs.preview', {'entity_type': 'tag', 'target_locale': 'fr',
                                                'filter': {'filter': {'q': 'Alpha'}, 'tag_filter': {}}})
            assert preview['count'] == 1
            assert len(completed(operation('jobs.submit', {'plan_id': preview['plan_id']}))) == 2
            plan = operation('library.begin', {'target_locale': 'fr'})['plan']
            for _ in range(100):
                plan = operation('library.get', {'plan_id': plan['plan_id']})
                if plan['phase'] == 'ready':
                    break
                time.sleep(.2)
            assert plan['total_tags'] == 2 and plan['missing_tags'] == 1, plan
            completed(operation('library.confirm', {'plan_id': plan['plan_id']}))
            config.update(translate_tags_on_create=True, tag_fields=['name'])
            operation('settings.update', {'config': config})
            before = len(calls)
            create_tag('Auto tag')
            for _ in range(100):
                if len(calls) > before:
                    break
                time.sleep(.2)
            assert calls[before:] == [{'tag_1_name': 'Auto tag'}]
            print('Shared tag cache, batched fields, filtered preview, library and tag hook passed')
            print('Real Stash Raw Plugin integration passed: native queue and WebSocket progress events, authenticated source reads, provider, cache, originals, restart persistence, interrupted-request recovery, confirmed whole-library incremental translation, terminal native status for fatal worker errors, and cached cross-language model preservation.')
        except Exception as error:
            if isinstance(error, subprocess.CalledProcessError):
                print(f'Subprocess failed (exit {error.returncode}):\n{error.stderr or error.stdout or str(error)}', flush=True)
            if container_started:
                logs = subprocess.run(['docker', 'logs', container], capture_output=True, text=True)
                print('\n'.join(line for line in (logs.stdout + logs.stderr).splitlines() if any(word in line.lower() for word in ('plugin', 'erro', 'warn', 'panic')))[-12000:])
            raise
        finally:
            if observer is not None:
                observer.terminate()
                observer.communicate(timeout=5)
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
            release_request.set()
            provider.shutdown()
            provider.server_close()
            provider_thread.join(timeout=3)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default='stashapp/stash:v0.32.0')
    run(parser.parse_args().image)
