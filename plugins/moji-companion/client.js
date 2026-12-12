(function (root, factory) {
  'use strict';
  const helpers = factory();
  if (typeof module === 'object' && module.exports) module.exports = helpers;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), ...helpers };
})(globalThis, function () {
  'use strict';

  const MAX_PERFORMER_BATCH = 100;
  const DEFAULT_TIMEOUT_MS = 15000;

  function makeError(kind, message, extras = {}) {
    return Object.assign(new Error(message || kind), { kind, ...extras });
  }

  function normalizeBaseUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw makeError('INVALID_URL', 'Invalid Moji URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw makeError('INVALID_URL', 'Moji URL must use http or https.');
    }
    if (parsed.username || parsed.password) {
      throw makeError('INVALID_URL', 'Moji URL must not embed credentials.');
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  }

  function validateBrowserReachability(baseUrl, pageProtocol) {
    if (!baseUrl) throw makeError('UNCONFIGURED', 'Moji URL is not configured.');
    const normalized = normalizeBaseUrl(baseUrl);
    if (String(pageProtocol || '').toLowerCase() === 'https:' && normalized.startsWith('http://')) {
      throw makeError('MIXED_CONTENT', 'HTTPS page cannot request HTTP Moji directly.');
    }
    return normalized;
  }

  function buildMojiUrl(baseUrl, path = '/', query = null) {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) return '';
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${normalized}${cleanPath}`);
    if (query && typeof query === 'object') {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  function cleanPerformerIds(ids) {
    const seen = new Set();
    const cleaned = [];
    for (const raw of Array.isArray(ids) ? ids : []) {
      const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
      if (!value || seen.has(value)) continue;
      seen.add(value);
      cleaned.push(value);
    }
    return cleaned;
  }

  function chunkIds(ids, limit = MAX_PERFORMER_BATCH) {
    const size = Math.max(1, Math.min(MAX_PERFORMER_BATCH, limit));
    const cleaned = cleanPerformerIds(ids);
    const batches = [];
    for (let index = 0; index < cleaned.length; index += size) {
      batches.push(cleaned.slice(index, index + size));
    }
    return batches;
  }

  function isSchemaFieldError(graphQLError) {
    const message = String(graphQLError?.message || '');
    const code = String(graphQLError?.extensions?.code || '');
    return code === 'GRAPHQL_VALIDATION_FAILED'
      || /Cannot query field /i.test(message)
      || /Unknown argument /i.test(message)
      || /Unknown type /i.test(message);
  }

  const QUERIES = {
    CONNECTION_CHECK: `query CompanionConnectionCheck {
      health { ok message }
      version
      settingsStatus {
        stash { configured ready }
        jackett { configured ready }
        qbittorrent { configured ready }
      }
    }`,
    NAV_SUMMARY: `query CompanionNavSummary {
      homeTaskSnapshot {
        total
        attention
      }
      releaseWorkSummary {
        pendingCount
        upcomingCount
      }
      performerWorkspace(page: 1, pageSize: 1, options: { filter: SUBSCRIBED }) {
        filterCounts {
          subscribed
        }
      }
    }`,
    PERFORMER_STATES: `query PerformerStates($ids: [ID!]!) {
      performerSubscriptionStates(ids: $ids) {
        performerId
        exists
        subscribed
        lastCheckedAt
        nextCheckAt
        pendingReviewCount
        activity {
          evaluationStatus
          value
          rank
          lowerBound
          observedAt
          lastSuccessAt
        }
      }
    }`,
    PERFORMER_PROFILE_AND_STATE: `query PerformerProfileAndState($id: ID!, $ids: [ID!]!) {
      stashPerformerProfile(id: $id) {
        performer {
          id
          name
          aliasList
          favorite
          imagePath
          sceneCount
          subscribed
        }
      }
      performerSubscriptionStates(ids: $ids) {
        performerId
        exists
        subscribed
        lastCheckedAt
        nextCheckAt
        pendingReviewCount
        activity {
          evaluationStatus
          value
          rank
          lowerBound
          observedAt
          lastSuccessAt
        }
      }
      subscriptionCheckActivity(ids: $ids) {
        activeCount
        allRunId
        performers {
          performerId
          runId
          status
        }
      }
    }`,
    PERFORMER_DETAIL_STATS: `query PerformerDetailStats($id: ID!) {
      stashPerformerDetail(id: $id) {
        latestRelease {
          code
          title
          date
        }
        matchedStashBox {
          name
          endpoint
          performerId
          performerName
        }
        totalSceneCount
        stashSceneCount
        stashBoxSceneCount
        dedupedSceneCount
        activeTaskCount
        sceneStatsComplete
        sceneStatsStale
      }
    }`,
    SUBSCRIBE_PERFORMER: `mutation SubscribePerformer($id: ID!) {
      subscribePerformer(stashPerformerID: $id) {
        performer {
          id
          name
          subscribed
        }
        lastCheckedAt
        activity {
          evaluationStatus
          value
          rank
          lowerBound
          observedAt
          lastSuccessAt
        }
      }
    }`,
    UNSUBSCRIBE_PERFORMER: `mutation UnsubscribePerformer($id: ID!) {
      unsubscribePerformer(stashPerformerID: $id)
    }`,
    START_SUBSCRIPTION_CHECK: `mutation StartSubscriptionCheck($ids: [ID!]) {
      startSubscriptionCheck(ids: $ids) {
        id
        trigger
        scope
        status
        startedAt
        finishedAt
        error
        totalCount
        completedCount
        succeededCount
        failedCount
        skippedCount
        items {
          performerId
          name
          status
          error
          startedAt
          finishedAt
          details {
            phase
            catalogStatus
            catalogErrorCode
            newCount
            knownCount
            upcomingCount
            inLibraryCount
            queuedCount
            reviewCount
            skippedCount
            creationFailedCount
          }
        }
      }
    }`,
    SUBSCRIPTION_CHECK: `query SubscriptionCheck($id: ID!) {
      subscriptionCheck(id: $id) {
        id
        trigger
        scope
        status
        startedAt
        finishedAt
        error
        totalCount
        completedCount
        succeededCount
        failedCount
        skippedCount
        items {
          performerId
          name
          status
          error
          startedAt
          finishedAt
          details {
            phase
            catalogStatus
            catalogErrorCode
            newCount
            knownCount
            upcomingCount
            inLibraryCount
            queuedCount
            reviewCount
            skippedCount
            creationFailedCount
          }
        }
      }
    }`,
  };

  function createClient(deps = {}) {
    const fetchFn = deps.fetch || globalThis.fetch;
    const getLocation = deps.getLocation || (() => globalThis.location);

    async function requestGraphQL(config, query, variables = {}, options = {}) {
      const loc = getLocation();
      const baseUrl = validateBrowserReachability(config?.moji_url, loc?.protocol);
      const endpoint = `${baseUrl}/graphql`;
      const headers = { 'Content-Type': 'application/json' };
      const apiKey = String(config?.api_key || '').trim();
      if (apiKey) headers.ApiKey = apiKey;

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

      let response;
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          mode: 'cors',
          credentials: 'omit',
          headers,
          body: JSON.stringify({ query, variables }),
          signal: controller ? controller.signal : undefined,
        });
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw makeError('TIMEOUT', 'Moji request timed out.');
        }
        throw makeError('NETWORK_ERROR', 'Unable to reach Moji.');
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (response.status === 401) {
        throw makeError('UNAUTHORIZED', 'Moji authentication failed (401).', { status: 401 });
      }
      if (response.status === 403) {
        throw makeError('FORBIDDEN', 'Moji denied access (403).', { status: 403 });
      }

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
        const first = payload.errors[0] || {};
        if (isSchemaFieldError(first)) {
          throw makeError('VERSION_INCOMPATIBLE', first.message || 'Incompatible Moji GraphQL schema.');
        }
        const extensions = first.extensions && typeof first.extensions === 'object' ? first.extensions : {};
        throw makeError('GRAPHQL_ERROR', first.message || 'Moji GraphQL error.', {
          code: typeof extensions.code === 'string' ? extensions.code : '',
          params: extensions.params && typeof extensions.params === 'object' ? extensions.params : {},
          correlationId: typeof extensions.correlationId === 'string' ? extensions.correlationId : '',
        });
      }

      if (!response.ok) {
        throw makeError('HTTP_ERROR', `Moji returned HTTP ${response.status}.`, { status: response.status });
      }

      if (!payload || typeof payload.data !== 'object' || payload.data === null) {
        throw makeError('HTTP_ERROR', 'Moji returned an invalid or empty JSON response.', { status: response.status });
      }
      return payload.data;
    }

    async function testConnection(config) {
      const data = await requestGraphQL(config, QUERIES.CONNECTION_CHECK);
      // Verify the Companion batch state query field exists in this Moji version.
      await requestGraphQL(config, QUERIES.PERFORMER_STATES, { ids: [] });
      return data;
    }

    async function getPerformerStates(config, ids) {
      const batches = chunkIds(ids, MAX_PERFORMER_BATCH);
      if (batches.length === 0) return [];
      const results = [];
      for (const batch of batches) {
        const data = await requestGraphQL(config, QUERIES.PERFORMER_STATES, { ids: batch });
        const list = Array.isArray(data.performerSubscriptionStates) ? data.performerSubscriptionStates : [];
        results.push(...list);
      }
      return results;
    }

    function getPerformerProfileAndState(config, id) {
      const cleanId = String(id || '').trim();
      return requestGraphQL(config, QUERIES.PERFORMER_PROFILE_AND_STATE, { id: cleanId, ids: [cleanId] });
    }

    function getPerformerDetailStats(config, id) {
      return requestGraphQL(config, QUERIES.PERFORMER_DETAIL_STATS, { id: String(id || '').trim() });
    }

    function subscribePerformer(config, id) {
      return requestGraphQL(config, QUERIES.SUBSCRIBE_PERFORMER, { id: String(id || '').trim() });
    }

    function unsubscribePerformer(config, id) {
      return requestGraphQL(config, QUERIES.UNSUBSCRIBE_PERFORMER, { id: String(id || '').trim() });
    }

    function startSubscriptionCheck(config, ids) {
      const cleaned = cleanPerformerIds(ids);
      return requestGraphQL(config, QUERIES.START_SUBSCRIPTION_CHECK, { ids: cleaned.length ? cleaned : null }, { timeoutMs: 20000 });
    }

    function getSubscriptionCheck(config, id) {
      return requestGraphQL(config, QUERIES.SUBSCRIPTION_CHECK, { id: String(id || '').trim() });
    }

    function getNavSummary(config) {
      return requestGraphQL(config, QUERIES.NAV_SUMMARY, {}, { timeoutMs: 8000 });
    }

    return {
      requestGraphQL,
      testConnection,
      getNavSummary,
      getPerformerStates,
      getPerformerProfileAndState,
      getPerformerDetailStats,
      subscribePerformer,
      unsubscribePerformer,
      startSubscriptionCheck,
      getSubscriptionCheck,
    };
  }

  return {
    MAX_PERFORMER_BATCH,
    QUERIES,
    normalizeBaseUrl,
    validateBrowserReachability,
    buildMojiUrl,
    cleanPerformerIds,
    chunkIds,
    createClient,
  };
});
