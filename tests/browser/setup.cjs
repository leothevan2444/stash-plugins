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
  if (version.version !== 'v0.32.0') throw new Error('Browser tests require Stash v0.32.0');
  if (systemStatus.status === 'SETUP') {
    await gql('mutation($input: SetupInput!) { setup(input: $input) }', { input: {
      configLocation: '/config/config.yml', stashes: [{ path: '/data', excludeVideo: false, excludeImage: true }],
      databaseFile: '/config/stash-go.sqlite', generatedLocation: '/config/generated', cacheLocation: '/config/cache',
      storeBlobsInDatabase: false, blobsLocation: '/config/blobs',
    } });
  } else if (systemStatus.status !== 'OK') {
    throw new Error(`Stash is not ready: ${systemStatus.status}`);
  }
  await gql('mutation { reloadPlugins }');
};
