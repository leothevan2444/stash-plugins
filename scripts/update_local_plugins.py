"""Reload source-mounted plugins or update installed packages in local Stash instances."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.request

import yaml

ROOT = Path(__file__).resolve().parents[1]
SOURCE_URL = 'http://source:8080/main/index.yml'
PLUGINS = '{plugins{id name version enabled}}'
PACKAGES = '{installedPackages(type:Plugin){package_id version sourceURL}}'
RELOAD = 'mutation{reloadPlugins}'
UPDATE = 'mutation($packages:[PackageSpecInput!]!){updatePackages(type:Plugin,packages:$packages)}'
JOB = 'query($id:ID!){findJob(input:{id:$id}){status error}}'


class UpdateError(Exception):
    pass


def graphql(url, query, variables=None):
    request = urllib.request.Request(url + '/graphql',
        data=json.dumps({'query': query, 'variables': variables or {}}).encode(),
        headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.load(response)
    except urllib.error.HTTPError as error:
        raise UpdateError(f'{url}: Stash returned HTTP {error.code}. Check local access/authentication settings.') from error
    if result.get('errors'):
        raise UpdateError('; '.join(error.get('message', 'GraphQL request failed.') for error in result['errors']))
    if not isinstance(result.get('data'), dict):
        raise UpdateError(f'{url}: Stash returned no GraphQL data.')
    return result['data']


def instance_url(instance):
    service = 'stash-' + instance
    command = ['docker', 'compose', '--env-file', 'dev/.env', '-f', 'dev/compose.yml',
               '--profile', 'acceptance', 'port', service, '9999']
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=True)
    addresses = result.stdout.strip().splitlines()
    if not addresses:
        raise UpdateError(f'{service} has no published port. Start it with make {"dev" if instance == "dev" else "accept"}.')
    host, port = addresses[0].rsplit(':', 1)
    if host in ('0.0.0.0', '[::]'):
        host = '127.0.0.1'
    return f'http://{host}:{int(port)}'


def manifests(root):
    result = {}
    for path in sorted((root / 'plugins').glob('*/*.yml')):
        if path.parent.name != path.stem:
            raise UpdateError(f'Invalid plugin manifest: {path}')
        data = yaml.safe_load(path.read_text())
        result[path.stem] = data['version']
    return result


def plugin_map(request):
    return {plugin['id']: plugin for plugin in request(PLUGINS)['plugins']}


def verify_plugins(before, after, expected):
    for plugin_id, previous in before.items():
        if plugin_id in after and after[plugin_id]['enabled'] != previous['enabled']:
            raise UpdateError(f'{plugin_id}: enabled state changed during update; inspect the local instance.')
    for plugin_id, version in expected.items():
        if plugin_id not in after or after[plugin_id]['version'] != version:
            raise UpdateError(f'{plugin_id}: expected manifest version {version} after reload.')


def update_dev(request, expected):
    before = plugin_map(request)
    if request(RELOAD).get('reloadPlugins') is not True:
        raise UpdateError('Stash did not confirm plugin reload.')
    after = plugin_map(request)
    verify_plugins(before, after, expected)
    for plugin_id in expected:
        plugin = after[plugin_id]
        print(f'  {plugin_id}: source reloaded, v{plugin["version"]} ({"enabled" if plugin["enabled"] else "disabled"})')


def wait_for_job(request, job_id, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = request(JOB, {'id': job_id})['findJob']
        if job:
            if job['status'] == 'FINISHED':
                return
            if job['status'] in ('FAILED', 'CANCELLED'):
                raise UpdateError(f'Package update job {job_id} {job["status"].lower()}: {job.get("error") or "no details"}')
        time.sleep(0.3)
    raise UpdateError(f'Package update job {job_id} did not finish within {timeout:g}s; inspect the native task queue before retrying.')


def update_accept(request, expected, index, timeout):
    before = plugin_map(request)
    installed = {package['package_id']: package for package in request(PACKAGES)['installedPackages']}
    targets = {}
    for plugin_id in expected:
        package = installed.get(plugin_id)
        if package is None:
            print(f'  {plugin_id}: not installed; skipped (install it from {SOURCE_URL} first)')
            continue
        if package['sourceURL'] != SOURCE_URL:
            raise UpdateError(f'{plugin_id} is installed from another source; no source switching is performed. Install it from {SOURCE_URL} first.')
        if plugin_id not in index:
            raise UpdateError(f'{plugin_id} is absent from the built local index. Run make build.')
        targets[plugin_id] = index[plugin_id]['version']
    changed = [plugin_id for plugin_id, version in targets.items() if installed[plugin_id]['version'] != version]
    if changed:
        print('  Updating ZIP packages: ' + ', '.join(changed), flush=True)
        result = request(UPDATE, {'packages': [{'id': plugin_id, 'sourceURL': SOURCE_URL} for plugin_id in changed]})
        job_id = result.get('updatePackages')
        if not job_id:
            raise UpdateError('Stash did not return a package update job.')
        print(f'  Native package update job: {job_id}', flush=True)
        wait_for_job(request, job_id, timeout)
    else:
        print('  No installed local package needs a version update.')
    if request(RELOAD).get('reloadPlugins') is not True:
        raise UpdateError('Stash did not confirm plugin reload.')
    after = plugin_map(request)
    verify_plugins(before, after, {plugin_id: expected[plugin_id] for plugin_id in targets})
    packages = {package['package_id']: package for package in request(PACKAGES)['installedPackages']}
    for plugin_id, version in targets.items():
        current = packages.get(plugin_id)
        if not current or current['sourceURL'] != SOURCE_URL or current['version'] != version:
            raise UpdateError(f'{plugin_id}: installed package does not match the built local index.')
        state = 'enabled' if after[plugin_id]['enabled'] else 'disabled'
        print(f'  {plugin_id}: {installed[plugin_id]["version"]} -> {version} ({state})')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('instance', choices=('dev', 'accept', 'all'))
    parser.add_argument('--timeout', type=float, default=120, help='Maximum wait for the native package-update job, in seconds')
    args = parser.parse_args()
    if args.timeout <= 0:
        parser.error('--timeout must be positive')
    try:
        expected = manifests(ROOT)
        instances = ('dev', 'accept') if args.instance == 'all' else (args.instance,)
        for instance in instances:
            url = instance_url(instance)
            print(f'Updating {instance} instance: {url}', flush=True)
            request = lambda query, variables=None: graphql(url, query, variables)
            if instance == 'dev':
                update_dev(request, expected)
            else:
                index = yaml.safe_load((ROOT / '_site/main/index.yml').read_text()) or []
                update_accept(request, expected, {entry['id']: entry for entry in index}, args.timeout)
        print('Local plugin update complete. Enabled states were preserved; no translation operation was invoked.')
        print('Refresh the browser to load updated UI scripts and styles.')
    except (UpdateError, OSError, ValueError, KeyError, TypeError, yaml.YAMLError, subprocess.CalledProcessError) as error:
        detail = (error.stderr or str(error)) if isinstance(error, subprocess.CalledProcessError) else str(error)
        print(f'Update failed: {detail}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
