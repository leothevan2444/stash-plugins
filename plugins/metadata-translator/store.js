(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createStore = factory;
})(globalThis, function createStore(helpers, rpc, storage, events) {
  'use strict';
  if (arguments.length < 3) storage = globalThis.localStorage;
  const { locale, hash, keyID } = helpers;
  const sourceHashes = new WeakMap();
  const records = new Map(), interests = new Map(), listeners = new Set(), requested = new Set(), attempted = new Set();
  let revision = 0, initialized, timer, flushing = false;
  let show = false; try { show = storage?.getItem('metadata-translator.show') === 'true'; } catch { /* Storage is optional. */ }
  const state = { show, config: null, uiLocale: 'en', error: '', loading: false, generation: 0 };
  const notify = () => { revision++; for (const fn of listeners) fn(); };
  const automatic = () => !!(state.config?.auto_translate && state.config.base_url && state.config.model);
  const workState = entry => entry?.work_state || entry?.state;
  const trackedWork = () => [...records.values()].some(entry => ['queued', 'running'].includes(workState(entry)));
  const detailInterests = new Set();
  const canRead = () => state.show || automatic() || trackedWork() || detailInterests.size > 0;
  function target() { try { return locale(!state.config?.language || state.config.language === 'interface' ? state.uiLocale : state.config.language); } catch { return 'en'; } }
  const tagFields = () => [...(state.config?.tag_fields || [])];
  const isTag = field => field === 'name' || field === 'description';
  function fields() { return [...(state.config?.fields || ['title', 'details'])]; }
  function key(scene, field) {
    let fields = sourceHashes.get(scene); if (!fields) { fields = {}; sourceHashes.set(scene, fields); }
    const value = scene[field] || '';
    if (!fields[field] || fields[field].value !== value) fields[field] = { value, hash: hash(value) };
    return { ...(isTag(field) ? { entity_type: 'tag' } : {}), entity_id: String(scene.id), field, source_hash: fields[field].hash, target_locale: target() };
  }
  function flushSoon() { if (!timer) timer = setTimeout(() => { timer = null; void flush(); }, 30); }
  function revalidate() { for (const keys of interests.values()) for (const k of keys) requested.add(keyID(k)); flushSoon(); }
  async function flush() {
    if (flushing || !canRead() || globalThis.document?.hidden) return;
    const active = new Map(); for (const keys of interests.values()) for (const k of keys) active.set(keyID(k), k);
    const keys = [...requested].filter(id => active.has(id)).slice(0, 200).map(id => active.get(id));
    if (!keys.length) { requested.clear(); return; }
    const generation = state.generation, targetLocale = target();
    keys.forEach(k => requested.delete(keyID(k))); flushing = true; state.loading = true; notify();
    try {
      const result = await rpc('translations.lookup', { keys });
      if (generation !== state.generation) return;
      for (const entry of result) records.set(keyID(entry.key), entry);
      if (records.size > 2000) for (const id of records.keys()) { if (records.size <= 2000) break; if (!active.has(id)) records.delete(id); }
      state.error = '';
      if (automatic()) {
        const scenes = new Map();
        for (const entry of result) {
          const id = keyID(entry.key);
          if (entry.state !== 'ready' && !['queued', 'running'].includes(workState(entry)) && [...fields(), ...tagFields()].includes(entry.key.field) && !attempted.has(id) && active.has(id)) {
            attempted.add(id);
            const tag = entry.key.entity_type === 'tag', key = JSON.stringify([tag, entry.key.entity_id]);
            if (!scenes.has(key)) scenes.set(key, { tag, id: entry.key.entity_id, selected: new Set() });
            scenes.get(key).selected.add(entry.key.field);
          }
        }
        const batches = new Map();
        for (const { id, selected, tag } of scenes.values()) {
          const fields = (tag ? tagFields() : ['title', 'details']).filter(field => selected.has(field)), signature = fields.join(',');
          if (!batches.has(signature)) batches.set(signature, { ...(tag ? { entity_type: 'tag' } : {}), ids: [], fields, target_locale: targetLocale, automatic: true });
          batches.get(signature).ids.push(id);
        }
        for (const batch of batches.values()) for (let i = 0; i < batch.ids.length; i += 100) {
          const payload = { ...batch, ids: batch.ids.slice(i, i + 100) };
          if (generation !== state.generation || !automatic()) break;
          const response = await rpc('jobs.submit', payload);
          markWork(response.pending_keys);
          if (response.dispatch_error) state.error = response.dispatch_error;
          for (const k of keys) requested.add(keyID(k));
        }
      }
    } catch (error) { state.error = error.message; }
    finally { flushing = false; state.loading = false; notify(); if (requested.size) flushSoon(); }
  }
  function watch(token, scene, selected, detail = false) {
    if (detail) detailInterests.add(token);
    if (!canRead()) return () => {};
    const keys = selected.filter(field => typeof scene[field] === 'string' && scene[field].trim()).map(field => key(scene, field));
    interests.set(token, keys); for (const k of keys) requested.add(keyID(k)); flushSoon();
    return () => { interests.delete(token); detailInterests.delete(token); };
  }
  function setShow(value, persist = true) {
    state.show = value; state.generation++;
    if (persist) try { storage?.setItem('metadata-translator.show', String(value)); } catch { /* Storage is optional. */ }
    interests.clear(); requested.clear(); notify();
  }
  let currentView;
  function enterView(view) {
    if (view === currentView) return;
    currentView = view; state.generation++; attempted.clear(); interests.clear(); requested.clear(); notify();
  }
  async function ensure() {
    if (!initialized) initialized = rpc('settings.get', {}).then(result => { state.config = result.config; state.error = ''; notify(); return result; }).catch(error => { state.error = error.message; initialized = null; notify(); });
    return initialized;
  }
  function configure(config) {
    const old = state.config;
    if (old && ['base_url', 'model', 'custom_prompt', 'request_parameters', 'auto_translate'].some(field => old[field] !== config[field])) attempted.clear();
    state.config = config; state.generation++; interests.clear(); requested.clear(); notify();
  }
  function setUILocale(value) { const old = target(); state.uiLocale = value; if (old !== target()) { state.generation++; interests.clear(); requested.clear(); notify(); } }
  function text(scene, field) {
    if (!state.show || !scene[field]) return scene[field];
    const entry = records.get(keyID(key(scene, field)));
    return entry?.state === 'ready' && !entry.unchanged ? entry.text : scene[field];
  }
  function markWork(keys = []) {
    for (const key of keys) {
      const id = keyID(key), previous = records.get(id);
      records.set(id, { ...previous, key, state: previous?.state || 'missing', work_state: 'queued', scene_work: undefined });
    }
    if (keys.length) notify();
  }
  function sceneStatus(scene, tag = false) {
    const entries = (tag ? tagFields() : fields()).filter(field => typeof scene[field] === 'string' && scene[field].trim()).map(field => records.get(keyID(key(scene, field))));
    const summaries = (tag ? ['name', 'description'] : ['title', 'details']).map(field => records.get(keyID(key(scene, field)))?.scene_work).filter(Boolean);
    const queued = Math.max(0, ...summaries.map(work => work.queued), entries.filter(entry => workState(entry) === 'queued').length);
    const running = Math.max(0, ...summaries.map(work => work.running), entries.filter(entry => workState(entry) === 'running').length);
    return { failed: entries.filter(entry => entry?.state !== 'ready' && ['failed', 'stale', 'cancelled'].includes(workState(entry))).length, queued, running, pending: queued + running };
  }
  function pendingFields() {
    const active = new Set(); for (const keys of interests.values()) for (const k of keys) if (['queued', 'running'].includes(workState(records.get(keyID(k))))) active.add(keyID(k)); return active.size;
  }
  // Revalidation preserves usable text until the replacement read completes.
  function invalidate() { state.generation++; revalidate(); notify(); }
  function forgetScene(scene, tag = false) {
    for (const [id, entry] of records) if (isTag(entry.key.field) === tag && entry.key.entity_id === String(scene.id)) records.delete(id);
    for (const field of tag ? ['name', 'description'] : ['title', 'details']) attempted.add(keyID(key(scene, field)));
    invalidate();
  }
  const unlisten = events?.subscribe(revalidate);
  const visibility = () => { if (!document.hidden) revalidate(); };
  globalThis.document?.addEventListener('visibilitychange', visibility);
  if (globalThis.addEventListener) globalThis.addEventListener('storage', event => { if (event.key === 'metadata-translator.show') setShow(event.newValue === 'true', false); });
  return { state, target, fields, tagFields, key, text, sceneStatus, pendingFields, markWork, watch, ensure, configure, setUILocale, setShow, invalidate, forgetScene,
    enterView, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, snapshot: () => revision,
    refresh: flush, records, dispose() { clearTimeout(timer); unlisten?.(); globalThis.document?.removeEventListener('visibilitychange', visibility); listeners.clear(); interests.clear(); detailInterests.clear(); } };
});
