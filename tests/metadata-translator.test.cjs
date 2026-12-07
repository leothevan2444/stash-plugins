const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const helpers = require('../plugins/metadata-translator/locale.js');
const createStore = require('../plugins/metadata-translator/store.js');
const config = { language: 'en-GB', fields: ['title', 'details'], auto_translate: false, base_url: 'http://synthetic.invalid/v1', model: 'mock-model' };
const scene = { id: '1', title: '日本語 ABP-123', details: '段落\nTwo' };

test('frontend hashes match exact backend UTF-8 SHA-256 including whitespace and non-BMP characters', () => {
  for (const text of ['', 'abc', '日本語 🐈\n', 'x ', 'a'.repeat(10000)]) assert.equal(helpers.hash(text), createHash('sha256').update(text).digest('hex'));
  assert.notEqual(helpers.hash('x'), helpers.hash('x '));
});
test('locale aliases preserve scripts and explicit variants', () => {
  for (const [value, expected] of Object.entries({ zh_CN: 'zh-Hans', 'zh-TW': 'zh-Hant', 'zh-Hant-HK': 'zh-Hant-HK', 'en-us': 'en-US' })) assert.equal(helpers.locale(value), expected);
  for (const value of ['und', 'mul', 'zxx', 'bad language']) assert.throws(() => helpers.locale(value));
});
test('original mode performs no lookups and visible card interests merge into one request', async () => {
  const calls = [];
  const store = createStore(helpers, async (op, payload) => { calls.push([op, payload]); return payload.keys.map(key => ({ key, state: 'ready', text: `Translated ${key.field}` })); }, null);
  store.configure(config); store.watch('original', scene, ['title', 'details']); await store.refresh(); assert.equal(calls.length, 0);
  store.setShow(true); store.watch('a', scene, ['title', 'details']); store.watch('b', scene, ['title', 'details']); await store.refresh();
  assert.equal(calls.length, 1); assert.equal(calls[0][1].keys.length, 2); assert.equal(store.text(scene, 'title'), 'Translated title');
  assert.equal(scene.title, '日本語 ABP-123'); assert.equal(store.text({ ...scene, title: 'New source' }, 'title'), 'New source'); store.dispose();
});
test('missing translations do not generate requests when on-demand is disabled', async () => {
  const calls = []; const store = createStore(helpers, async (op, payload) => { calls.push(op); return payload.keys.map(key => ({ key, state: 'missing' })); }, null);
  store.configure(config); store.setShow(true); store.watch('a', scene, ['title']); await store.refresh(); assert.deepEqual(calls, ['translations.lookup']); store.dispose();
});
test('an old lookup cannot enqueue translation after automatic translation is disabled', async () => {
  let release; const calls = [];
  const store = createStore(helpers, async (op, payload) => { calls.push(op); return new Promise(resolve => { release = () => resolve(payload.keys.map(key => ({ key, state: 'missing' }))); }); }, null);
  store.configure({ ...config, auto_translate: true }); store.setShow(true); store.watch('a', scene, ['title']); const pending = store.refresh(); store.configure({ ...config, auto_translate: false }); release(); await pending;
  assert.deepEqual(calls, ['translations.lookup']); store.dispose();
});
test('on-demand is deduplicated and deletion does not loop until a new view generation', async () => {
  let submits = 0;
  const store = createStore(helpers, async (op, payload) => { if (op === 'jobs.submit') { submits++; return {}; } return payload.keys.map(key => ({ key, state: 'missing' })); }, null);
  store.configure({ ...config, auto_translate: true }); store.setShow(true); store.watch('a', scene, ['title']); await store.refresh(); await store.refresh(); assert.equal(submits, 1);
  store.invalidate(); await store.refresh(); assert.equal(submits, 1);
  store.setShow(false); store.setShow(true); store.watch('a', scene, ['title']); store.invalidate(); await store.refresh(); assert.equal(submits, 1);
  store.enterView('manager'); store.enterView('scenes'); store.watch('returned', scene, ['title']); await store.refresh(); assert.equal(submits, 2); store.dispose();
});


test('the language selection follows the interface or keeps a selected native language', () => {
  const store = createStore(helpers, async () => {}, null);
  store.configure({ ...config, language: 'interface' }); store.setUILocale('zh-CN'); assert.equal(store.target(), 'zh-Hans');
  store.setUILocale('zh-TW'); assert.equal(store.target(), 'zh-Hant');
  store.configure({ ...config, language: 'ja-JP' }); store.setUILocale('en-GB'); assert.equal(store.target(), 'ja-JP');
  assert.equal(new Set(helpers.languages.map(([value]) => value)).size, helpers.languages.length);
  for (const [value] of helpers.languages) assert.doesNotThrow(() => helpers.locale(value));
  store.dispose();
});
test('on-demand waits for a configured provider even when enabled', async () => {
  const calls = [];
  const store = createStore(helpers, async (op, payload) => { calls.push(op); return payload.keys.map(key => ({ key, state: 'missing' })); }, null);
  store.configure({ ...config, auto_translate: true, base_url: '', model: '' });
  store.setShow(true); store.watch('a', scene, ['title']); await store.refresh();
  assert.deepEqual(calls, ['translations.lookup']); store.dispose();
});


test('on-demand submits only selected fields and ignores missing unchecked fields', async () => {
  const submitted = [];
  const store = createStore(helpers, async (op, payload) => {
    if (op === 'jobs.submit') { submitted.push(payload); return {}; }
    return payload.keys.map(key => ({ key, state: key.field === 'title' ? 'ready' : 'missing', text: 'Translated title' }));
  }, null);
  store.configure({ ...config, auto_translate: true, fields: ['title'] }); store.setShow(true);
  store.watch('a', scene, ['title', 'details']); await store.refresh(); assert.equal(submitted.length, 0);
  store.configure({ ...config, auto_translate: true, fields: ['details'] });
  store.watch('b', scene, ['title', 'details']); await store.refresh();
  assert.equal(submitted.length, 1); assert.deepEqual(submitted[0].fields, ['details']);
  store.dispose();
});

test('pending field and scene status remain stable across status reads', async () => {
  let state = 'running';
  const store = createStore(helpers, async (_op, payload) => payload.keys.map(key => ({ key, state, text: 'Translated' })), null);
  store.configure(config); store.setShow(true); store.watch('detail', scene, ['title', 'details']);
  await store.refresh(); assert.equal(store.pendingFields(), 2); assert.equal(store.sceneStatus(scene).pending, 2);
  await store.refresh(); assert.equal(store.pendingFields(), 2);
  state = 'failed'; store.watch('detail', scene, ['title', 'details']); await store.refresh(); assert.equal(store.pendingFields(), 0); assert.equal(store.sceneStatus(scene).failed, 2);
  state = 'ready'; store.watch('detail', scene, ['title', 'details']); await store.refresh(); assert.equal(store.sceneStatus(scene).failed, 0);
  store.dispose();
});


test('automatic translation in original view retries historical failures once per field per view', async () => {
  const submitted = [];
  const store = createStore(helpers, async (op, payload) => { if (op === 'jobs.submit') { submitted.push(payload); return {}; } return payload.keys.map(key => ({ key, state: 'failed' })); }, null);
  store.configure({ ...config, auto_translate: true }); store.watch('detail', scene, ['title', 'details']); await store.refresh();
  assert.equal(submitted.length, 1); assert.deepEqual(submitted[0].fields, ['title', 'details']); assert.equal(store.text(scene, 'title'), scene.title);
  store.invalidate(); store.watch('detail', scene, ['title', 'details']); await store.refresh(); assert.equal(submitted.length, 1);
  store.enterView('another'); store.enterView('returned'); store.watch('detail', scene, ['title', 'details']); await store.refresh(); assert.equal(submitted.length, 2); store.dispose();
});

test('revalidation retains translated text while an updated lookup is in flight', async () => {
  let release, defer = false;
  const store = createStore(helpers, async (_op, payload) => {
    if (defer) await new Promise(resolve => { release = resolve; });
    return payload.keys.map(key => ({ key, state: 'ready', text: 'Translated' }));
  }, null);
  store.configure(config); store.setShow(true); store.watch('detail', scene, ['title']); await store.refresh();
  store.invalidate(); assert.equal(store.text(scene, 'title'), 'Translated');
  defer = true; const pending = store.refresh(); assert.equal(store.text(scene, 'title'), 'Translated'); release(); await pending;
  assert.equal(store.text(scene, 'title'), 'Translated'); store.dispose();
});

test('explicit deletion clears only the scene cache and does not immediately recreate it', async () => {
  let deleted = false, submits = 0;
  const store = createStore(helpers, async (op, payload) => {
    if (op === 'jobs.submit') { submits++; return {}; }
    return payload.keys.map(key => ({ key, state: deleted ? 'missing' : 'ready', text: 'Translated' }));
  }, null);
  store.configure({ ...config, auto_translate: true }); store.setShow(true); store.watch('detail', scene, ['title', 'details']); await store.refresh();
  deleted = true; store.forgetScene(scene); assert.equal(store.text(scene, 'title'), scene.title);
  await store.refresh(); assert.equal(submits, 0);
  store.enterView('next'); store.watch('detail', scene, ['title', 'details']); await store.refresh(); assert.equal(submits, 1); store.dispose();
});

test('native task events filter unrelated jobs and coalesce progress notifications', async () => {
  const createEvents = require('../plugins/metadata-translator/events.js'), events = createEvents();
  let reads = 0; const off = events.subscribe(() => { reads++; });
  assert.equal(events.publish({ job: { description: 'Scanning metadata' } }), false);
  for (let i = 0; i < 5; i++) events.publish({ job: { description: 'Running plugin task: Metadata Translator token' } });
  await new Promise(resolve => setTimeout(resolve, 80)); assert.equal(reads, 1);
  off(); events.publish({ job: { description: 'Metadata Translator token' } }); await new Promise(resolve => setTimeout(resolve, 80)); assert.equal(reads, 1); events.dispose();
});

test('queued retranslation and cached display are tracked independently', async () => {
  let work = 'succeeded';
  const store = createStore(helpers, async (_op, payload) => payload.keys.map(key => ({ key, state: 'ready', work_state: work, text: 'Cached translation' })), null);
  store.configure(config); store.setShow(true); store.watch('detail', scene, ['title']); await store.refresh();
  work = 'queued'; store.markWork([store.key(scene, 'title')]);
  assert.equal(store.text(scene, 'title'), 'Cached translation'); assert.equal(store.sceneStatus(scene).pending, 1);
  store.invalidate(); await store.refresh(); assert.equal(store.text(scene, 'title'), 'Cached translation'); assert.equal(store.pendingFields(), 1);
  work = 'succeeded'; store.invalidate(); await store.refresh(); assert.equal(store.sceneStatus(scene).pending, 0); store.dispose();
});

test('manual work is readable in original mode when on-demand translation is disabled', async () => {
  const store = createStore(helpers, async (_op,payload) => payload.keys.map(key => ({ key, state:'ready', work_state:'succeeded',text:'Cached translation' })),null);
  store.configure(config); store.markWork([store.key(scene,'title')]); store.watch('detail',scene,['title']);
  assert.equal(store.sceneStatus(scene).pending,1); await store.refresh(); assert.equal(store.sceneStatus(scene).pending,0); assert.equal(store.text(scene,'title'),scene.title); store.dispose();
});

test('detail status reads existing scene-wide work in Original mode without automatically submitting', async () => {
  let sceneWork = { queued: 1, running: 0 }; const calls = [];
  const store = createStore(helpers, async (op, payload) => {
    calls.push(op);
    return payload.keys.map(key => ({ key, state: 'ready', text: 'Cached', scene_work: sceneWork }));
  }, null);
  store.configure({ ...config, fields: ['title'] });
  const unwatch = store.watch('detail', scene, ['title', 'details'], true);
  await store.refresh();
  assert.equal(store.sceneStatus(scene).queued, 1); assert.equal(store.text(scene, 'title'), scene.title);
  sceneWork = { queued: 0, running: 1 }; store.invalidate(); await store.refresh();
  assert.equal(store.sceneStatus(scene).running, 1);
  sceneWork = { queued: 0, running: 0 }; store.invalidate(); await store.refresh();
  assert.equal(store.sceneStatus(scene).pending, 0);
  assert.ok(calls.every(op => op === 'translations.lookup'));
  unwatch(); store.dispose();
});
