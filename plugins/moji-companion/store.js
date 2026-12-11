(function (root, factory) {
  'use strict';
  const createStore = factory();
  if (typeof module === 'object' && module.exports) module.exports = createStore;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), createStore };
})(globalThis, function () {
  'use strict';

  const PLUGIN_ID = 'moji-companion';
  const BATCH_WINDOW_MS = 20;

  async function stashGraphQL(fetchFn, query, variables = {}) {
    const response = await fetchFn('/graphql', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      throw new Error(`Stash returned HTTP ${response.status}.`);
    }
    const payload = await response.json();
    if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
      throw new Error(payload.errors[0]?.message || 'Stash GraphQL request failed.');
    }
    return payload?.data || {};
  }

  function normalizeConfig(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      moji_url: typeof source.moji_url === 'string' ? source.moji_url.trim() : '',
      api_key: typeof source.api_key === 'string' ? source.api_key.trim() : '',
    };
  }

  return function createStore(modules, deps = {}) {
    const fetchFn = deps.fetch || globalThis.fetch;
    const client = deps.client || modules.createClient({
      fetch: fetchFn,
      getLocation: deps.getLocation,
    });

    const listeners = new Set();
    let revision = 0;
    let configPromise = null;
    let batchTimer = null;
    const queuedIds = new Set();
    const inFlightIds = new Set();
    let configGeneration = 0;

    const state = {
      configLoaded: false,
      configLoading: false,
      configError: '',
      config: { moji_url: '', api_key: '' },
      connectionError: null,
      lastConnectedVersion: '',
      navSummary: null,
      navSummaryLoading: false,
      lastViewKey: '',
      statesById: Object.create(null), // id -> { loading, data, error, generation }
      mutatingById: Object.create(null), // id -> boolean
      detailById: Object.create(null), // id -> { loading, profile, activity, stats, statsLoading, statsError, error, generation }
      activeChecksById: Object.create(null), // id -> run object
    };

    function notify() {
      revision += 1;
      for (const listener of listeners) {
        try {
          listener();
        } catch (err) {
          console.error('Moji Companion listener error:', err);
        }
      }
    }

    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    function snapshot() {
      return revision;
    }

    function isConfigured() {
      return Boolean(state.config.moji_url);
    }

    function applyConfig(nextRaw, resetStates = false) {
      const next = normalizeConfig(nextRaw);
      const wasLoaded = state.configLoaded;
      const changed = next.moji_url !== state.config.moji_url || next.api_key !== state.config.api_key;
      state.config = next;
      state.configLoaded = true;
      state.configLoading = false;
      state.configError = '';
      if (changed || resetStates) {
        configGeneration += 1;
        state.connectionError = null;
        state.lastConnectedVersion = '';
        state.navSummary = null;
        state.statesById = Object.create(null);
        state.detailById = Object.create(null);
        state.activeChecksById = Object.create(null);
        queuedIds.clear();
        inFlightIds.clear();
      }
      if (!wasLoaded || changed || resetStates) {
        notify();
      }
    }

    async function ensureConfig(force = false) {
      if (state.configLoaded && !force) return state.config;
      if (configPromise && !force) return configPromise;
      state.configLoading = true;
      state.configError = '';
      notify();
      const promise = stashGraphQL(fetchFn, 'query MojiCompanionConfig { configuration { plugins } }')
        .then(data => {
          const pluginMap = data?.configuration?.plugins?.[PLUGIN_ID] || {};
          applyConfig(pluginMap);
          return state.config;
        })
        .catch(error => {
          state.configLoading = false;
          state.configError = error?.message || 'Failed to load Stash plugin settings.';
          notify();
          throw error;
        })
        .finally(() => {
          if (configPromise === promise) configPromise = null;
        });
      configPromise = promise;
      return promise;
    }

    async function saveConfig(patch) {
      const merged = normalizeConfig({ ...state.config, ...patch });
      // Validate URL before saving if non-empty.
      if (merged.moji_url) {
        merged.moji_url = modules.normalizeBaseUrl(merged.moji_url);
      }
      const data = await stashGraphQL(
        fetchFn,
        'mutation ConfigureMojiCompanion($plugin_id: ID!, $input: Map!) { configurePlugin(plugin_id: $plugin_id, input: $input) }',
        { plugin_id: PLUGIN_ID, input: merged }
      );
      const saved = data?.configurePlugin || merged;
      applyConfig(saved, true);
      return state.config;
    }

    async function testConnection(overrideConfig = null) {
      const target = overrideConfig ? normalizeConfig(overrideConfig) : state.config;
      try {
        const result = await client.testConnection(target);
        if (!overrideConfig) {
          state.connectionError = null;
          state.lastConnectedVersion = result?.version || '';
          notify();
        }
        return result;
      } catch (error) {
        if (!overrideConfig) {
          state.connectionError = error;
          notify();
        }
        throw error;
      }
    }

    function enterView(viewKey) {
      if (!viewKey || viewKey === state.lastViewKey) return;
      state.lastViewKey = viewKey;
      // Clear cached card states on route navigation so returning to a list fetches fresh statuses.
      state.statesById = Object.create(null);
      queuedIds.clear();
      inFlightIds.clear();
      notify();
    }

    async function fetchPerformerStatesNow(ids, options = {}) {
      const cleaned = modules.cleanPerformerIds(ids);
      if (cleaned.length === 0) return [];
      await ensureConfig().catch(() => null);
      if (!isConfigured()) return [];

      const generation = configGeneration;
      const toFetch = options.force
        ? cleaned
        : cleaned.filter(id => !inFlightIds.has(id) && (!state.statesById[id]?.data || state.statesById[id]?.generation !== generation));
      if (toFetch.length === 0) return [];

      for (const id of toFetch) {
        const existing = state.statesById[id];
        inFlightIds.add(id);
        state.statesById[id] = {
          loading: true,
          data: existing?.generation === generation ? (existing.data ?? null) : null,
          error: null,
          generation,
        };
      }
      notify();

      try {
        const list = await client.getPerformerStates(state.config, toFetch);
        if (generation !== configGeneration) return [];
        const byId = new Map(list.map(item => [String(item.performerId), item]));
        state.connectionError = null;
        for (const id of toFetch) {
          const item = byId.get(id) || {
            performerId: id,
            exists: false,
            subscribed: false,
            lastCheckedAt: null,
            nextCheckAt: null,
            pendingReviewCount: null,
            activity: null,
          };
          state.statesById[id] = {
            loading: false,
            data: item,
            error: null,
            generation,
          };
        }
        notify();
        return list;
      } catch (error) {
        if (generation !== configGeneration) return [];
        state.connectionError = error;
        // Preserve error state and never fabricate subscribed=false when reads fail.
        for (const id of toFetch) {
          const prev = state.statesById[id];
          state.statesById[id] = {
            loading: false,
            data: prev?.generation === generation ? (prev.data ?? null) : null,
            error,
            generation,
          };
        }
        notify();
        return [];
      } finally {
        for (const id of toFetch) inFlightIds.delete(id);
      }
    }

    function queuePerformerState(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return;
      if (state.configLoaded && !isConfigured()) return;
      const entry = state.statesById[cleanId];
      if (entry && entry.generation === configGeneration && (entry.loading || entry.data || entry.error)) {
        return;
      }
      if (inFlightIds.has(cleanId) || queuedIds.has(cleanId)) return;
      queuedIds.add(cleanId);
      if (!batchTimer) {
        batchTimer = setTimeout(() => {
          batchTimer = null;
          const batch = [...queuedIds];
          queuedIds.clear();
          void fetchPerformerStatesNow(batch);
        }, BATCH_WINDOW_MS);
      }
    }

    async function toggleSubscription(id, targetSubscribed) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return null;
      await ensureConfig();
      if (!isConfigured()) {
        const err = Object.assign(new Error('Moji URL is not configured.'), { kind: 'UNCONFIGURED' });
        throw err;
      }
      const generation = configGeneration;
      state.mutatingById[cleanId] = true;
      notify();

      let mutationError = null;
      try {
        if (targetSubscribed) {
          await client.subscribePerformer(state.config, cleanId);
        } else {
          await client.unsubscribePerformer(state.config, cleanId);
        }
      } catch (error) {
        mutationError = error;
      }

      // Always re-query authoritative performer state after subscribe/unsubscribe,
      // because a timeout or network blip may still have changed Stash.
      let reconciledState = null;
      let verifyError = null;
      try {
        const list = await client.getPerformerStates(state.config, [cleanId]);
        reconciledState = list.find(item => String(item.performerId) === cleanId) || null;
        if (generation === configGeneration && reconciledState) {
          state.connectionError = null;
          state.statesById[cleanId] = {
            loading: false,
            data: reconciledState,
            error: null,
            generation,
          };
          if (state.detailById[cleanId]?.profile) {
            state.detailById[cleanId] = {
              ...state.detailById[cleanId],
              profile: {
                ...state.detailById[cleanId].profile,
                subscribed: Boolean(reconciledState.subscribed),
              },
            };
          }
        }
      } catch (err) {
        verifyError = err;
        if (generation === configGeneration) {
          state.connectionError = err;
          state.statesById[cleanId] = {
            loading: false,
            data: state.statesById[cleanId]?.data || null,
            error: err,
            generation,
          };
        }
      } finally {
        delete state.mutatingById[cleanId];
        notify();
      }

      if (mutationError) {
        if (reconciledState && reconciledState.exists && reconciledState.subscribed === Boolean(targetSubscribed)) {
          return reconciledState;
        }
        throw mutationError;
      }
      if (verifyError) throw verifyError;
      return reconciledState;
    }

    async function loadPerformerDetail(id, options = {}) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return null;
      await ensureConfig();
      if (!isConfigured()) return null;

      const generation = configGeneration;
      const existing = state.detailById[cleanId];
      if (!options.force && existing && existing.generation === generation && existing.loading) {
        return null;
      }

      state.detailById[cleanId] = {
        ...(existing && existing.generation === generation ? existing : {}),
        loading: true,
        error: null,
        generation,
      };
      notify();

      try {
        const data = await client.getPerformerProfileAndState(state.config, cleanId);
        if (generation !== configGeneration) return null;
        const states = Array.isArray(data.performerSubscriptionStates) ? data.performerSubscriptionStates : [];
        const perfState = states.find(item => String(item.performerId) === cleanId) || null;
        if (perfState) {
          state.statesById[cleanId] = {
            loading: false,
            data: perfState,
            error: null,
            generation,
          };
        }
        state.connectionError = null;
        state.detailById[cleanId] = {
          ...(state.detailById[cleanId] || {}),
          loading: false,
          profile: data?.stashPerformerProfile?.performer || null,
          activity: data?.subscriptionCheckActivity || null,
          error: null,
          generation,
        };
        notify();
        return state.detailById[cleanId];
      } catch (error) {
        if (generation !== configGeneration) return null;
        state.connectionError = error;
        state.detailById[cleanId] = {
          ...(state.detailById[cleanId] || {}),
          loading: false,
          error,
          generation,
        };
        notify();
        throw error;
      }
    }

    async function loadPerformerStats(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return null;
      await ensureConfig();
      if (!isConfigured()) return null;
      const generation = configGeneration;
      state.detailById[cleanId] = {
        ...(state.detailById[cleanId] || {}),
        statsLoading: true,
        statsError: null,
        generation,
      };
      notify();
      try {
        const data = await client.getPerformerDetailStats(state.config, cleanId);
        if (generation !== configGeneration) return null;
        state.detailById[cleanId] = {
          ...(state.detailById[cleanId] || {}),
          statsLoading: false,
          stats: data?.stashPerformerDetail || null,
          statsError: null,
          generation,
        };
        notify();
        return state.detailById[cleanId].stats;
      } catch (error) {
        if (generation !== configGeneration) return null;
        state.detailById[cleanId] = {
          ...(state.detailById[cleanId] || {}),
          statsLoading: false,
          statsError: error,
          generation,
        };
        notify();
        throw error;
      }
    }

    async function startCheck(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return null;
      await ensureConfig();
      const generation = configGeneration;
      const data = await client.startSubscriptionCheck(state.config, [cleanId]);
      const run = data?.startSubscriptionCheck || null;
      if (generation === configGeneration && run) {
        state.activeChecksById[cleanId] = run;
        notify();
      }
      return run;
    }

    async function refreshCheck(performerId, runId) {
      const cleanId = String(performerId || '').trim();
      const cleanRun = String(runId || '').trim();
      if (!cleanId || !cleanRun) return null;
      await ensureConfig();
      const generation = configGeneration;
      const data = await client.getSubscriptionCheck(state.config, cleanRun);
      const run = data?.subscriptionCheck || null;
      if (generation === configGeneration && run) {
        state.activeChecksById[cleanId] = run;
        notify();
      }
      return run;
    }

    async function loadNavSummary() {
      await ensureConfig().catch(() => null);
      if (!isConfigured()) return null;
      const generation = configGeneration;
      state.navSummaryLoading = true;
      notify();
      try {
        const data = await client.getNavSummary(state.config);
        if (generation !== configGeneration) return null;
        state.connectionError = null;
        state.navSummary = {
          tasks: data?.homeTaskSnapshot?.total ?? null,
          attention: data?.homeTaskSnapshot?.attention ?? null,
          reviews: data?.releaseWorkSummary?.pendingCount ?? null,
          upcoming: data?.releaseWorkSummary?.upcomingCount ?? null,
          subscriptions: data?.performerWorkspace?.filterCounts?.subscribed ?? null,
        };
        return state.navSummary;
      } catch (error) {
        if (generation === configGeneration) {
          state.connectionError = error;
        }
        return null;
      } finally {
        if (generation === configGeneration) {
          state.navSummaryLoading = false;
          notify();
        }
      }
    }

    function dispose() {
      if (batchTimer) {
        clearTimeout(batchTimer);
        batchTimer = null;
      }
      queuedIds.clear();
      listeners.clear();
    }

    return {
      state,
      subscribe,
      snapshot,
      isConfigured,
      applyConfig,
      ensureConfig,
      saveConfig,
      testConnection,
      loadNavSummary,
      enterView,
      queuePerformerState,
      fetchPerformerStatesNow,
      toggleSubscription,
      loadPerformerDetail,
      loadPerformerStats,
      startCheck,
      refreshCheck,
      dispose,
    };
  };
});
