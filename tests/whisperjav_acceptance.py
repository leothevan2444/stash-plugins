"""Exercise native sidecar playback and the companion against disposable Stash."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]


def run(image):
    uploads = []
    release_upload = threading.Event()
    release_batch = threading.Event()
    ready = threading.Event()
    expired = threading.Event()
    streaming = threading.Event()
    snapshots = []
    name = 'whisperjav-headless-companion'
    sample = b'1\n00:00:00,000 --> 00:00:01,000\nSynthetic caption\n\n'

    class Headless(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def send(self, value):
            data = value if isinstance(value, bytes) else json.dumps(value).encode()
            self.send_response(200)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            body = self.rfile.read(int(self.headers['Content-Length']))
            uploads.append((self.path, self.headers.get('Idempotency-Key'), body))
            if len(uploads) == 1:
                release_upload.wait(15)
            if len(uploads) == 5:
                release_batch.wait(30)
            self.send({'id': str(len(uploads))})

        def do_GET(self):
            if self.path.startswith('/api/v1/events?'):
                if not streaming.is_set():
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()

                def event(name, seq=None, **args):
                    if seq is not None:
                        self.wfile.write(f'id: {seq}\n'.encode())
                    body = json.dumps(dict(event=name, **args))
                    self.wfile.write(f'event: {name}\ndata: {body}\n\n'.encode())
                    self.wfile.flush()

                try:
                    event('stream.ready', 1)
                    identity = dict(task_id='1', client_id=uploads[0][1], attempt=1)
                    for _ in range(80):
                        if ready.wait(.25):
                            event('task.succeeded', 2, **identity)
                            break
                        event('task.progress', stage='transcribing', progress={'percent': 47}, **identity)
                    while streaming.wait(0) and not expired.wait(.25):
                        self.wfile.write(b': ping\n\n')
                        self.wfile.flush()
                except OSError:
                    pass
                return
            if self.path in ('/index.yml', '/' + name + '.zip'):
                self.send((ROOT / '_site/main' / self.path[1:]).read_bytes())
            elif expired.is_set() and '/tasks/' in self.path:
                self.send_error(410)
            elif self.path.endswith('/status'):
                self.send({'ready': True})
            elif self.path.endswith('/capabilities'):
                self.send({'max_upload_mb': 20, 'pipelines': {'balanced': {'available': True}},
                           'providers': {'mock': {'models': ['test']}}})
            elif '/artifacts/' in self.path:
                self.send(sample)
            else:
                ident = self.path.split('/')[-1]
                if not ready.is_set():
                    snapshots.append(ident)
                    self.send({'id': ident, 'status': 'running', 'stage':'transcribing', 'attempt':1})
                    return
                if ident == '3':
                    self.send({'id': ident, 'status': 'succeeded', 'stage_seconds': {'queued': 1.5}, 'artifacts': [
                        {'id': 'orig', 'format': 'srt', 'language': 'ja', 'size': len(sample), 'role': 'original'},
                        {'id': 'trans', 'format': 'srt', 'language': 'fr', 'size': len(sample), 'role': 'translation'}]})
                    return
                lang = 'ja' if ident == '1' or int(ident) > 4 else 'zh'
                self.send({'id': ident, 'status': 'succeeded', 'stage_seconds': {'queued': 1.5}, 'artifacts': [
                    {'id': ident, 'format': 'srt', 'language': lang, 'size': len(sample),
                     'role': 'original' if lang == 'ja' else 'translation'}]})

    service = ThreadingHTTPServer(('127.0.0.1', 0), Headless)
    threading.Thread(target=service.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    container = 'whisperjav-headless-companion-check-' + uuid.uuid4().hex[:10]
    state_root = ROOT / '.local'
    state_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='whisperjav-check-', dir=state_root) as directory:
        state = Path(directory)
        media = state / 'media'
        media.mkdir()
        container_started = False
        try:
            # Use a non-root custom path to verify the backend follows Stash's supplied directory.
            # Integration tests must also run on a clean runner before any UI tests.
            subprocess.run(['docker', 'run', '-d', '--pull=missing', '--name', container, '--network', 'host', '--user', f'{os.getuid()}:{os.getgid()}', '-e', f'STASH_PORT={port}', '-e', 'STASH_HOST=127.0.0.1', '-e', 'STASH_CONFIG_FILE=/config/config.yml', '-e', 'HOME=/config', '-e', 'USER=whisperjav-test', '-v', f'{state}:/config', '-w', '/config', image], check=True, capture_output=True, text=True)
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
            gql('mutation($input:SetupInput!){setup(input:$input)}', {'input': {'configLocation': '/config/config.yml', 'stashes': [{'path': '/config/media', 'excludeVideo': False, 'excludeImage': True}], 'databaseFile': '/config/stash.sqlite', 'generatedLocation': '/config/generated', 'cacheLocation': '/config/cache', 'storeBlobsInDatabase': False, 'blobsLocation': '/config/blobs'}})
            package = {'id': name, 'sourceURL': f'http://127.0.0.1:{service.server_port}/index.yml'}
            install = gql('mutation($p:[PackageSpecInput!]!){installPackages(type:Plugin,packages:$p)}',
                          {'p': [package]})['installPackages']
            for _ in range(100):
                result = gql('query($id:ID!){findJob(input:{id:$id}){status error}}',
                             {'id': install})['findJob']
                if result and result['status'] == 'FINISHED':
                    break
                assert not result or result['status'] not in ('FAILED', 'CANCELLED'), result
                time.sleep(.2)
            else:
                raise TimeoutError('Plugin installation')
            gql('mutation{reloadPlugins}')
            assert any(x['id'] == name for x in gql('{plugins{id}}')['plugins']), 'ZIP not installed'

            def operation(name, payload=None):
                result = gql('mutation($args:Map!){runPluginOperation(plugin_id:"whisperjav-headless-companion",args:$args)}', {'args': {'version': 1, 'operation': name, 'payload': payload or {}}})['runPluginOperation']
                assert result['ok'], result
                return result['data']


            def wait_timer(expected):
                for _ in range(60):
                    status = operation('sync.status')
                    if status['Running'] == expected and status['Healthy'] == expected:
                        return
                    time.sleep(.15)
                raise AssertionError(status)

            assert operation('sync.status')['Enabled']
            assert not operation('sync.status')['Running']
            video = media / 'sample.mp4'
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=320x240:d=3',
                            '-f', 'lavfi', '-i', 'sine=duration=3', '-c:v', 'mpeg4', '-c:a', 'aac', str(video)], check=True)

            def scan(path):
                job = gql('mutation($input:ScanMetadataInput!){metadataScan(input:$input)}',
                          {'input': {'paths': [path], 'rescan': True}})['metadataScan']
                for _ in range(100):
                    status = gql('query($id:ID!){findJob(input:{id:$id}){status error}}', {'id': job})['findJob']
                    if status and status['status'] == 'FINISHED':
                        return
                    assert not status or status['status'] not in ['FAILED', 'CANCELLED'], status
                    time.sleep(.2)
                raise TimeoutError('scan')

            def scene():
                return gql('{findScenes{scenes{id files{id path} captions{language_code caption_type}}}}')['findScenes']['scenes'][0]

            scan('/config/media')
            # No web UI or start command: only Scene.Create.Post can have started it.
            wait_timer(True)
            assert operation('jobs')['Total'] == 0 and not uploads
            item = scene()
            sample = b'1\n00:00:00,000 --> 00:00:01,000\nSynthetic caption\n\n'
            sub = media / 'sample.ja.srt'
            sub.write_bytes(sample)
            scan('/config/media/sample.ja.srt')
            assert scene()['captions'], 'no caption after targeted scan'
            url = endpoint.removesuffix('/graphql') + '/scene/' + item['id'] + '/caption?lang=ja&type=srt'
            with urllib.request.urlopen(url, timeout=10) as response:
                assert b'Synthetic caption' in response.read()
            sub.unlink()
            scan('/config/media/sample.mp4')
            assert not scene()['captions'], 'stale caption after deletion'
            print(image, 'native caption round trip passed', flush=True)
            operation('settings.save', {'Settings': {'URL': f'http://127.0.0.1:{service.server_port}'}})
            panel = operation('settings.panel')
            assert panel['Settings']['URL'].endswith(str(service.server_port)) and 'Sync' in panel
            payload = {'Scene': item['id'], 'File': item['files'][0]['id'], 'Mode': 'generate',
                       'Track': -1, 'Options': {'Language': 'japanese', 'Format': 'srt'}}
            assert not operation('scene.files', payload)['Tracks']
            assert operation('scene', payload)['Tracks']

            def finish():
                for _ in range(80):
                    operation('sync')
                    job = operation('jobs')['Items'][0]
                    if not job['Active']:
                        assert job['Status'] == 'succeeded', job
                        return job['Artifacts'][0]
                    time.sleep(.3)
                raise AssertionError(job)

            if os.getuid() != 0:
                original_mode = media.stat().st_mode
                media.chmod(0o555)
                try:
                    args = {'version': 1, 'operation': 'submit', 'payload': dict(payload, Mode='both')}
                    reply = gql('mutation($args:Map!){runPluginOperation(plugin_id:"whisperjav-headless-companion",args:$args)}',
                                {'args': args})['runPluginOperation']
                    assert not reply['ok'] and reply['error'] == 'directory_check_failed', reply
                    assert not uploads and operation('jobs')['Total'] == 0
                finally:
                    media.chmod(original_mode)
            job = operation('submit', payload)
            # Inspect the native queue before Headless acknowledges the upload.
            try:
                for _ in range(100):
                    queue = gql('{jobQueue{status description progress}}')['jobQueue']
                    if uploads and any('WhisperJAV' in j['description'] and j['status'] == 'RUNNING'
                                       and .90 <= (j['progress'] or 0) < 1 for j in queue):
                        break
                    time.sleep(.1)
                else:
                    raise AssertionError(('no native upload progress', queue))
            finally:
                release_upload.set()
            assert operation('submit', payload)['ID'] == job['ID']
            for _ in range(100):
                if operation('jobs')['Items'][0]['Status'] == 'running':
                    break
                time.sleep(.2)
            else:
                raise AssertionError('remote job not persisted')
            snapshot = operation('jobs', {'Scene': item['id']})
            initial = snapshot['Items'][0]
            assert initial['ExtractPercent'] == 100 and initial['ExtractSeconds'] > 0
            assert initial['WaitSeconds'] >= 0 and initial['UploadSeconds'] > 0
            assert snapshot['Configured'] and snapshot['Running'] and snapshot['Active'] == 1
            subprocess.run(['docker', 'restart', container], check=True, capture_output=True)
            for _ in range(60):
                try:
                    if gql('{systemStatus{status}}')['systemStatus']['status'] == 'OK':
                        break
                except (OSError, ValueError):
                    pass
                time.sleep(.5)
            else:
                raise TimeoutError('Stash did not restart')
            assert operation('sync.status')['Enabled']
            assert not operation('sync.status')['Running']
            streaming.set()
            with ThreadPoolExecutor(max_workers=6) as pool:
                assert all(pool.map(operation, ['resume'] * 6))
            wait_timer(True)
            processes = subprocess.check_output(['docker', 'top', container, '-eww', '-o', 'pid,args'], text=True)
            assert sum(line.rstrip().endswith('/' + name + ' timer') for line in processes.splitlines()) == 1
            for _ in range(60):
                if (operation('sync.status')['Mode'] == 'live'
                        and operation('jobs')['Items'][0]['Percent'] == 47):
                    break
                time.sleep(.2)
            else:
                raise AssertionError('SSE progress missing')
            count = len(snapshots)
            time.sleep(6)
            assert len(snapshots) == count, 'healthy stream kept polling'
            print(image, 'live SSE progress without short REST polling passed', flush=True)
            ready.set()
            for _ in range(85):
                if sub.exists():
                    break
                time.sleep(.5)
            else:
                raise AssertionError('No automatic delivery by the built-in timer')
            streaming.clear()
            operation('sync.stop')
            wait_timer(False)
            assert not operation('sync.status')['Enabled']
            artifact = finish()
            finished = operation('jobs')['Items'][0]
            assert finished['RemoteSeconds']['queued'] == 1.5 and finished['SyncSeconds'] > 0
            assert finished['ExtractSeconds'] == initial['ExtractSeconds']
            operation('resume')
            operation('scene.created')
            assert not operation('sync.status')['Running'] and len(uploads) == 1
            assert artifact['State'] == 'synced', artifact
            assert sub.read_bytes() == sample
            assert uploads[0][1] == job['ID'] and b'fLaC' in uploads[0][2] and b'ftyp' not in uploads[0][2]
            assert b'"tags":["Stash"]' in uploads[0][2]
            assert f'filename="scene-{item["id"]}.flac"'.encode() in uploads[0][2]
            gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}',
                {'input': {'id': item['id'], 'code': 'DEMO-123'}})
            source = operation('scene', payload)['Subs'][0]
            assert source['Origin'] == 'original'
            payload.update(Mode='translate', Source=source['Name'], Hash=source['Hash'])
            target = media / 'sample.zh.srt'
            target.write_bytes(sample.replace(b'Synthetic', b'Existing'))
            operation('submit', payload)
            artifact = finish()
            assert 'ExtractSeconds' not in operation('jobs')['Items'][0]
            assert artifact['State'] == 'conflict' and b'Existing' in target.read_bytes(), artifact
            assert uploads[1][0].endswith('/translate') and sample in uploads[1][2]
            assert b'filename="DEMO-123.srt"' in uploads[1][2] and b'"tags":["Stash"]' in uploads[1][2]
            expired.set()
            target.unlink()
            operation('resync', {'ID': operation('jobs')['Items'][0]['ID'], 'Source': artifact['ID']})
            assert finish()['State'] == 'synced' and len(uploads) == 2
            operation('delete', dict(payload, Confirm=True))
            assert not sub.exists() and target.exists()
            expired.clear()
            payload.update(Mode='both', Options={'Language': 'japanese', 'Format': 'srt', 'Target': 'french'})
            operation('submit', payload)
            finish()
            results = operation('jobs')['Items'][0]['Artifacts']
            assert len(results) == 2 and all(x['State'] == 'synced' for x in results), results
            assert sub.exists() and (media / 'sample.fr.srt').exists()
            assert b'"enabled":true' in uploads[2][2]
            assert operation('jobs', {'Scene': item['id']})['Completed']
            assert b'filename="DEMO-123.flac"' in uploads[2][2] and b'"tags":["Stash"]' in uploads[2][2]
            operation('clear', {'Confirm': True})
            assert not operation('jobs', {'Scene': item['id']})['Completed']
            assert operation('jobs')['Total'] == 0
            origins = {s['Language']: s['Origin'] for s in operation('scene', payload)['Subs']}
            assert origins == {'ja': 'original', 'zh': 'translation', 'fr': 'translation'}, origins
            cards = operation('cards', {'IDs': [item['id']]})
            assert len(cards[item['id']]['Tracks']) == 3, cards
            source = next(s for s in operation('scene', payload)['Subs'] if s['Language'] == 'ja')
            selected = dict(payload, Source=source['Name'], Hash=source['Hash'])
            opened = operation('subtitles.read', selected)
            assert opened['Lines'][0]['Text'] == 'Synthetic caption'
            saved = operation('subtitles.save', dict(selected, Stamp=opened['Stamp'], Edits=[{'Index': 0, 'Text': 'Corrected'}]))
            assert saved['Hash'] != source['Hash']
            edited = next(s for s in operation('scene', payload)['Subs'] if s['Language'] == 'ja')
            assert edited['Origin'].endswith('_edited') and b'Corrected' in (media / edited['Name']).read_bytes()
            stale = dict(selected, Stamp=opened['Stamp'], Edits=[{'Index': 0, 'Text': 'Stale'}])
            args = {'operation':'subtitles.save', 'payload': stale}
            result = gql('mutation($args:Map!){runPluginOperation(plugin_id:"whisperjav-headless-companion",args:$args)}',
                         {'args': args})['runPluginOperation']
            assert result['error'] == 'changed' and b'Corrected' in (media / edited['Name']).read_bytes()
            target.write_bytes(sample.replace(b'Synthetic', b'Edited'))
            assert not next(s for s in operation('scene', payload)['Subs'] if s['Language'] == 'zh')['Origin']
            # Freeze a filtered scope, then process a selected scene through the native queue.
            draft = operation('batch.scope', {'Scope': {'Filter': {}, 'SceneFilter': {'id': {'value': int(item['id']), 'modifier': 'EQUALS'}}}})
            assert draft['Total'] == 1, draft
            args = {'ID': draft['ID'], 'Mode': 'complete',
                    'Options': {'Language': 'japanese', 'Target': 'chinese', 'Format': 'srt'}}
            assert operation('batch.preview', args)['Count'] == 0
            operation('delete', dict(payload, Source=target.name, Hash=next(
                s['Hash'] for s in operation('scene.files', payload)['Subs'] if s['Language'] == 'zh'), Confirm=True))
            for _ in range(60):
                if not any(c['language_code'] == 'zh' for c in scene()['captions']):
                    break
                time.sleep(.25)
            draft = operation('batch.scope', {'Scope': {'Selected': True, 'IDs': [item['id']]}})
            args['ID'] = draft['ID']
            assert operation('batch.preview', args)['Counts'] == {'translate': 1}
            operation('sync.start')
            wait_timer(True)
            operation('batch.start', args)
            for _ in range(100):
                details = operation('batch.details', {'ID': args['ID']})
                if not details['Active']:
                    break
                time.sleep(.4)
            assert details['Summary']['Counts'] == {'ready': 1}, details
            assert operation('jobs')['Items'][0]['Group']
            assert len(uploads) == 4 and uploads[-1][0].endswith('/translate')
            assert b'Corrected' in uploads[-1][2] and target.exists()
            print(image, 'filtered preview and selected batch translation passed', flush=True)
            for i in range(5):
                subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', f'color=s=320x240:d={4+i}',
                                '-f', 'lavfi', '-i', f'sine=frequency={600+i}:duration=3', '-c:v', 'mpeg4',
                                '-c:a', 'aac', str(media / f'batch{i}.mp4')], check=True)
            scan('/config/media')
            draft = operation('batch.scope', {'Scope': {'Filter': {}}})
            assert draft['Total'] == 6, draft
            args.update(ID=draft['ID'], Mode='generate')
            assert operation('batch.preview', args)['Counts'] == {'generate': 5, 'covered': 1}
            settings = operation('settings.get')['Settings']
            assert settings['ExtractionConcurrency'] == 1
            settings['ExtractionConcurrency'] = 3
            operation('settings.save', {'Settings': settings})
            ready.clear()
            operation('batch.start', args)
            # Pause while the first group is uploading, before the worker can chain.
            try:
                for _ in range(60):
                    if len(uploads) >= 5:
                        break
                    time.sleep(.5)
                assert len(uploads) == 5
                operation('batch.pause', args)
                info = operation('batch.details', args)['Summary']
                assert info['Status'] == 'paused' and info['Counts']['waiting'] >= 2, info
            finally:
                release_batch.set()
            operation('batch.resume', args)
            # Hold every remote job in transcription until all five files arrive.
            for _ in range(80):
                group = operation('batch.details', args)
                if sum(j['Status'] == 'running' and bool(j['RemoteID']) for j in group['Items']) == 5:
                    break
                time.sleep(.5)
            assert len(uploads) == 9 and group['Summary']['Counts']['active'] == 5, group['Summary']
            assert sum(j['Status'] == 'running' for j in group['Items']) == 5
            ready.set()
            for _ in range(60):
                info = operation('batch.details', args)['Summary']
                if not info['Active']:
                    break
                time.sleep(.5)
            assert info['Counts'] == {'ready': 5, 'skipped': 1}, info
            assert len(uploads) == 9 and all(b'fLaC' in u[2] and b'ftyp' not in u[2] for u in uploads[4:])
            print(image, 'five submissions across extraction groups before remote completion, pause and resume passed')
            settings = operation('settings.get')['Settings']
            assert not settings['GenerateOnCreate']
            operation('sync.stop')
            wait_timer(False)
            settings.update(GenerateOnCreate=True, Defaults={'Format':'srt', 'Language':'japanese'})
            operation('settings.save', {'Settings':settings})
            for i in range(2):
                subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', f'color=s=320x240:d={10+i}',
                                '-f', 'lavfi', '-i', f'sine=frequency={900+i}:duration=3', '-c:v', 'mpeg4',
                                '-c:a', 'aac', str(media / f'intake{i}.mp4')], check=True)
            original = media / 'intake1.ja.srt'
            original.write_bytes(sample.replace(b'Synthetic', b'Protected'))
            scan('/config/media')
            assert not operation('sync.status')['Running'] and len(uploads) == 9
            operation('sync.start')
            wait_timer(True)
            for _ in range(80):
                if (media / 'intake0.ja.srt').exists():
                    break
                time.sleep(.5)
            assert (media / 'intake0.ja.srt').exists()
            assert len(uploads)==10 and uploads[-1][0].endswith('/transcribe')
            assert b'fLaC' in uploads[-1][2] and b'"translation"' not in uploads[-1][2]
            assert b'Protected' in original.read_bytes()
            print(image, 'opt-in generation, stopped timer and existing subtitle protection passed')
            print(image, 'audio-only submission, translation, safe recovery and deletion passed')
        finally:
            service.shutdown()
            service.server_close()
            if container_started:
                subprocess.run(['docker', 'rm', '-f', container], check=True, capture_output=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--image', default='stashapp/stash:v0.32.0')
    run(parser.parse_args().image)
