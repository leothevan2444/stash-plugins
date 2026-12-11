const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const locale = require('../plugins/moji-companion/locale.js');
const clientMod = require('../plugins/moji-companion/client.js');
const createRevisionHook = require('../plugins/moji-companion/revision.js');
const createStore = require('../plugins/moji-companion/store.js');

const helpers = { ...locale, ...clientMod, createRevisionHook };

test('normalizeBaseUrl and mixed-content reachability check', () => {
  assert.equal(clientMod.normalizeBaseUrl(' https://moji.example.com/app/// '), 'https://moji.example.com/app');
  assert.equal(clientMod.normalizeBaseUrl(''), '');
  assert.throws(() => clientMod.normalizeBaseUrl('ftp://moji.example.com'), { kind: 'INVALID_URL' });
  assert.throws(() => clientMod.normalizeBaseUrl('https://user:pass@moji.example.com'), { kind: 'INVALID_URL' });
  assert.throws(
    () => clientMod.validateBrowserReachability('http://192.168.1.10:8080', 'https:'),
    { kind: 'MIXED_CONTENT' }
  );
  assert.equal(
    clientMod.validateBrowserReachability('http://192.168.1.10:8080/', 'http:'),
    'http://192.168.1.10:8080'
  );
});

test('buildMojiUrl encodes path segments and query parameters safely', () => {
  assert.equal(
    clientMod.buildMojiUrl('https://moji.example.com/', '/performers/id with spaces'),
    'https://moji.example.com/performers/id%20with%20spaces'
  );
  assert.equal(
    clientMod.buildMojiUrl('https://moji.example.com/sub/', '/', { review: '1', 'review.performer': 'a/b' }),
    'https://moji.example.com/sub/?review=1&review.performer=a%2Fb'
  );
});

test('cleanPerformerIds and chunkIds preserve order, deduplicate, and bound to 100', () => {
  assert.deepEqual(clientMod.cleanPerformerIds(['', '  ', '2', '1', '2', null, 3, '1']), ['2', '1', '3']);
  assert.deepEqual(clientMod.chunkIds([]), []);
  const many = Array.from({ length: 205 }, (_, i) => `p-${i + 1}`);
  const batches = clientMod.chunkIds(many);
  assert.deepEqual(batches.map(b => b.length), [100, 100, 5]);
  assert.equal(batches[0][0], 'p-1');
  assert.equal(batches[2][4], 'p-205');
});

test('client sends ApiKey header, skips empty batches, and classifies HTTP/GraphQL errors', async () => {
  const calls = [];
  const client = clientMod.createClient({
    getLocation: () => ({ protocol: 'http:', origin: 'http://stash.local:9998' }),
    fetch: async (url, init) => {
      calls.push({ url, init });
      const body = JSON.parse(init.body);
      if (init.headers.ApiKey === 'bad-key') {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (init.headers.ApiKey === 'bad-origin') {
        return { ok: false, status: 403, json: async () => ({}) };
      }
      if (body.query.includes('UnknownField')) {
        return {
          ok: false,
          status: 422,
          json: async () => ({ errors: [{ message: 'Cannot query field "performerSubscriptionStates" on type "Query".' }] }),
        };
      }
      if (body.query.includes('ErrorCode')) {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            errors: [{
              message: 'too large',
              extensions: { code: 'PERFORMER_BATCH_TOO_LARGE', params: {}, correlationId: 'corr-42' },
            }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { performerSubscriptionStates: [{ performerId: '1', exists: true, subscribed: true }] } }),
      };
    },
  });

  // Empty ID list must not hit Moji.
  assert.deepEqual(await client.getPerformerStates({ moji_url: 'http://moji.local:8080', api_key: 'k' }, [' ', '']), []);
  assert.equal(calls.length, 0);

  const states = await client.getPerformerStates({ moji_url: 'http://moji.local:8080/', api_key: 'secret-key' }, ['1']);
  assert.equal(states.length, 1);
  assert.equal(calls[0].url, 'http://moji.local:8080/graphql');
  assert.equal(calls[0].init.headers.ApiKey, 'secret-key');
  assert.equal(calls[0].init.credentials, 'omit');

  await assert.rejects(
    () => client.requestGraphQL({ moji_url: 'http://moji.local:8080', api_key: 'bad-key' }, '{ health { ok } }'),
    { kind: 'UNAUTHORIZED' }
  );
  await assert.rejects(
    () => client.requestGraphQL({ moji_url: 'http://moji.local:8080', api_key: 'bad-origin' }, '{ health { ok } }'),
    { kind: 'FORBIDDEN' }
  );
  await assert.rejects(
    () => client.requestGraphQL({ moji_url: 'http://moji.local:8080' }, 'query UnknownField { x }'),
    { kind: 'VERSION_INCOMPATIBLE' }
  );
  await assert.rejects(
    () => client.requestGraphQL({ moji_url: 'http://moji.local:8080' }, 'query ErrorCode { x }'),
    err => err.kind === 'GRAPHQL_ERROR' && err.code === 'PERFORMER_BATCH_TOO_LARGE' && err.correlationId === 'corr-42'
  );
});

test('locale describes errors and statuses in English and Chinese', () => {
  const err403 = { kind: 'FORBIDDEN' };
  assert.match(locale.describeError('en-GB', err403, { origin: 'http://stash:9998' }), /http:\/\/stash:9998/);
  assert.match(locale.describeError('zh-CN', err403, { origin: 'http://stash:9998' }), /访问与认证/);
  const coded = { kind: 'GRAPHQL_ERROR', code: 'PERFORMER_BATCH_TOO_LARGE', correlationId: 'abc-1' };
  assert.match(locale.describeError('zh-CN', coded), /100 位演员.*abc-1/);
  assert.equal(locale.describeActivityStatus('zh-CN', 'NOT_CHECKED'), '尚未检查');
  assert.equal(locale.describeCheckStatus('en-US', 'INTERRUPTED'), 'Interrupted');
});

test('store coalesces visible performer queries in <=100 batches and preserves errors without faking unsubscribed', async () => {
  const mojiCalls = [];
  let failNextStates = false;
  const fetchMock = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === '/graphql') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { configuration: { plugins: { 'moji-companion': { moji_url: 'http://moji.local:8080', api_key: 'k' } } } },
        }),
      };
    }
    mojiCalls.push(body);
    if (failNextStates) {
      return { ok: false, status: 502, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          performerSubscriptionStates: body.variables.ids.map(id => ({
            performerId: id,
            exists: true,
            subscribed: Number(id) % 2 === 0,
            lastCheckedAt: null,
            nextCheckAt: null,
            pendingReviewCount: null,
            activity: { evaluationStatus: 'NOT_CHECKED', value: null, rank: null, lowerBound: false },
          })),
        },
      }),
    };
  };

  const store = createStore(helpers, {
    fetch: fetchMock,
    getLocation: () => ({ protocol: 'http:', origin: 'http://stash.local:9998' }),
  });

  await store.ensureConfig();
  for (let i = 1; i <= 150; i += 1) {
    store.queuePerformerState(String(i));
  }
  store.queuePerformerState('1'); // duplicate ignored
  await new Promise(resolve => setTimeout(resolve, 60));

  assert.equal(mojiCalls.length, 2);
  assert.equal(mojiCalls[0].variables.ids.length, 100);
  assert.equal(mojiCalls[1].variables.ids.length, 50);
  assert.equal(store.state.statesById['2'].data.subscribed, true);
  assert.equal(store.state.statesById['1'].data.subscribed, false);

  // Navigate and simulate Moji read failure: must NOT report subscribed=false.
  store.enterView('/performers?p=2');
  failNextStates = true;
  await store.fetchPerformerStatesNow(['999']);
  assert.equal(store.state.statesById['999'].data, null);
  assert.equal(store.state.statesById['999'].error.kind, 'HTTP_ERROR');

  store.dispose();
});

test('store reconciles authoritative state after mutation timeout', async () => {
  let serverSubscribed = false;
  const fetchMock = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === '/graphql') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { configuration: { plugins: { 'moji-companion': { moji_url: 'http://moji.local:8080', api_key: '' } } } },
        }),
      };
    }
    if (body.query.includes('subscribePerformer')) {
      // Simulate Stash update succeeding on server even though client timed out.
      serverSubscribed = true;
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          performerSubscriptionStates: [{
            performerId: '42',
            exists: true,
            subscribed: serverSubscribed,
            lastCheckedAt: null,
            nextCheckAt: null,
            pendingReviewCount: 0,
            activity: { evaluationStatus: 'NOT_CHECKED', value: null, rank: null, lowerBound: false },
          }],
        },
      }),
    };
  };

  const store = createStore(helpers, {
    fetch: fetchMock,
    getLocation: () => ({ protocol: 'http:', origin: 'http://stash.local:9998' }),
  });

  const result = await store.toggleSubscription('42', true);
  assert.equal(result.subscribed, true);
  assert.equal(store.state.statesById['42'].data.subscribed, true);
  assert.equal(store.state.statesById['42'].error, null);
  store.dispose();
});

test('revision hook falls back cleanly when useSyncExternalStore is absent (React 17)', () => {
  const react17 = {
    useState: React.useState,
    useLayoutEffect: React.useLayoutEffect,
  };
  let rev = 3;
  const store = { subscribe: () => () => {}, snapshot: () => rev };
  const useRevision = createRevisionHook(react17, store);
  function Probe() {
    return React.createElement('span', null, String(useRevision()));
  }
  assert.equal(renderToStaticMarkup(React.createElement(Probe)), '<span>3</span>');
});
