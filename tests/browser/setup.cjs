module.exports = async function setup(config) {
  const baseURL = config.projects[0].use.baseURL;
  async function gql(query, variables = {}) {
    const response = await fetch(`${baseURL}/graphql`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) throw new Error(`Stash returned HTTP ${response.status}`);
    const result = await response.json();
    if (result.errors) throw new Error(JSON.stringify(result.errors));
    return result.data;
  }
  const { systemStatus, version } = await gql('{ systemStatus { status } version { version } }');
  if (!['v0.31.1', 'v0.32.0'].includes(version.version)) {
    throw new Error('Browser tests require a validated Stash version: v0.31.1 or v0.32.0');
  }
  if (systemStatus.status === 'SETUP') {
    await gql('mutation($input: SetupInput!) { setup(input: $input) }', { input: {
      configLocation: '/root/.stash/config.yml', stashes: [{ path: '/data', excludeVideo: false, excludeImage: true }],
      databaseFile: '/root/.stash/stash-go.sqlite', generatedLocation: '/generated', cacheLocation: '/cache',
      storeBlobsInDatabase: false, blobsLocation: '/blobs',
    } });
  } else if (systemStatus.status !== 'OK') {
    throw new Error(`Stash is not ready: ${systemStatus.status}`);
  }
  await gql('mutation { reloadPlugins }');
  const { plugins } = await gql('{ plugins { id enabled } }');
  for (const id of ['jav-enhancer', 'metadata-translator', 'moji-companion', 'whisperjav-headless-companion']) {
    if (!plugins.some(plugin => plugin.id === id && plugin.enabled)) {
      throw new Error(`Required test plugin is unavailable or disabled: ${id}`);
    }
  }
};
