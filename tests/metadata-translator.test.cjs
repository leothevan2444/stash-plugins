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

const { requestParameters } = require('../plugins/metadata-translator/request-parameters.js');
test('additional request parameters accept provider objects and reject unsafe request modes', () => {
  for (const raw of ['', '  ', '{}']) assert.deepEqual(requestParameters(raw), {});
  assert.deepEqual(requestParameters('{"thinking":{"type":"disabled"},"reasoning_effort":"medium","custom":[true,null,0.25]}'), { thinking: { type: 'disabled' }, reasoning_effort: 'medium', custom: [true,null,0.25] });
  for (const raw of ['null', '[]', 'true', '42', '"text"', '{', '{} {}']) assert.throws(() => requestParameters(raw), /JSON object/);
  for (const key of ['model','messages','stream','stream_options','n','tools','tool_choice','parallel_tool_calls','functions','function_call','extra_body','base_url','api_key','headers','extra_headers']) assert.throws(() => requestParameters(JSON.stringify({ [key]: null })), /cannot include/);
});

test('parameter edits permit another missing-field attempt while retaining valid cached text', async () => {
  let submits = 0;
  const store = createStore(helpers, async (op, payload) => {
    if (op === 'jobs.submit') { submits++; return {}; }
    return payload.keys.map(key => ({ key, state: key.field === 'title' ? 'ready' : 'missing', text: 'Cached title' }));
  }, null);
  const initial = { ...config, auto_translate: true, request_parameters: '' };
  store.configure(initial); store.setShow(true); store.watch('a', scene, ['title', 'details']);
  await store.refresh(); await store.refresh(); assert.equal(submits, 1);
  store.configure({ ...initial, request_parameters: '{"thinking":{"type":"disabled"}}' });
  assert.equal(store.text(scene, 'title'), 'Cached title');
  store.watch('a', scene, ['title', 'details']); await store.refresh(); await store.refresh();
  assert.equal(submits, 2); assert.equal(store.text(scene, 'title'), 'Cached title'); store.dispose();
});

const { parameterTree, serializeParameterTree } = require('../plugins/metadata-translator/request-parameters.js');
test('recursive parameter trees preserve nested containers, escaped strings and exact numbers', () => {
  const raw = '{"thinking":{"type":"disabled","nested":[9007199254740993,{"text":"a,}\\\""}]},"seed":9007199254740993,"effort":"medium","flag":true,"unset":null,"items":[false,1e999],"__proto__":"safe"}';
  const tree = parameterTree(raw);
  assert.equal(tree.type, 'object');
  assert.equal(tree.children[0].children[1].children[0].value, '9007199254740993');
  assert.equal(tree.children[1].value, '9007199254740993');
  assert.equal(serializeParameterTree(tree), raw);
  tree.children[0].children.push({ key:'budget',type:'number',value:'-1.2e3',children:[] });
  assert.match(serializeParameterTree(tree), /"budget":-1.2e3/);
  assert.equal(serializeParameterTree(parameterTree('  ')), '{}');
  assert.equal(serializeParameterTree(parameterTree('{ "a" : [ {}, [], {"a":true} ] }')), '{"a":[{},[],{"a":true}]}');
});
test('tree validation scopes duplicate keys to each object and checks nested primitive types', () => {
  const leaf = (key, type, value) => ({ key,type,value,children:[] });
  const object = children => ({ key:'',type:'object',value:'',children });
  for (const tree of [
    object([leaf('', 'string', '')]),
    object([leaf('x','string','a'),leaf('x','number','1')]),
    object([{key:'nested', type:'object', value:'', children:[leaf('same','string','a'),leaf('same','string','b')]}]),
    object([leaf('model','string','other')]),
    ...[['number','"1"'], ['number','01'], ['boolean','null'], ['unknown','1']].map(([type,value]) => object([leaf('x',type,value)])),
    {type:'array',children:[]},
  ]) assert.throws(() => serializeParameterTree(tree));
  const scoped = parameterTree('{"a":{"name":"one"},"b":{"name":"two"},"c":["a","b",null,true,0]}');
  assert.doesNotThrow(() => serializeParameterTree(scoped));
  scoped.children[2].children[4].value = 'wrong';
  assert.throws(() => serializeParameterTree(scoped), /\$\["c"\]\[4\]/);
});

test('formatted JSON preview preserves exact literals and matches saved parameter values', () => {
  const raw = '{"thinking":{"type":"disabled"},"items":[9007199254740993,1e999,null,"a\\nb"],"empty":{}}';
  const tree = parameterTree(raw), formatted = serializeParameterTree(tree, undefined, 2);
  assert.match(formatted, /\n  "thinking": \{\n    "type": "disabled"\n  \}/);
  assert.match(formatted, /9007199254740993/); assert.match(formatted, /1e999/);
  assert.match(formatted, /"a\\nb"/); assert.match(formatted, /"empty": \{\}/);
  assert.equal(serializeParameterTree(parameterTree(formatted)), raw);
});

const { formatParameterDraft } = require('../plugins/metadata-translator/request-parameters.js');
test('draft preview mirrors empty and duplicate keys, protected names and incomplete numbers', () => {
  const tree = parameterTree('{"custom":{"value":1},"seed":9007199254740993}');
  tree.children[0].key = '';
  assert.match(formatParameterDraft(tree), /"": \{/);
  assert.throws(() => serializeParameterTree(tree));
  tree.children[0].children.push({key:'value',type:'string',value:'second',children:[]});
  assert.equal((formatParameterDraft(tree).match(/"value":/g) || []).length, 2);
  tree.children[1].key = 'model'; tree.children[1].value = '-';
  assert.match(formatParameterDraft(tree), /"model": -\n/);
  tree.children[1].value = '';
  assert.match(formatParameterDraft(tree), /"model": \n/);
  assert.doesNotMatch(formatParameterDraft(tree), /9007199254740993/);
  tree.children[0].type = 'array';
  assert.match(formatParameterDraft(tree), /"": \[\n    1,\n    "second"\n  \]/);
  tree.children = [];
  assert.equal(formatParameterDraft(tree), '{}');
});

const { analyzeParameterDraft } = require('../plugins/metadata-translator/request-parameters.js');
test('draft diagnostics locate all invalid tokens without changing preview text or numeric precision', () => {
  const tree = parameterTree('{"custom":{"a":1,"b":2},"count":9007199254740993,"safe":"text"}');
  tree.children[0].key = '';
  tree.children[0].children[1].key = 'a';
  tree.children[1].value = '-';
  tree.children[2].key = 'model';
  const result = analyzeParameterDraft(tree);
  assert.equal(result.text, formatParameterDraft(tree));
  assert.equal(result.diagnostics.length, 5);
  const marked = result.diagnostics.map(issue => result.text.slice(issue.start, issue.end));
  assert.deepEqual(marked, ['""','"a"','"a"','-','"model"']);
  assert.equal(result.diagnostics.find(issue => issue.kind === 'syntax').path, '$["count"]');
  tree.children[1].value = '';
  const empty = analyzeParameterDraft(tree).diagnostics.find(issue => issue.kind === 'syntax');
  assert.equal(empty.start, empty.end);
  tree.children[0].key = 'custom'; tree.children[0].children[1].key = 'b';
  tree.children[1].value = '9007199254740993'; tree.children[2].key = 'safe';
  assert.deepEqual(analyzeParameterDraft(tree).diagnostics, []);
  assert.match(analyzeParameterDraft(tree).text, /9007199254740993/);
});

const { parameterDraftSnapshot } = require('../plugins/metadata-translator/request-parameters.js');
test('draft change tracking ignores view state and catches type changes even when rendered JSON matches', () => {
  const tree = parameterTree('{"value":"1","items":[1,null]}'), initial = parameterDraftSnapshot(tree);
  tree.expanded = false; tree.id = 99; tree.children[0].id = 100;
  tree.children[1].children[0].key = 'display-only-array-index';
  assert.equal(parameterDraftSnapshot(tree), initial);
  tree.children[0].type = 'number'; tree.children[0].value = '"1"';
  assert.equal(formatParameterDraft(tree), formatParameterDraft(parameterTree('{"value":"1","items":[1,null]}')));
  assert.notEqual(parameterDraftSnapshot(tree), initial);
  tree.children[0].type = 'string'; tree.children[0].value = '1';
  assert.equal(parameterDraftSnapshot(tree), initial);
  tree.children.push({key:'',type:'string',value:'',children:[]});
  assert.notEqual(parameterDraftSnapshot(tree), initial);
  tree.children.pop(); assert.equal(parameterDraftSnapshot(tree), initial);
});

const { parameterCounts } = require('../plugins/metadata-translator/request-parameters.js');
test('parameter summary counts every non-root node exactly once', () => {
  for (const raw of ['', '{}', '  {} ']) assert.deepEqual(parameterCounts(raw), {topLevel:0,total:0});
  assert.deepEqual(parameterCounts('{"a":{"b":1},"c":[true,{"d":null},[]],"e":""}'), {topLevel:3,total:8});
  assert.deepEqual(parameterCounts('{"a":{},"b":[]}'), {topLevel:2,total:2});
  assert.deepEqual(parameterCounts('{"seed":9007199254740993}'), {topLevel:1,total:1});
  assert.throws(() => parameterCounts('[]'));
});

const createRecovery = require('../plugins/metadata-translator/recovery.js');
function recoveryEnvironment() {
  const window = new EventTarget(), document = new EventTarget(), timers = new Map(); let next = 0;
  document.hidden = false;
  const environment = { document, setTimeout(fn, delay) { const id=++next; timers.set(id,{fn,delay}); return id; }, clearTimeout(id) { timers.delete(id); }, addEventListener:window.addEventListener.bind(window), removeEventListener:window.removeEventListener.bind(window) };
  return { window, document, timers, environment, async tick() { const entry=[...timers][0]; if(entry){timers.delete(entry[0]);await entry[1].fn();}await new Promise(resolve=>setImmediate(resolve)); } };
}
test('queue recovery is shared, event driven and disposed', async () => {
  const env=recoveryEnvironment(), listeners=new Set();let calls=0;
  const controller=createRecovery(async op=>{assert.equal(op,'resume');calls++;return {};},{subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}},env.environment);
  const a=controller.start(), b=controller.start();await env.tick();assert.equal(calls,1);assert.equal(listeners.size,1);
  for(const fn of listeners)fn({job:{status:'RUNNING'}});await env.tick();assert.equal(calls,1);
  for(let i=0;i<5;i++){for(const fn of listeners)fn({job:{status:'FAILED'}});await env.tick();}
  assert.equal(calls,6,'terminal events should reconcile through the backend recovery guard');
  env.document.hidden=true;env.window.dispatchEvent(new Event('focus'));await env.tick();assert.equal(calls,6);
  env.document.hidden=false;env.document.dispatchEvent(new Event('visibilitychange'));await env.tick();assert.equal(calls,7);
  a();assert.equal(listeners.size,1);b();assert.equal(listeners.size,0);assert.equal(env.timers.size,0);
  env.window.dispatchEvent(new Event('online'));await env.tick();assert.equal(calls,7);
});
test('queue recovery retries temporary dispatch failures but stops after its budget', async () => {
  const env=recoveryEnvironment();let calls=0;
  const controller=createRecovery(async()=>{calls++;throw Object.assign(new Error('offline'),{retryable:true});},{subscribe(){return()=>{};}},env.environment);
  const release=controller.start();for(let i=0;i<8;i++)await env.tick();assert.equal(calls,6);assert.equal(env.timers.size,0);
  release();
  const permanent=createRecovery(async()=>{calls++;throw Object.assign(new Error('unsupported backend'),{retryable:false});},{subscribe(){return()=>{};}},env.environment);
  const stop=permanent.start();await env.tick();assert.equal(calls,7);assert.equal(env.timers.size,0);stop();
});

test('native completion checks a failed follow-up dispatch without recurring polling', async () => {
  const env=recoveryEnvironment(), listeners=new Set();let calls=0;
  const controller=createRecovery(async()=>{calls++;return calls===2?{dispatch_error:'Cannot schedule'}:{};},{subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}},env.environment);
  const release=controller.start();await env.tick();assert.equal(calls,1);
  for(const fn of listeners)fn({job:{status:'FINISHED'}});
  await env.tick();assert.equal(calls,2);assert.equal([...env.timers.values()][0].delay,1000);
  await env.tick();assert.equal(calls,3);assert.equal(env.timers.size,0);
  release();
});

test('persisted recovery pause is respected without retry timers', async () => {
 const env=recoveryEnvironment();let calls=0;
 const controller=createRecovery(async(op,payload)=>{assert.equal(op,'resume');assert.deepEqual(payload,{automatic:true});calls++;return {dispatch_error:'paused',recovery_paused:true};},{subscribe(){return()=>{}}},env.environment);
 const release=controller.start();await env.tick();assert.equal(calls,1);assert.equal(env.timers.size,0);release();
});
