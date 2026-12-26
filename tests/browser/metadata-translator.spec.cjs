const { test, expect } = require('@playwright/test');
const { mockLibrary, scenes } = require('./fixtures.cjs');
const { hash } = require('../../plugins/metadata-translator/locale.js');
async function discardParameterChanges(page) {
  const confirmation = page.getByRole('dialog', { name:'Discard unsaved changes?', exact:true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name:'Discard changes', exact:true }).click();
  await expect(confirmation).toHaveCount(0);
}
const defaultConfig = { language: 'zh-CN', scene_label: 'id', fields: ['title', 'details'], auto_translate: true, base_url: '', model: '', timeout: 60, concurrency: 2, max_retries: 2, custom_prompt: '', request_parameters: '' };
async function translator(page, options = {}) {
  await page.addInitScript(() => localStorage.removeItem('metadata-translator.show'));
  await mockLibrary(page, { reversePlugins: options.reverse, withoutJAV: options.withoutJAV, withTranslator: true, withWhisper: options.companions, withMoji: options.companions, mojiConfig: options.companions ? {} : undefined, interfaceLanguage: options.interfaceLanguage, siteTitle: options.siteTitle, sceneOverrides: options.sceneOverrides, javConfig: options.javConfig });
  const calls = [], state = { releaseOperations: {}, config: { ...defaultConfig, ...options.config }, ready: !options.missing, secret: false, deleted: new Set(), preview: null, submitted: false };
  const metadataFor = id => options.sceneMetadata ? options.sceneMetadata[id] : { code: `ABP-${100 + Number(id)}`, title: `Example film ${id}` };
  const sceneRef = id => ({ id: String(id), code: metadataFor(id)?.code || '', title: metadataFor(id)?.title || '' });
  const sceneLabel = id => {
    const metadata = metadataFor(id);
    return (state.config.scene_label === 'code' ? metadata?.code : state.config.scene_label === 'title' ? metadata?.title : '') || String(id);
  };
  const live = new Set(); state.liveSubscriptions = 0;
  state.runtimeEntries = options.runtimeEntries || [];
  const nativeJob = { __typename: 'Job', id: 'synthetic-native-job', status: 'RUNNING', description: '', progress: .5, subTasks: [], addTime: new Date().toISOString(), startTime: new Date().toISOString(), endTime: null, error: null };
  state.emitTask = (status = 'FINISHED', description = 'Running plugin task: Metadata Translator synthetic') => {
    for (const stream of live) stream.ws.send(JSON.stringify({ id: stream.id, type: 'next', payload: { data: { jobsSubscribe: { __typename: 'JobStatusUpdate', type: status === 'FINISHED' ? 'REMOVE' : 'UPDATE', job: { ...nativeJob, status, description, progress: status === 'FINISHED' ? 1 : .5 } } } } }));
  };
  await page.routeWebSocket('**/graphql', ws => {
    const server = ws.connectToServer(), owned = new Set();
    ws.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'subscribe' && (message.payload?.query.includes('MetadataTranslatorJobs') || (options.nativeJobs && message.payload?.query.includes('jobsSubscribe')))) {
        const stream = { ws, id: message.id }; owned.add(stream); live.add(stream); state.liveSubscriptions = live.size; return;
      }
      if (message.type === 'complete' && [...owned].some(stream => stream.id === message.id)) {
        for (const stream of owned) if (stream.id === message.id) { owned.delete(stream); live.delete(stream); }
        state.liveSubscriptions = live.size; return;
      }
      server.send(raw);
    });
    ws.onClose((code, reason) => { for (const stream of owned) live.delete(stream); state.liveSubscriptions = live.size; void server.close().catch(() => {}); });
  });
  await page.route('**/graphql', async route => {
    const body = route.request().postDataJSON();
    const args = body.variables?.args;
    if (options.nativeJobs && body.query.includes('jobQueue') && !body.query.includes('runPluginOperation')) {
      await route.fulfill({ json: { data: { jobQueue: options.nativeJobs.map(job => ({ ...nativeJob, ...job })) } } }); return;
    }
    if (!body.query.includes('runPluginOperation') || !body.query.includes('metadata-translator')) return route.fallback();
    calls.push(args);
    if (options.deferOperations?.includes(args.operation)) await new Promise(resolve => { state.releaseOperations[args.operation] = resolve; });
    if (options.failOperations?.[args.operation]) {
      await route.fulfill({ json: { data: { runPluginOperation: { version: 1, ok: false, error: { message: options.failOperations[args.operation] } } } } }); return;
    }
    let data;
    switch (args.operation) {
      case 'library.begin':
        state.libraryPlan = { plan_id: 'library-plan', phase: options.preparingLibrary ? 'checking' : 'ready', target_locale: args.payload.target_locale, fields: args.payload.fields, total_scenes: 10000, checked_scenes: options.preparingLibrary ? 200 : 10000, enqueued_scenes: 0, missing_scenes: 123, missing_fields: 200, cached_fields: 19000, active_fields: 20, empty_fields: 780, error: '' };
        data = { plan: state.libraryPlan, dispatch_error: '' }; break;
      case 'library.get': data = state.libraryPlan; break;
      case 'library.cancel': if (state.libraryPlan) state.libraryPlan.phase = 'cancelled'; data = { cancelled: true }; break;
      case 'library.confirm': state.submitted = true; data = { job_id: 'library-plan' }; break;
      case 'runtime.status': data = state.runtimeEntries.filter(entry => args.payload.tokens.includes(entry.token)); break;
      case 'settings.get': data = { config: state.config, key_configured: state.secret }; if (options.deferSettingsRead) await new Promise(resolve => { state.releaseSettingsRead = resolve; }); break;
      case 'settings.update': if (options.deferSettings) await new Promise(resolve => { state.releaseSettings = resolve; }); if (options.rejectSettings) { await route.fulfill({ json: { data: { runPluginOperation: { version: 1, ok: false, error: { message: 'Unable to save settings.' } } } } }); return; } state.config = args.payload.config; if (Object.hasOwn(args.payload, 'api_key')) state.secret = !!args.payload.api_key; data = { config: state.config, key_configured: state.secret }; break;
      case 'models.list': if (options.failModels) { await route.fulfill({ json: { data: { runPluginOperation: { version: 1, ok: false, error: { message: 'Model listing returned HTTP 404. You can still enter a model manually.' } } } } }); return; } data = { models: options.models || ['alpha-model', 'beta-model'] }; break;
      case 'settings.test': if (options.deferConnection) await new Promise(resolve => { state.releaseConnection = resolve; }); if (options.failConnection) { await route.fulfill({ json: { data: { runPluginOperation: { version: 1, ok: false, error: { message: options.connectionError || 'Translation service returned HTTP 401.' } } } } }); return; } data = { connected: true }; break;
      case 'translations.lookup': data = args.payload.keys.map(key => ({ key, state: options.lookupState || (state.ready && !(options.missingTitle && key.field === 'title') ? 'ready' : 'missing'), work_state: options.workState, scene_work: options.sceneWork, text: key.field === 'name' ? 'Translated tag' : key.field === 'description' ? 'Translated description' : key.field === 'title' ? `Translated title ${key.entity_id}` : 'Translated details\nSecond paragraph', unchanged: false })); break;
      case 'jobs.preview': if (options.deferPreview) await new Promise(resolve => { state.releasePreview = resolve; }); state.preview = args.payload; data = { plan_id: 'preview-1', count: args.payload.ids?.length || 4, target_locale: args.payload.target_locale, fields: args.payload.fields }; break;
      case 'translations.delete': for (const key of args.payload.keys) state.deleted.add(JSON.stringify(key)); data = { deleted: args.payload.keys.length }; break;
      case 'translations.delete_scene': state.ready = false; data = { deleted: 2 }; break;
      case 'jobs.submit':
      case 'translations.retranslate': {
        const pending = args.operation === 'jobs.submit' ? options.pendingOnSubmit : options.pendingOnRetranslate;
        state.submitted = true; if (!pending) state.ready = true;
        const pending_keys = pending ? (args.payload.ids || []).flatMap(id => (args.payload.fields || ['title','details']).map(field => ({ entity_id: String(id), field, source_hash: hash(scenes.find(scene => scene.id === String(id))?.[field] || ''), target_locale: args.payload.target_locale }))) : [];
        data = options.operationResults?.[args.operation] || { job_id: 'job-1', pending_keys }; break;
      }
      case 'jobs.list': data = options.jobs || (state.submitted ? [{ id: 'job-1', state: 'succeeded', target_locale: 'zh-Hans', created: Date.now(), total: 2, done: 2, failed: 0, pending: 0 }] : []); data = { items: data, total: data.length, recovery_paused: !!options.recoveryPaused, pending_jobs: options.pendingJobs ?? data.filter(job => job.pending > 0 && job.state !== 'cancelled').length, page: 1, page_size: 50 }; break;
      case 'jobs.get': data = options.taskItems || [{ entity_id: '1', field: 'title', state: 'failed', attempts: 3, error: 'provider_http: Translation service returned HTTP 429.' }]; data = data.map(item => ({ ...item, scene_label: sceneLabel(item.entity_id), scene_ref: sceneRef(item.entity_id) })); break;
      case 'translations.cleanup_preview': data = { plan_id: 'cleanup-1', count: 2 }; break;
      case 'translations.list': {
        const entries = options.entries || (options.pagination ? Array.from({ length: 51 }, (_, i) => ({ key: { entity_id: String(i + 1), field: 'title', source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: `Translation ${i + 1}`, original: `Original ${i + 1}` })) : []);
        const available = entries.filter(entry => !state.deleted.has(JSON.stringify(entry.key)));
        const matching = args.payload.query ? available.filter(e => e.original.includes(args.payload.query) || e.text.includes(args.payload.query)) : available;
        const page = args.payload.page || 1; data = { items: matching.slice((page - 1) * 50, page * 50).map(entry => ({ ...entry, scene_label: sceneLabel(entry.key.entity_id), scene_ref: sceneRef(entry.key.entity_id) })), total: matching.length, page, page_size: 50 }; break;
      }
      default: data = options.operationResults?.[args.operation] || {};
    }
    await route.fulfill({ json: { data: { runPluginOperation: { version: 1, ok: true, data } } } });
  });
  return { calls, state };
}
const toggle = page => page.locator('.mt-nav button:visible').first();
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'wait' }); });
async function editSetting(page, field, value) {
  const row = page.locator(`#mt-setting-${field}`);
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input, textarea').first().fill(String(value));
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  await expect(row.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
}


test('global switch translates visible cards in batches and keeps code and native selection intact', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const { calls } = await translator(page, { config: { auto_translate: false } });
  await page.goto('/scenes?disp=0');
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  await expect(card.locator('.card-section-title')).toHaveText('Example film 1');
  await expect(toggle(page)).toHaveText('Original');
  await expect(page.locator('.mt-nav a')).toHaveCount(0);
  expect(await toggle(page).evaluate(button => !!(button.compareDocumentPosition(button.closest('.mt-nav').parentElement.querySelector('a.nav-utility[href="/settings"]')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(toggle(page).locator('svg')).toHaveCount(1);
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle(page)).toHaveAccessibleName(/Display: original.*Switch to translation/);
  expect(calls.filter(c => c.operation === 'translations.lookup')).toHaveLength(0);
  await toggle(page).click();
  await expect(card.locator('.card-section-title')).toHaveText('Translated title 1');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle(page)).toHaveText('Translation');
  await expect(toggle(page)).toHaveAccessibleName(/Display: translation.*Switch to original/);
  await expect(card.locator('.jav-grid-code')).toHaveText('ABP-101');
  await expect(card.locator('.scene-card__description')).toContainText('Translated details');
  const lookups = calls.filter(c => c.operation === 'translations.lookup');
  expect(lookups.length).toBeLessThanOrEqual(2);
  expect(lookups.some(c => c.payload.keys.length > 2)).toBe(true);
  await card.locator('.card-check').check();
  await expect(card.locator('.card-check')).toBeChecked();
  await toggle(page).click();
  await expect(card.locator('.card-section-title')).toHaveText('Example film 1');
  expect(calls.filter(c => c.operation === 'jobs.submit')).toHaveLength(0);
  expect(errors).toEqual([]);
});

test('detail translations leave edit forms, metadata and JAV code original', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await translator(page); await page.goto('/scenes/1'); await toggle(page).click();
  await expect(page.locator('.jav-detail-title')).toHaveText('Translated title 1');
  await expect(page.locator('.jav-detail-code')).toHaveText('ABP-101');
  await page.locator('#operation-menu').click();
  await expect(page.getByRole('link', { name: 'Translation tasks', exact: true })).toHaveCount(0);
  await page.locator('#operation-menu').click();
  await expect(page.locator('.tab-pane.active .pre')).toHaveText('Translated details\nSecond paragraph');
  const video = await page.locator('video').first().elementHandle();
  await page.getByRole('tab', { name: 'Edit', exact: true }).click();
  await expect(page.locator('#scene-edit-details input[value="Example film 1"]')).toBeVisible();
  await expect(page.locator('#scene-edit-details textarea').filter({ hasText: 'Original scene details' })).toHaveCount(1);
  expect(await video.evaluate(el => el.isConnected)).toBe(true);
  await page.getByRole('tab', { name: 'Details', exact: true }).click(); await toggle(page).click();
  await expect(page.locator('.jav-detail-title')).toHaveText('Example film 1');
  await expect(page).toHaveTitle('ABP-101 · Example film 1 | Scenes | Stash');
  await expect(page.locator('.tab-pane.active .pre')).toHaveText('Original scene details');
  expect(errors).toEqual([]);
});

test('on-demand translates missing visible metadata even in original view', async ({ page }) => {
  const { calls } = await translator(page, { missing: true, config: { base_url: 'http://synthetic.invalid/v1', model: 'mock-model' } });
  await page.goto('/scenes?disp=0'); await expect(page.locator('.scene-card').first()).toBeVisible();
  await expect.poll(() => calls.filter(c => c.operation === 'jobs.submit').length).toBeGreaterThan(0);
  await expect(page.locator('.card-section-title').first()).toHaveText('Example film 1');
  await toggle(page).click(); await expect(page.locator('.card-section-title').first()).toHaveText('Translated title 1');
  const submitted = calls.filter(c => c.operation === 'jobs.submit');
  expect(submitted.every(c => c.payload.automatic)).toBe(true);
  const ids = submitted.flatMap(c => c.payload.ids); expect(new Set(ids).size).toBe(ids.length);
});

test('batch translation previews selected IDs and filter before sending a frozen plan', async ({ page }) => {
  const { calls } = await translator(page); await page.goto('/scenes?disp=0');
  await expect(page.getByRole('button', { name: 'Translate selected', exact: true })).toHaveCount(0);
  await expect(page.locator('.mt-batch select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Batch translate', exact: true })).toBeVisible();
  await page.locator('.scene-card .card-check').first().check();
  await expect(page.getByRole('button', { name: 'Batch translate', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Translate selected', exact: true }).click();
  await expect(page.locator('.mt-preview')).toContainText('1 scenes');
  expect(calls.filter(c => c.operation === 'jobs.submit')).toHaveLength(0);
  await page.getByRole('button', { name: 'Confirm translation', exact: true }).click();
  expect(calls.find(c => c.operation === 'jobs.submit').payload).toEqual({ plan_id: 'preview-1' });
  await page.locator('.scene-card .card-check').first().uncheck();
  await expect(page.getByRole('button', { name: 'Translate selected', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Batch translate', exact: true }).click();
  await expect(page.locator('.mt-preview')).toContainText('All matching scenes, across every page');
  expect(calls.filter(c => c.operation === 'jobs.preview').at(-1).payload.filter).toHaveProperty('scene_filter');
});

test('settings use a write-only key and clear the input after save', async ({ page }) => {
  const { calls } = await translator(page); await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-page').getByRole('tab', { name: 'Settings', exact: true }).click();
  await editSetting(page, 'base_url', 'http://localhost:12345/v1');
  await editSetting(page, 'model', 'mock-model');
  await editSetting(page, 'api-key', 'test-secret');
  await page.locator('#mt-setting-api-key').getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Replace API key (blank removes it)', { exact: true })).toHaveValue('');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('#mt-setting-api-key .value')).toHaveText('Configured');
  await editSetting(page, 'base_url', 'http://localhost:23456/v1');
  await expect(page.locator('#mt-setting-api-key .value')).toHaveText('Configured');
  expect(calls.filter(c => c.operation === 'settings.update' && Object.hasOwn(c.payload, 'api_key'))).toHaveLength(1);
  expect(calls.find(c => c.operation === 'settings.update' && Object.hasOwn(c.payload, 'api_key')).payload.api_key).toBe('test-secret');
});

test('detail composition works with the opposite plugin loading order', async ({ page }) => {
  await translator(page, { reverse: true }); await page.goto('/scenes/1'); await toggle(page).click();
  await expect(page.locator('.jav-detail-title')).toHaveText('Translated title 1');
  await expect(page.locator('.jav-detail-code')).toHaveText('ABP-101');
  await expect(page.locator('.tab-pane.active .pre')).toHaveText('Translated details\nSecond paragraph');
});

test('Translator works independently of JAV Enhancer', async ({ page }) => {
  await translator(page, { withoutJAV: true }); await page.goto('/scenes/1'); await toggle(page).click();
  await expect(page.locator('.scene-header')).toHaveText('Translated title 1');
  await expect(page.locator('.tab-pane.active .pre')).toHaveText('Translated details\nSecond paragraph');
  await expect(page.locator('.jav-detail-code')).toHaveCount(0);
});

test('mobile switch and controls remain within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await translator(page); await page.goto('/scenes?disp=0');
  await toggle(page).click(); await expect(page.locator('.card-section-title').first()).toHaveText('Translated title 1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('translation management paginates and searches older cached fields', async ({ page }) => {
  const { calls } = await translator(page, { pagination: true }); await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-page').getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(page.locator('.mt-translation')).toHaveCount(50);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.mt-translation')).toHaveCount(1); await expect(page.locator('.mt-translation')).toContainText('Translation 51');
  let reads = calls.filter(c => c.operation === 'translations.list').length;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => calls.filter(c => c.operation === 'translations.list').length).toBeGreaterThan(reads);
  await expect(page.locator('.mt-pagination')).toContainText('Page 2');
  await expect(page.locator('.mt-translation')).toContainText('Translation 51');
  await page.getByLabel('Search text', { exact: true }).fill('Original 51');
  await page.getByRole('button', { name: 'Search translations', exact: true }).click();
  await expect(page.locator('.mt-pagination')).toContainText('Page 1');
  expect(calls.filter(c => c.operation === 'translations.list').at(-1).payload.query).toBe('Original 51');
  reads = calls.filter(c => c.operation === 'translations.list').length;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => calls.filter(c => c.operation === 'translations.list').length).toBeGreaterThan(reads);
  expect(calls.filter(c => c.operation === 'translations.list').at(-1).payload.query).toBe('Original 51');
  await expect(page.locator('.mt-translation')).toHaveCount(1);
});


test('native plugin settings contain the complete manager', { tag: '@smoke' }, async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await translator(page); await page.goto('/scenes?disp=0');
  // Use the native settings entry; no separate Translator navbar link exists.
  await page.locator('a.nav-utility[href="/settings"]:visible').first().click();
  await page.locator('#settings-menu-container').getByRole('tab', { name: 'Plugins', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?tab=plugins$/);
  const group = page.locator('.setting-group').filter({ has: page.locator('#metadata-translator') });
  await expect(group.locator('.setting-group-collapse-button')).toBeVisible();
  await expect(group.locator('.mt-page')).toBeHidden();
  await group.locator('.setting-group-collapse-button').click();
  await expect(group.locator('.mt-page')).toBeVisible();
  await expect(group.getByRole('tab', { name: 'Tasks', exact: true })).toBeVisible();
  await group.getByRole('tab', { name: 'Tasks', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(group.getByRole('tab', { name: 'Translations', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#settings-menu-container').getByRole('tab', { name: 'Plugins', exact: true })).toHaveAttribute('aria-selected', 'true');
  await group.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(group.locator('#mt-setting-base_url').getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await group.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(group.getByRole('button', { name: 'Search translations' })).toBeVisible();
  await expect(page.locator('#settings-menu-container')).toBeVisible();
  await page.locator('#settings-menu-container').getByRole('tab', { name: 'Interface', exact: true }).click();
  await expect(page).toHaveURL(/tab=interface/);
  await expect(page.locator('.mt-page')).toHaveCount(0);
  expect(errors).toEqual([]);
});


test('native management layout exposes task state, details and grouped service settings', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const { calls } = await translator(page, { pagination: true, config: { tag_fields: ['name'] },
    taskItems: ['title', 'details', 'name', 'description'].map((field, index) => ({
      entity_type: index < 2 ? 'scene' : 'tag', entity_id: '1', field, state: 'failed', attempts: 3, error: 'HTTP 429',
    })), jobs: [
    { id: 'job-failed', fields: ['title', 'details', 'name', 'description'], state: 'failed', target_locale: 'zh-Hans', created: Date.now(), total: 2, done: 1, failed: 1, pending: 0 },
    { id: 'job-running', state: 'running', target_locale: 'en', created: Date.now(), total: 8, done: 2, failed: 0, pending: 6 },
  ] });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await expect(manager.getByRole('tab', { name: 'Tasks', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(manager.locator('.mt-job')).toHaveCount(2);
  await expect(manager.locator('.mt-job').first().locator('td').nth(1)).toHaveText('Failed');
  await manager.getByRole('button', { name: 'Details', exact: true }).first().click();
  const items = page.getByRole('dialog').locator('.mt-job-items');
  for (const label of ['HTTP 429', 'Scene title', 'Scene details', 'Tag name', 'Tag description']) {
    await expect(items).toContainText(label);
  }
  await page.getByRole('dialog').locator('.modal-footer').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await manager.getByRole('button', { name: 'Retry failed fields' }).click();
  expect(calls.find(c => c.operation === 'jobs.retry').payload).toEqual({ id: 'job-failed' });
  await manager.getByRole('button', { name: 'Cancel task' }).click();
  expect(calls.find(c => c.operation === 'jobs.cancel').payload).toEqual({ id: 'job-running' });
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(manager.locator('fieldset')).toHaveCount(3);
  const intake = manager.getByRole('switch',{name:'Translate newly added scenes'});
  await expect(intake).not.toBeChecked();
  for (const label of ['Translate new scenes', 'Translate new tags']) {
    await expect(page.locator('#metadata-translator').getByText(label, { exact: true })).toHaveCount(0);
  }
  await expect(manager.getByRole('switch', { name: 'Translate newly created tags' })).not.toBeChecked();
  await expect(manager.locator('#mt-setting-fields')).toContainText('Scene translation fields');
  await expect(manager.locator('#mt-setting-tag-fields')).toContainText('Tag translation fields');
  await expect(manager.locator('#mt-field-name')).toBeChecked();
  await expect(manager.locator('#mt-field-description')).not.toBeChecked();
  await manager.locator('#mt-field-name').uncheck();
  await expect.poll(() => calls.filter(c => c.operation === 'settings.update').at(-1)?.payload.config.tag_fields).toEqual([]);
  await manager.locator('#mt-field-name').check();
  await expect.poll(() => calls.filter(c => c.operation === 'settings.update').at(-1)?.payload.config.tag_fields).toEqual(['name']);
  await intake.check();
  await expect.poll(()=>calls.filter(c=>c.operation==='settings.update').at(-1)?.payload.config.translate_on_create).toBe(true);
  await expect(manager.getByRole('switch', { name: 'Translate visible metadata on demand', exact: true })).toBeChecked();
  await manager.getByRole('switch', { name: 'Translate visible metadata on demand', exact: true }).uncheck();
  await expect.poll(() => calls.filter(c => c.operation === 'settings.update').at(-1)?.payload.config.auto_translate).toBe(false);
  await page.screenshot({ path: '.local/screenshots/translator-settings-desktop.png', fullPage: true });
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await manager.getByRole('button', { name: 'Retranslate', exact: true }).first().click();
  expect(calls.find(c => c.operation === 'translations.retranslate').payload.fields).toEqual(['title']);
  await manager.getByRole('button', { name: 'Delete translation', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(calls.find(c => c.operation === 'translations.delete').payload.keys[0].entity_id).toBe('1');
  await manager.getByRole('button', { name: 'Preview stale/orphan cleanup' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Confirm cleanup' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm cleanup' }).click();
  expect(calls.find(c => c.operation === 'translations.cleanup').payload).toEqual({ plan_id: 'cleanup-1' });
  expect(errors).toEqual([]);
});

test('management settings and translation controls fit mobile layouts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await translator(page, { pagination: true }); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await expect(manager.locator('.mt-empty')).toContainText('No translation tasks yet.');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(manager.locator('#mt-setting-base_url').getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: '.local/screenshots/translator-settings-mobile.png', fullPage: true });
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager.locator('.mt-translation')).toHaveCount(50);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: '.local/screenshots/translator-translations-mobile.png', fullPage: true });
});


test('translation language matches every native language option and saves one selection', async ({ page }) => {
  const { calls } = await translator(page);
  await page.goto('/settings?tab=interface');
  const native = page.locator('#language select');
  await expect(native).toBeVisible();
  const options = await native.locator('option').evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent })));
  await page.locator('#settings-menu-container').getByRole('tab', { name: 'Plugins', exact: true }).click();
  const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const select = manager.getByRole('combobox', { name: 'Translation language', exact: true });
  await expect(select).toBeVisible();
  const actual = await select.locator('option').evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent })));
  expect(actual).toEqual([{ value: 'interface', label: 'Follow interface language' }, ...options]);
  await expect(manager.getByRole('switch', { name: 'Follow interface language', exact: true })).toHaveCount(0);
  await expect(manager.getByLabel('Fixed target language (BCP 47)', { exact: true })).toHaveCount(0);
  await select.selectOption('zh-TW');
  await expect(select).toBeEnabled();
  let saved = calls.filter(c => c.operation === 'settings.update').at(-1).payload.config;
  expect(saved.language).toBe('zh-TW'); expect(saved).not.toHaveProperty('follow_ui'); expect(saved).not.toHaveProperty('target');
  await expect(toggle(page)).toHaveAccessibleName(/zh-Hant/);
  await select.selectOption('interface');
  await expect(select).toBeEnabled();
  await expect(toggle(page)).toHaveAccessibleName(/en-GB/);
  saved = calls.filter(c => c.operation === 'settings.update').at(-1).payload.config;
  expect(saved.language).toBe('interface'); expect(saved.auto_translate).toBe(true);
  await page.reload();
  await page.locator('.mt-page').getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Translation language', exact: true })).toHaveValue('interface');
});


test('translation field checkboxes persist and control batch and detail submissions', async ({ page }) => {
  const { calls } = await translator(page);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const title = manager.getByRole('checkbox', { name: 'Title', exact: true });
  const details = manager.getByRole('checkbox', { name: 'Details', exact: true });
  await expect(title).toBeChecked(); await expect(details).toBeChecked();
  await details.uncheck(); await expect(title).toBeDisabled();
  await expect(details).toBeEnabled();
  expect(calls.filter(c => c.operation === 'settings.update').at(-1).payload.config.fields).toEqual(['title']);
  await page.reload();
  await page.locator('.mt-page').getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Details', exact: true })).not.toBeChecked();
  await page.goto('/scenes?disp=0');
  await expect(page.locator('.mt-batch select')).toHaveCount(0);
  await page.getByRole('button', { name: 'Batch translate', exact: true }).click();
  await expect(page.getByRole('dialog').locator('.mt-preview')).toContainText('Scene title');
  expect(calls.filter(c => c.operation === 'jobs.preview').at(-1).payload.fields).toEqual(['title']);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.goto('/scenes/1');
  await expect(page.locator('.mt-scene-actions')).toHaveCount(0);
  await page.locator('.scene-toolbar').getByRole('button', { name: 'Translate', exact: true }).click();
  expect(calls.filter(c => c.operation === 'translations.retranslate').at(-1).payload.fields).toEqual(['title']);
});


test('closing a pending preview discards the late response and permits selection', async ({ page }) => {
  const { state } = await translator(page, { deferPreview: true });
  await page.goto('/scenes?disp=0');
  await page.getByRole('button', { name: 'Batch translate', exact: true }).click();
  await expect.poll(() => typeof state.releasePreview).toBe('function');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.scene-card .card-check').first().check();
  const selected = page.getByRole('button', { name: /Translate selected/ });
  try {
    await expect(selected).toBeVisible();
    const response = page.waitForResponse(r => r.url().endsWith('/graphql') && r.request().postDataJSON()?.variables?.args?.operation === 'jobs.preview');
    state.releasePreview(); await response;
    await expect(selected).toBeEnabled();
    await expect(page.locator('.mt-preview')).toHaveCount(0);
  } finally { state.releasePreview(); }
});


test('batch translation uses a native modal and preserves toolbar layout and focus', async ({ page }) => {
  const { calls } = await translator(page); await page.goto('/scenes?disp=0');
  const button = page.getByRole('button', { name: 'Batch translate', exact: true });
  await expect(button).not.toHaveClass(/btn-sm/);
  const styles = await button.evaluate(node => {
    const peer = [...node.closest('.filtered-list-toolbar').querySelectorAll('button.btn-secondary')].find(b => !b.closest('.mt-batch') && b.getClientRects().length);
    const own = getComputedStyle(node), native = getComputedStyle(peer);
    return [own.fontSize, own.paddingTop, own.paddingBottom, native.fontSize, native.paddingTop, native.paddingBottom];
  });
  expect(styles.slice(0, 3)).toEqual(styles.slice(3));
  const toolbar = page.locator('.filtered-list-toolbar');
  const before = await toolbar.boundingBox();
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Batch translate', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.mt-preview')).toContainText('All matching scenes, across every page');
  await expect(page.locator('.filtered-list-toolbar .mt-preview')).toHaveCount(0);
  const after = await toolbar.boundingBox();
  expect(Math.abs(after.height - before.height)).toBeLessThan(1);
  await page.screenshot({ path: '.local/screenshots/translator-batch-dialog.png', fullPage: true });
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  expect(calls.filter(call => call.operation === 'jobs.submit')).toHaveLength(0);
});

test('switching manager tabs preserves navigation position and loaded settings', async ({ page }) => {
  const { calls } = await translator(page, { pagination: true });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'), nav = page.locator('.mt-manager-nav');
  await expect(manager.locator('#mt-setting-language')).toHaveCount(1);
  const initialLoads = calls.filter(c => c.operation === 'settings.get').length;
  await nav.evaluate(node => window.scrollTo(0, scrollY + node.getBoundingClientRect().top - 70));
  for (const tab of ['Translations', 'Tasks', 'Settings', 'Tasks']) {
    const before = await nav.boundingBox();
    await page.evaluate(() => {
      window.slTabSamples = [];
      const until = performance.now() + 400;
      const capture = () => { window.slTabSamples.push(document.querySelector('.mt-manager-nav').getBoundingClientRect().top); if (performance.now() < until) requestAnimationFrame(capture); };
      capture();
    });
    await manager.getByRole('tab', { name: tab, exact: true }).click();
    await expect(manager.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.waitForFunction(() => window.slTabSamples.length >= 15);
    const samples = await page.evaluate(() => window.slTabSamples);
    expect(Math.max(...samples) - Math.min(...samples)).toBeLessThan(2);
    const after = await nav.boundingBox(); expect(Math.abs(after.y - before.y)).toBeLessThan(2);
  }
  expect(calls.filter(c => c.operation === 'settings.get').length).toBeGreaterThan(initialLoads);
});

test('native setting dialogs cancel drafts, validate numbers and roll back failed autosaves', async ({ page }) => {
  const { calls, state } = await translator(page, { rejectSettings: true });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const base = manager.locator('#mt-setting-base_url');
  await base.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('dialog').getByLabel('API base URL', { exact: true }).fill('http://cancelled.invalid/v1');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(calls.filter(c => c.operation === 'settings.update')).toHaveLength(0);
  await expect(base).toContainText('Not configured');
  const timeout = manager.locator('#mt-setting-timeout');
  await timeout.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('spinbutton', { name: 'Timeout (seconds)', exact: true }).fill('0');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog.locator('.invalid-feedback')).toContainText('5 to 300');
  expect(calls.filter(c => c.operation === 'settings.update')).toHaveLength(0);
  await dialog.getByRole('spinbutton', { name: 'Timeout (seconds)', exact: true }).fill('120');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(manager.locator('.mt-message')).toContainText('Unable to save settings.');
  await expect(timeout.locator('.value')).toHaveText('60'); expect(state.config.timeout).toBe(60);
  const language = manager.getByRole('combobox', { name: 'Translation language', exact: true });
  await language.selectOption('ja-JP'); await expect(language).toHaveValue('zh-CN');
  expect(state.config.language).toBe('zh-CN');
  await expect(manager.getByRole('button', { name: 'Save settings', exact: true })).toHaveCount(0);
});


test('management content uses a compact scroll area without moving the navigation', async ({ page }) => {
  await translator(page, { pagination: true }); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'), panel = manager.locator('#mt-manager-panel');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const height = (await panel.boundingBox()).height;
  expect(height).toBeLessThanOrEqual(512);
  expect(height).toBeLessThanOrEqual(1000 * 0.55);
  expect(await panel.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  expect(await panel.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  const before = (await page.locator('.mt-manager-nav').boundingBox()).y;
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager.locator('.mt-translation')).toHaveCount(50);
  expect(await panel.evaluate(node => node.scrollTop)).toBe(0);
  expect(Math.abs((await page.locator('.mt-manager-nav').boundingBox()).y - before)).toBeLessThan(2);
  expect(Math.abs((await panel.boundingBox()).height - height)).toBeLessThan(1);
  await manager.getByRole('tab', { name: 'Tasks', exact: true }).click();
  expect(Math.abs((await panel.boundingBox()).height - height)).toBeLessThan(1);
  await page.screenshot({ path: '.local/screenshots/translator-compact-manager.png', fullPage: true });
});


test('connection test shows native notifications without adding result rows', async ({ page }) => {
  const options = { deferConnection: true };
  const { state } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const key = manager.locator('#mt-setting-api-key .value'); await expect(key).toHaveText('Not configured');
  const row = manager.locator('#mt-setting-connection');
  await row.scrollIntoViewIfNeeded();
  const beforeRows = await manager.locator('.mt-settings .setting').count();
  const toast = page.locator('.toast-container:not(.hidden)');
  await row.getByRole('button', { name: 'Test connection', exact: true }).click();
  try {
    await expect(row.getByRole('button')).toBeDisabled();
    await expect.poll(() => typeof state.releaseConnection).toBe('function');
    state.releaseConnection();
    await expect(toast).toContainText('Connection test passed.');
    expect(await manager.locator('.mt-settings .setting').count()).toBe(beforeRows);
    await expect(manager.locator('.mt-settings .mt-message')).toHaveCount(0);
    options.deferConnection = false; options.failConnection = true;
    await row.getByRole('button', { name: 'Test connection', exact: true }).click();
    await expect(toast).toContainText('HTTP 401');
    await expect(manager.locator('.mt-settings .mt-message')).toHaveCount(0);
    expect(await manager.locator('.mt-settings .setting').count()).toBe(beforeRows);
    const language = manager.getByRole('combobox', { name: 'Translation language', exact: true });
    await language.selectOption('ja-JP'); await expect(language).toBeEnabled();
  } finally { state.releaseConnection?.(); }
});


test('model discovery requires a URL, keeps manual entry and saves only confirmed selection', async ({ page }) => {
  const { calls, state } = await translator(page);
  await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-page').getByRole('tab', { name: 'Settings', exact: true }).click();
  const row = page.locator('#mt-setting-model'), fetch = row.getByRole('button', { name: 'Fetch models', exact: true });
  await expect(fetch).toBeDisabled();
  await editSetting(page, 'model', 'manual-model');
  await editSetting(page, 'base_url', 'http://synthetic.invalid/v1');
  expect(calls.filter(c => c.operation === 'models.list')).toHaveLength(0);
  await fetch.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Available models')).toBeVisible();
  expect(state.config.model).toBe('manual-model');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await expect(dialog.getByLabel('Available models')).toHaveClass(/input-control/);
  await expect(dialog.locator('option')).toHaveCount(3);
  await dialog.getByLabel('Available models').selectOption('beta-model');
  expect(state.config.model).toBe('manual-model');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(row.locator('.value')).toHaveText('beta-model');
  expect(state.config.model).toBe('beta-model');
  await editSetting(page, 'model', 'custom-model');
});

for (const scenario of ['failure', 'empty']) {
  test(`model discovery ${scenario} preserves configured model and manual editing`, async ({ page }) => {
    const { state } = await translator(page, { config: { base_url: 'http://synthetic.invalid/v1', model: 'keep-model' }, failModels: scenario === 'failure', models: [] });
    await page.goto('/settings?tab=plugins#metadata-translator');
    await page.locator('.mt-page').getByRole('tab', { name: 'Settings', exact: true }).click();
    await page.locator('#mt-setting-model').getByRole('button', { name: 'Fetch models', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText(scenario === 'failure' ? 'HTTP 404' : 'returned no models');
    await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(state.config.model).toBe('keep-model');
    await editSetting(page, 'model', 'manual-fallback');
  });
}


test('connection diagnostics show model troubleshooting in a native notification', async ({ page }) => {
  const message = 'Translation service returned HTTP 404. The service reports an unavailable or inaccessible model. Check the model identifier and model access permissions, or select another model.';
  await translator(page, { failConnection: true, connectionError: message });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const count = await manager.locator('.mt-settings .setting').count();
  const row = manager.locator('#mt-setting-connection');
  await row.getByRole('button', { name: 'Test connection', exact: true }).click();
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText(message);
  expect(await manager.locator('.mt-settings .setting').count()).toBe(count);
  await expect(row.getByRole('button', { name: 'Test connection', exact: true })).toBeEnabled();
});


test('Metadata Translator has no refresh button and synchronizes settings on tab entry and page return', async ({ page }) => {
  const { state, calls } = await translator(page);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await expect(manager).toHaveAttribute('aria-label', 'Metadata Translator');
  await expect(page.locator('.setting-group').filter({ has: manager })).toContainText('Metadata Translator');
  await expect(manager.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('Not configured');
  state.config = { ...state.config, model: 'external-model' };
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('external-model');
  const loads = calls.filter(c => c.operation === 'settings.get').length;
  state.config = { ...state.config, model: 'changed-elsewhere' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('changed-elsewhere');
  expect(calls.filter(c => c.operation === 'settings.get').length).toBeGreaterThan(loads);
});

test('automatic settings synchronization defers while a native draft or model picker is open', async ({ page }) => {
  const { state, calls } = await translator(page, { config: { base_url: 'http://synthetic.invalid/v1', model: 'initial-model' } });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await manager.locator('#mt-setting-model').getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog'); await dialog.getByRole('textbox').fill('unsaved-draft');
  let loads = calls.filter(c => c.operation === 'settings.get').length;
  state.config = { ...state.config, model: 'external-model' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog.getByRole('textbox')).toHaveValue('unsaved-draft');
  expect(calls.filter(c => c.operation === 'settings.get')).toHaveLength(loads);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('external-model');
  await manager.locator('#mt-setting-model').getByRole('button', { name: 'Fetch models', exact: true }).click();
  await expect(dialog.getByLabel('Available models')).toBeVisible();
  loads = calls.filter(c => c.operation === 'settings.get').length;
  state.config = { ...state.config, base_url: 'http://changed.invalid/v1' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog.getByLabel('Available models')).toBeVisible();
  expect(calls.filter(c => c.operation === 'settings.get')).toHaveLength(loads);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(manager.locator('#mt-setting-base_url .value')).toHaveText('http://changed.invalid/v1');
});

test('automatic settings synchronization waits for an in-flight save', async ({ page }) => {
  const options = { deferSettings: true }, { state, calls } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await manager.locator('#mt-setting-model').getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog'); await dialog.getByRole('textbox').fill('saved-model');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect.poll(() => typeof state.releaseSettings).toBe('function');
  try {
    const loads = calls.filter(c => c.operation === 'settings.get').length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(manager.locator('#mt-setting-model .value')).toHaveText('saved-model');
    expect(calls.filter(c => c.operation === 'settings.get')).toHaveLength(loads);
  } finally { options.deferSettings = false; state.releaseSettings(); }
  await expect(manager.locator('#mt-setting-model').getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('saved-model');
  expect(state.config.model).toBe('saved-model');
});

test('translation lists update automatically when a pending task completes', async ({ page }) => {
  const options = { jobs: [{ id: 'pending-1', state: 'running', target_locale: 'zh-Hans', created: Date.now(), total: 1, done: 0, failed: 0, pending: 1 }], entries: [] };
  const { calls, state } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await expect(manager.locator('.mt-job')).toContainText('Running');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager).toContainText('No matching translations.');
  await page.clock.install();
  const reads = calls.filter(c => c.operation === 'translations.list').length;
  options.jobs = [{ ...options.jobs[0], state: 'succeeded', done: 1, pending: 0 }];
  options.entries.push({ key: { entity_id: '1', field: 'title', source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: 'Newly completed translation', original: 'Original' });
  await expect.poll(() => state.liveSubscriptions).toBeGreaterThan(0); state.emitTask();
  await page.clock.runFor(100);
  await expect(manager.locator('.mt-translation')).toContainText('Newly completed translation');
  expect(calls.filter(c => c.operation === 'translations.list').length).toBeGreaterThan(reads);
  await manager.getByRole('tab', { name: 'Tasks', exact: true }).click();
  await expect(manager.locator('.mt-job')).toContainText('Completed');
});


test('a settings reply arriving during editing is discarded and refreshed after closing', async ({ page }) => {
  const options = {}, { state } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const row = manager.locator('#mt-setting-model');
  await expect(row.locator('.value')).toHaveText('Not configured');
  options.deferSettingsRead = true;
  state.config = { ...state.config, model: 'stale-read' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => typeof state.releaseSettingsRead).toBe('function');
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog'); await dialog.getByRole('textbox').fill('untouched-draft');
  options.deferSettingsRead = false;
  state.config = { ...state.config, model: 'fresh-read' };
  state.releaseSettingsRead();
  await expect(dialog.getByRole('textbox')).toHaveValue('untouched-draft');
  await expect(row.locator('.value')).toHaveText('Not configured');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(row.locator('.value')).toHaveText('fresh-read');
});


test('automatic synchronization pauses in hidden pages and catches up on visibility return', async ({ page }) => {
  const { state, calls } = await translator(page);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('Not configured');
  await page.evaluate(() => { window.syntheticHidden = true; Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.syntheticHidden }); document.dispatchEvent(new Event('visibilitychange')); });
  const reads = calls.filter(c => c.operation === 'settings.get').length;
  state.config = { ...state.config, model: 'updated-while-away' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('Not configured');
  expect(calls.filter(c => c.operation === 'settings.get')).toHaveLength(reads);
  await page.evaluate(() => { window.syntheticHidden = false; document.dispatchEvent(new Event('visibilitychange')); });
  await expect(manager.locator('#mt-setting-model .value')).toHaveText('updated-while-away');
});


test('tasks outside the visible page keep translations synchronized', async ({ page }) => {
  const options = { jobs: [], pendingJobs: 1, entries: [] };
  const { calls, state } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager).toContainText('No matching translations.');
  await page.clock.install();
  const reads = calls.filter(c => c.operation === 'jobs.list').length;
  options.pendingJobs = 0;
  options.entries.push({ key: { entity_id: '2', field: 'title', source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: 'Translation from a task on another page', original: 'Original' });
  await expect.poll(() => state.liveSubscriptions).toBeGreaterThan(0); state.emitTask();
  await page.clock.runFor(100);
  await expect(manager.locator('.mt-translation')).toContainText('Translation from a task on another page');
  expect(calls.filter(c => c.operation === 'jobs.list').length).toBeGreaterThan(reads);
});


const failedJob = () => ({ id: 'failed-job', state: 'failed', target_locale: 'zh-Hans', created: Date.now(), total: 2, done: 0, failed: 2, pending: 0 });

test('task details use a native dialog with local errors, retry and focus restoration', async ({ page }) => {
  const options = { jobs: [failedJob()], failOperations: { 'jobs.get': 'Cannot read task fields.' } };
  const { calls } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator');
  const row = page.locator('.mt-job').first(), trigger = row.getByRole('button', { name: 'Details', exact: true });
  await trigger.click(); const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Task details');
  await expect(dialog.getByRole('alert')).toHaveText('Cannot read task fields.');
  await expect(page.locator('.mt-manager-panel .mt-job-items')).toHaveCount(0);
  options.failOperations = {};
  await dialog.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(dialog.locator('.mt-job-items')).toContainText('HTTP 429');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(calls.filter(c => c.operation === 'jobs.get')).toHaveLength(2);
});

test('task operation errors stay beside their row, can be dismissed, expire and clear on tab switch', async ({ page }) => {
  const options = { jobs: [failedJob()], failOperations: { 'jobs.retry': 'Stash rejected duplicate scene IDs.' } };
  await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'), row = manager.locator('.mt-job').first();
  const retry = row.getByRole('button', { name: 'Retry failed fields', exact: true });
  await retry.click(); await expect(row.getByRole('alert')).toContainText('duplicate scene IDs');
  await expect(manager.locator(':scope > .mt-feedback')).toHaveCount(0);
  await row.getByRole('button', { name: 'Close alert', exact: true }).click();
  await expect(row.getByRole('alert')).toHaveCount(0);
  await page.clock.install();
  await retry.click(); await expect(row.getByRole('alert')).toContainText('duplicate scene IDs');
  await page.mouse.move(0, 0); await retry.evaluate(node => node.blur());
  await page.clock.fastForward(21000); await expect(row.getByRole('alert')).toHaveCount(0);
  await retry.click(); await expect(row.getByRole('alert')).toBeVisible();
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager.getByRole('alert')).toHaveCount(0);
  await manager.getByRole('tab', { name: 'Tasks', exact: true }).click();
  await expect(manager.getByRole('alert')).toHaveCount(0);
});

test('a late task operation error does not leak into another tab', async ({ page }) => {
  const options = { jobs: [failedJob()], deferOperations: ['jobs.retry'], failOperations: { 'jobs.retry': 'Delayed retry failure.' } };
  const { state } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page');
  await manager.getByRole('button', { name: 'Retry failed fields', exact: true }).click();
  await expect.poll(() => typeof state.releaseOperations['jobs.retry']).toBe('function');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  state.releaseOperations['jobs.retry']();
  await expect(manager.getByRole('button', { name: 'Search translations', exact: true })).toBeEnabled();
  await expect(manager.getByRole('alert')).toHaveCount(0);
  await manager.getByRole('tab', { name: 'Tasks', exact: true }).click();
  await expect(manager.getByRole('alert')).toHaveCount(0);
});

test('cleanup preview and confirmation live in a native dialog and failures remain there', async ({ page }) => {
  const options = { failOperations: { 'translations.cleanup_preview': 'Preview unavailable.' } };
  const { calls } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  const trigger = manager.getByRole('button', { name: 'Preview stale/orphan cleanup', exact: true });
  await trigger.click(); const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Clean up cached translations');
  await expect(dialog.getByRole('alert')).toHaveText('Preview unavailable.');
  await expect(dialog.getByRole('button', { name: 'Confirm cleanup', exact: true })).toBeDisabled();
  options.failOperations = {};
  await dialog.getByRole('button', { name: 'Preview again', exact: true }).click();
  await expect(dialog).toContainText('2 stale or orphaned fields');
  expect(calls.filter(c => c.operation === 'translations.cleanup')).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
  await trigger.click(); await expect(dialog).toContainText('2 stale or orphaned fields');
  options.failOperations = { 'translations.cleanup': 'Cleanup failed.' };
  await dialog.getByRole('button', { name: 'Confirm cleanup', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Cleanup failed.');
  await expect(manager.getByRole('alert')).toHaveCount(0);
  options.failOperations = {};
  await dialog.getByRole('button', { name: 'Confirm cleanup', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.filter(c => c.operation === 'translations.cleanup').at(-1).payload).toEqual({ plan_id: 'cleanup-1' });
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Removed 2 cached translation fields.');
});

test('canceling a pending cleanup preview discards its late response', async ({ page }) => {
  const options = { deferOperations: ['translations.cleanup_preview'] };
  const { state, calls } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  const trigger = manager.getByRole('button', { name: 'Preview stale/orphan cleanup', exact: true });
  await trigger.click(); const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status')).toHaveText('Preparing cleanup preview…');
  await expect.poll(() => typeof state.releaseOperations['translations.cleanup_preview']).toBe('function');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(dialog).toHaveCount(0);
  options.deferOperations = []; state.releaseOperations['translations.cleanup_preview']();
  await expect(dialog).toHaveCount(0);
  expect(calls.filter(c => c.operation === 'translations.cleanup')).toHaveLength(0);
  await trigger.click(); await expect(dialog).toContainText('2 stale or orphaned fields');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});


test('task details keep field states current as a pending task completes', async ({ page }) => {
  const options = { jobs: [{ ...failedJob(), state: 'running', failed: 0, pending: 2 }], taskItems: [{ entity_id: '1', field: 'title', state: 'running', attempts: 1, error: '' }] };
  const { state } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-job').getByRole('button', { name: 'Details', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog.locator('.mt-job-items')).toContainText('Running');
  await page.clock.install();
  options.jobs = [{ ...options.jobs[0], state: 'succeeded', done: 2, pending: 0 }];
  options.taskItems = [{ ...options.taskItems[0], state: 'succeeded' }];
  await expect.poll(() => state.liveSubscriptions).toBeGreaterThan(0); state.emitTask();
  await page.clock.runFor(100);
  await expect(dialog.locator('.mt-job-items')).toContainText('Completed');
  await expect(dialog).toContainText('2/2');
  await page.keyboard.press('Escape');
});

test('worker scheduling failures returned by retry appear beside the task', async ({ page }) => {
  await translator(page, { jobs: [failedJob()], operationResults: { 'jobs.retry': { job_id: 'retry-job', dispatch_error: 'Cannot schedule the translation worker; another plugin visit will retry.' } } });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const row = page.locator('.mt-job');
  await row.getByRole('button', { name: 'Retry failed fields', exact: true }).click();
  await expect(row.getByRole('alert')).toContainText('Cannot schedule the translation worker');
});

test('management dialogs fit a narrow viewport and cleanup cannot close while submitting', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const options = { jobs: [failedJob()], deferOperations: ['translations.cleanup'] };
  const { state, calls } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-job').getByRole('button', { name: 'Details', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog.locator('.mt-job-items')).toBeVisible();
  expect(await dialog.locator('.modal-content').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await manager.getByRole('button', { name: 'Preview stale/orphan cleanup', exact: true }).click();
  await expect(dialog).toContainText('2 stale or orphaned fields');
  expect(await dialog.locator('.modal-content').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Confirm cleanup', exact: true }).click();
  await expect.poll(() => typeof state.releaseOperations['translations.cleanup']).toBe('function');
  try {
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Confirm cleanup', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
    expect(calls.filter(c => c.operation === 'translations.cleanup')).toHaveLength(1);
  } finally { state.releaseOperations['translations.cleanup'](); }
  await expect(dialog).toHaveCount(0);
});


test('manager tabs start with compact spacing and cleanup stays in the footer while scrolling', async ({ page }) => {
  await translator(page, { pagination: true }); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'), panel = manager.locator('.mt-manager-panel');
  await expect(panel.locator(':scope > .mt-feedback')).toHaveCount(0);
  expect(await panel.locator('.mt-manager-content').evaluate(node => parseFloat(getComputedStyle(node).paddingTop) / parseFloat(getComputedStyle(document.documentElement).fontSize))).toBe(0);
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager.locator('.mt-translation')).toHaveCount(50);
  const search = manager.locator('.mt-search');
  expect((await search.boundingBox()).y - (await panel.boundingBox()).y).toBeLessThanOrEqual(10);
  const cleanup = manager.getByRole('button', { name: 'Preview stale/orphan cleanup', exact: true });
  expect(await cleanup.evaluate(node => !!node.closest('.mt-pagination'))).toBe(true);
  const before = await cleanup.boundingBox();
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const after = await cleanup.boundingBox(); expect(Math.abs(after.y - before.y)).toBeLessThan(2);
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  expect(await panel.locator('.mt-setting-section legend').first().evaluate(node => parseFloat(getComputedStyle(node).paddingTop) / parseFloat(getComputedStyle(document.documentElement).fontSize))).toBe(0);
});

for (const variant of [{ name: 'normal', options: {} }, { name: 'reversed plugin order', options: { reverse: true } }, { name: 'without JAV Enhancer', options: { withoutJAV: true } }, { name: 'mobile', options: {}, mobile: true }]) {
  test(`scene translation uses the native toolbar and more menu: ${variant.name}`, async ({ page }) => {
    if (variant.mobile) await page.setViewportSize({ width: 390, height: 844 });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const { calls } = await translator(page, variant.options); await page.goto('/scenes/1');
    const toolbar = page.locator('.scene-toolbar'), translate = toolbar.getByRole('button', { name: 'Translate', exact: true });
    await expect(translate).toBeEnabled();
    await expect(translate).toHaveClass(/minimal/);
    expect(await translate.evaluate(node => !!node.parentElement.nextElementSibling?.querySelector('.count-button:not([data-action])'))).toBe(true);
    await expect(page.locator('.mt-scene-actions')).toHaveCount(0);
    const video = await page.locator('video').first().elementHandle();
    await translate.click();
    await expect.poll(() => calls.filter(c => c.operation === 'translations.retranslate').length).toBe(1);
    expect(calls.find(c => c.operation === 'translations.retranslate').payload).toEqual({ ids: ['1'], fields: ['title', 'details'], target_locale: 'zh-Hans' });
    await expect(translate).toBeEnabled();
    await page.locator('#operation-menu').click();
    await expect(page.getByRole('button', { name: 'Retranslate', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Translation tasks', exact: true })).toHaveCount(0);
    await page.locator('#operation-menu').click();
    expect(await video.evaluate(node => node.isConnected)).toBe(true);
    expect(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}


test('detail on-demand retries missing translations regardless of display mode or failure history', async ({ page }) => {
  const { calls } = await translator(page, { lookupState: 'failed', config: { base_url: 'http://synthetic.invalid/v1', model: 'mock-model' } });
  await page.goto('/scenes/1');
  await expect.poll(() => calls.filter(c => c.operation === 'jobs.submit').length).toBe(1);
  await expect(page.locator('.jav-detail-title')).toHaveText('Example film 1');
  expect(calls.find(c => c.operation === 'jobs.submit').payload).toMatchObject({ automatic: true, ids: ['1'], fields: ['title', 'details'] });
  await toggle(page).click(); await expect(page.locator('.mt-scene-translate')).toHaveAttribute('title', /Translation failed/);
  expect(calls.filter(c => c.operation === 'jobs.submit')).toHaveLength(1);
});

test('task events refresh translations without polling or replacing the language icon', async ({ page }) => {
  const options = { lookupState: 'running', config: { auto_translate: false } };
  const { state, calls } = await translator(page, options); await page.goto('/scenes/1'); await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('title', /fields are queued or translating/);
  const icon = await toggle(page).locator('svg').elementHandle();
  await expect.poll(() => state.liveSubscriptions).toBeGreaterThan(0);
  await page.clock.install(); const before = calls.filter(c => c.operation === 'translations.lookup').length;
  await page.clock.runFor(10000); expect(calls.filter(c => c.operation === 'translations.lookup')).toHaveLength(before);
  state.emitTask('RUNNING', 'Scan metadata'); await page.clock.runFor(100);
  expect(calls.filter(c => c.operation === 'translations.lookup')).toHaveLength(before);
  options.deferOperations = ['translations.lookup']; state.emitTask('RUNNING'); await page.clock.runFor(100);
  await expect.poll(() => typeof state.releaseOperations['translations.lookup']).toBe('function');
  try {
    await expect(toggle(page)).toHaveAttribute('aria-busy', 'true');
    await expect(toggle(page).locator('svg')).toHaveCount(1); await expect(toggle(page).locator('.spinner-border')).toHaveCount(0);
    expect(await icon.evaluate(node => node.isConnected)).toBe(true);
  } finally { options.deferOperations = []; options.lookupState = 'ready'; state.releaseOperations['translations.lookup'](); }
  await expect(toggle(page)).toHaveAttribute('aria-busy', 'false');
});

test('management scene label preference persists and labels both task fields and translations', async ({ page }) => {
  const { state } = await translator(page, { pagination: true, jobs: [failedJob()] });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  for (const [mode, label] of [['code', 'ABP-101'], ['title', 'Example film 1'], ['id', '1']]) {
    await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
    const select = manager.getByRole('combobox', { name: 'Scene labels in management', exact: true });
    await select.selectOption(mode); await expect(select).toBeEnabled(); expect(state.config.scene_label).toBe(mode);
    await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
    await expect(manager.locator('.mt-translation').first().getByRole('link', { name: label, exact: true })).toHaveAttribute('href', '/scenes/1');
    await expect(manager.locator('.mt-translation').first().getByRole('link', { name: label, exact: true })).toHaveAttribute('title', 'Scene ID: 1\nStudio code: ABP-101\nTitle: Example film 1');
    await manager.getByRole('tab', { name: 'Tasks', exact: true }).click();
    await manager.getByRole('button', { name: 'Details', exact: true }).click();
    const dialog = page.getByRole('dialog'); await expect(dialog.locator('.mt-job-items').getByRole('link', { name: label, exact: true })).toHaveAttribute('href', '/scenes/1');
    await expect(dialog.locator('.mt-job-items').getByRole('link', { name: label, exact: true })).toHaveAttribute('title', 'Scene ID: 1\nStudio code: ABP-101\nTitle: Example film 1');
    await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  }
  await page.reload(); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(manager.getByRole('combobox', { name: 'Scene labels in management', exact: true })).toHaveValue('id');
});

test('missing studio codes or deleted scenes fall back to scene ID labels', async ({ page }) => {
  await translator(page, { config: { scene_label: 'code' }, sceneMetadata: { '1': { title: 'Original title', code: '' } }, entries: [{ key: { entity_id: '1', field: 'title', source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: 'Translation', original: 'Original' }, { key: { entity_id: '99999', field: 'title', source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: 'Deleted scene translation', original: 'Original' }] });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager.locator('.mt-translation').first().getByRole('link', { name: '1', exact: true })).toHaveAttribute('href', '/scenes/1');
  await expect(manager.locator('.mt-translation').last().getByRole('link', { name: '99999', exact: true })).toHaveAttribute('href', '/scenes/99999');
});

test('long title labels wrap in management lists and task dialogs on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const title = 'A'.repeat(400);
  await translator(page, { config: { scene_label: 'title' }, sceneMetadata: { '1': { title } }, jobs: [failedJob()], entries: [{ key: { entity_id: '1', field: 'title', source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: 'Translation', original: 'Original' }] });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await expect(manager.locator('.mt-scene-link')).toHaveText(title);
  expect(await manager.locator('.mt-manager-panel').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await manager.getByRole('tab', { name: 'Tasks', exact: true }).click(); await manager.getByRole('button', { name: 'Details', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog.locator('.mt-scene-link')).toHaveText(title);
  expect(await dialog.locator('.modal-content').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.locator('.modal-footer').getByRole('button', { name: 'Close', exact: true }).click();
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await manager.getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect(dialog).toHaveAccessibleName('Delete cached translation');
  await expect(dialog.getByRole('link')).toHaveText(title);
  expect(await dialog.locator('.modal-content').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('scene translation revalidation never replaces existing translated text with originals', async ({ page }) => {
  const options = { config: { auto_translate: false } }, { state } = await translator(page, options);
  await page.goto('/scenes/1'); await toggle(page).click();
  const title = page.locator('.jav-detail-title'), details = page.locator('.tab-pane.active .pre');
  await expect(title).toHaveText('Translated title 1'); await expect(details).toContainText('Translated details');
  options.deferOperations = ['translations.lookup'];
  await page.locator('.mt-scene-translate').click();
  await expect.poll(() => typeof state.releaseOperations['translations.lookup']).toBe('function');
  try {
    await expect(title).toHaveText('Translated title 1'); await expect(details).toContainText('Translated details');
  } finally { options.deferOperations = []; state.releaseOperations['translations.lookup'](); }
  await expect(title).toHaveText('Translated title 1');
});

test('scene more menu deletes target-language translations after confirmation without immediate regeneration', async ({ page }) => {
  const options = { config: { base_url: 'http://synthetic.invalid/v1', model: 'mock-model' } };
  const { calls } = await translator(page, options); await page.goto('/scenes/1'); await toggle(page).click();
  await expect(page.locator('.jav-detail-title')).toHaveText('Translated title 1');
  await page.locator('#operation-menu').click(); await page.getByRole('button', { name: 'Delete translations', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog).toHaveAccessibleName('Delete scene translations');
  await expect(dialog).toContainText('title and details');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(dialog).toHaveCount(0);
  expect(calls.filter(c => c.operation === 'translations.delete_scene')).toHaveLength(0);
  await page.locator('#operation-menu').click(); await page.getByRole('button', { name: 'Delete translations', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete translations', exact: true }).click(); await expect(dialog).toHaveCount(0);
  await expect(page.locator('.jav-detail-title')).toHaveText('Example film 1');
  await expect(page).toHaveTitle('ABP-101 · Example film 1 | Scenes | Stash');
  await expect(page.locator('.tab-pane.active .pre')).toHaveText('Original scene details');
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Scene translations deleted.');
  await expect(page.locator('.scene-tabs .mt-message')).toHaveCount(0);
  expect(calls.find(c => c.operation === 'translations.delete_scene').payload).toEqual({ id: '1', target_locale: 'zh-Hans' });
  expect(calls.filter(c => c.operation === 'jobs.submit')).toHaveLength(0);
});

test('scene deletion errors remain inside the confirmation dialog', async ({ page }) => {
  await translator(page, { failOperations: { 'translations.delete_scene': 'Cannot delete cached translations.' } });
  await page.goto('/scenes/1'); await page.locator('#operation-menu').click();
  await page.getByRole('button', { name: 'Delete translations', exact: true }).click();
  const dialog = page.getByRole('dialog'); await dialog.getByRole('button', { name: 'Delete translations', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Cannot delete cached translations.');
  await expect(dialog.getByRole('button', { name: 'Delete translations', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(dialog).toHaveCount(0);
});


for (const variant of [{ name: 'new translation', cached: false }, { name: 'translation with cached text', cached: true }]) {
  test(`scene toolbar tracks queued and finished work: ${variant.name}`, async ({ page }) => {
    const options = { missing: !variant.cached, config: { auto_translate: false }, pendingOnRetranslate: true, workState: 'succeeded' };
    const { state } = await translator(page, options); await page.goto('/scenes/1');
    const translate = page.locator('.mt-scene-translate');
    if (variant.cached) { await toggle(page).click(); await expect(page.locator('.jav-detail-title')).toHaveText('Translated title 1'); }
    await expect(translate).not.toHaveAttribute('title', /Translation is (queued|running)/);
    options.workState = 'queued'; options.deferOperations = ['translations.lookup'];
    await translate.click();
    await expect(translate).toHaveAttribute('title', /Translation is (queued|running)/);
    await expect.poll(() => typeof state.releaseOperations['translations.lookup']).toBe('function');
    try { if (variant.cached) await expect(page.locator('.jav-detail-title')).toHaveText('Translated title 1'); }
    finally { options.deferOperations = []; state.releaseOperations['translations.lookup'](); }
    await expect(translate).toBeDisabled();
    await expect(translate.locator('[data-icon=language]')).toHaveCount(1);
    options.workState = 'running'; state.emitTask();
    await expect(translate).toHaveAttribute('title', /Translation is running/);
    await expect(translate.locator('[role=status]')).toHaveCount(1);
    await expect(translate.locator('[data-icon=language]')).toHaveCount(1);
    options.workState = 'succeeded'; state.ready = true;
    await expect.poll(() => state.liveSubscriptions).toBeGreaterThan(0); state.emitTask();
    await expect(translate).not.toHaveAttribute('title', /Translation is (queued|running)/);
    await expect(translate).toBeEnabled();
    if (variant.cached) await expect(page.locator('.jav-detail-title')).toHaveText('Translated title 1');
  });
}



test('scene button follows work started elsewhere even in Original mode with automatic translation disabled', async ({ page }) => {
  const options = { config: { auto_translate: false, fields: ['title'] }, sceneWork: { queued: 1, running: 0 } };
  const { state, calls } = await translator(page, options); await page.goto('/scenes/1');
  const translate = page.locator('.mt-scene-translate');
  await expect(translate).toBeDisabled(); await expect(translate).toHaveAttribute('title', /Translation is queued/);
  await expect(translate.locator('[data-icon=clock]')).toHaveCount(1);
  options.sceneWork = { queued: 0, running: 1 };
  await expect.poll(() => state.liveSubscriptions).toBeGreaterThan(0); state.emitTask();
  await expect(translate).toHaveAttribute('title', /Translation is running/);
  options.sceneWork = { queued: 0, running: 0 }; state.emitTask();
  await expect(translate).toBeEnabled();
  expect(calls.filter(c => ['jobs.submit', 'translations.retranslate'].includes(c.operation))).toHaveLength(0);
});

const cachedField = (id = '1', field = 'title') => ({ key: { entity_id: id, field, source_hash: 'a'.repeat(64), target_locale: 'zh-Hans' }, text: `Translated ${field}`, original: `Original ${field}` });

test('cached-field deletion uses a scoped native modal, cancellation and native success feedback', async ({ page }) => {
  const { calls } = await translator(page, { entries: [cachedField(), cachedField('1', 'details')] });
  page.on('dialog', () => { throw new Error('Unexpected browser confirmation dialog'); });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  const trigger = manager.locator('.mt-translation').first().getByRole('button', { name: 'Delete translation', exact: true });
  await trigger.click(); const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Delete cached translation');
  await expect(dialog).toContainText('Scene title · zh-Hans');
  await expect(dialog.getByRole('link', { name: '1', exact: true })).toHaveAttribute('title', 'Scene ID: 1\nStudio code: ABP-101\nTitle: Example film 1');
  expect(calls.filter(call => call.operation === 'translations.delete')).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused(); await expect(manager.locator('.mt-translation')).toHaveCount(2);
  await trigger.click(); await dialog.getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect(dialog).toHaveCount(0); await expect(manager.locator('.mt-translation')).toHaveCount(1);
  await expect(manager.locator('.mt-translation')).toContainText('Scene details');
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Cached translation deleted.');
  expect(calls.filter(call => call.operation === 'translations.delete').map(call => call.payload)).toEqual([{ keys: [cachedField().key] }]);
});

test('cached-field deletion failures remain in the dialog and retry only the chosen field', async ({ page }) => {
  const options = { entries: [cachedField()], failOperations: { 'translations.delete': 'Cannot delete this field.' } };
  const { calls } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await manager.getByRole('button', { name: 'Delete translation', exact: true }).click(); const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Cannot delete this field.'); await expect(manager.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Delete translation', exact: true })).toBeEnabled();
  options.failOperations = {}; await dialog.getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect(dialog).toHaveCount(0); await expect(manager.locator('.mt-translation')).toHaveCount(0);
  expect(calls.filter(call => call.operation === 'translations.delete').map(call => call.payload)).toEqual([{ keys: [cachedField().key] }, { keys: [cachedField().key] }]);
});

test('pending cached-field deletion blocks dismissal and duplicate submission', async ({ page }) => {
  const options = { entries: [cachedField()], deferOperations: ['translations.delete'] };
  const { calls, state } = await translator(page, options); await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-page').getByRole('tab', { name: 'Translations', exact: true }).click();
  await page.locator('.mt-page').getByRole('button', { name: 'Delete translation', exact: true }).click(); const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect.poll(() => typeof state.releaseOperations['translations.delete']).toBe('function');
  try {
    await expect(dialog.getByRole('button', { name: 'Delete translation', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
    expect(calls.filter(call => call.operation === 'translations.delete')).toHaveLength(1);
  } finally { options.deferOperations = []; state.releaseOperations['translations.delete'](); }
  await expect(dialog).toHaveCount(0);
});

test('cleanup success uses the actual deleted count in the native toast', async ({ page }) => {
  await translator(page, { operationResults: { 'translations.cleanup': { deleted: 1 } } });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await manager.getByRole('button', { name: 'Preview stale/orphan cleanup', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog).toContainText('2 stale or orphaned fields');
  await dialog.getByRole('button', { name: 'Confirm cleanup', exact: true }).click(); await expect(dialog).toHaveCount(0);
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Removed 1 cached translation field.');
});

test('a successful deletion is not reported as failed when the following list refresh fails', async ({ page }) => {
  const options = { entries: [cachedField()] }; await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Translations', exact: true }).click();
  await manager.getByRole('button', { name: 'Delete translation', exact: true }).click();
  options.failOperations = { 'translations.list': 'Cannot refresh the translation list.' };
  await page.getByRole('dialog').getByRole('button', { name: 'Delete translation', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Cached translation deleted.');
  await expect(manager.locator('.mt-translation')).toHaveCount(0);
  await expect(manager.getByRole('alert')).toContainText('Cannot refresh the translation list.');
});

test('parameter tree edits nested objects and arrays with a fixed root and lossless saves', async ({ page }) => {
  const original = '{"thinking":{"type":"disabled"},"seed":9007199254740993}';
  const { state, calls } = await translator(page, { config: { request_parameters: original } });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const setting = manager.locator('#mt-setting-request_parameters'); await setting.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog'), group = name => dialog.getByRole('row', { name, exact: true });
  const root = group('Root object'); await expect(root.getByLabel('Key', { exact: true })).toHaveText('Object');
  await expect(root.getByLabel('Key', { exact: true })).toHaveAttribute('aria-readonly', 'true');
  await expect(root.getByLabel('Type', { exact: true })).toBeDisabled(); await expect(root.getByLabel('Value', { exact: true })).toHaveText('2 items');
  await expect(root.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  await expect(group('Parameter 1.1').getByLabel('Key', { exact: true })).toHaveText('type');
  await group('Parameter 1.1').getByLabel('Value', { exact: true }).fill('enabled');
  await group('Parameter 1').getByRole('button', { name: 'Collapse parameter 1', exact: true }).click();
  await expect(group('Parameter 1.1')).toHaveCount(0);
  await group('Parameter 1').getByRole('button', { name: 'Add item to parameter 1', exact: true }).click();
  const nested = group('Parameter 1.2'); await expect(nested.getByLabel('Key', { exact: true })).toBeFocused();
  await nested.getByLabel('Key', { exact: true }).fill('samples'); await nested.getByLabel('Type', { exact: true }).selectOption('array');
  await nested.getByRole('button', { name: 'Add item to parameter 1.2', exact: true }).click();
  const item = group('Parameter 1.2.1'); await expect(item.getByLabel('Key', { exact: true })).toHaveText('Item[0]');
  await expect(item.getByLabel('Key', { exact: true })).toHaveAttribute('aria-readonly', 'true'); await expect(item.getByLabel('Value', { exact: true })).toBeFocused();
  await item.getByLabel('Type', { exact: true }).selectOption('object');
  await item.getByRole('button', { name: 'Add item to parameter 1.2.1', exact: true }).click();
  const number = group('Parameter 1.2.1.1'); await number.getByLabel('Key', { exact: true }).fill('budget');
  await number.getByLabel('Type', { exact: true }).selectOption('number'); await number.getByLabel('Value', { exact: true }).fill('9007199254740993');
  await nested.getByRole('button', { name: 'Add item to parameter 1.2', exact: true }).click();
  await group('Parameter 1.2.2').getByLabel('Value', { exact: true }).fill('second');
  await nested.getByRole('button', { name: 'Add item to parameter 1.2', exact: true }).click();
  await group('Parameter 1.2.3').getByLabel('Type', { exact: true }).selectOption('boolean');
  await group('Parameter 1.2.3').getByLabel('Value', { exact: true }).selectOption('true');
  await group('Parameter 1.2.2').getByRole('button', { name: 'Remove parameter 1.2.2', exact: true }).click();
  await expect(group('Parameter 1.2.2').getByLabel('Key', { exact: true })).toHaveText('Item[1]');
  await expect(group('Parameter 1.2.2').getByLabel('Value', { exact: true })).toHaveValue('true');
  await expect(nested.getByLabel('Value', { exact: true })).toHaveText('2 items');
  await root.getByRole('button', { name: 'Collapse root object', exact: true }).click();
  await expect(group('Parameter 1')).toHaveCount(0);
  expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(dialog).toHaveCount(0);
  expect(state.config.request_parameters).toBe('{"thinking":{"type":"enabled","samples":[{"budget":9007199254740993},true]},"seed":9007199254740993}');
  await setting.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(group('Parameter 1.2.1.1').getByLabel('Value', { exact: true })).toHaveText('9007199254740993');
  await group('Parameter 1').getByRole('button', { name: 'Remove parameter 1', exact: true }).click();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await discardParameterChanges(page); await expect(setting.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
  expect(state.config.request_parameters).toContain('samples');
});

test('parameter tree validates nested keys and primitive types and can clear all root items', async ({ page }) => {
  const { state, calls } = await translator(page, { config: { request_parameters: '{"custom":{"value":1},"seed":2}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page');
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click(); const setting = manager.locator('#mt-setting-request_parameters');
  await setting.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog'), group = name => dialog.getByRole('row', { name, exact: true });
  await group('Parameter 1').getByRole('button', { name: 'Add item to parameter 1', exact: true }).click();
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Enter a key');
  await group('Parameter 1.2').getByLabel('Key', { exact: true }).fill('value');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(page.locator('.toast-container:not(.hidden)')).toContainText('unique');
  await group('Parameter 1.2').getByLabel('Key', { exact: true }).fill('other'); await group('Parameter 1.2').getByLabel('Type', { exact: true }).selectOption('null');
  await expect(group('Parameter 1.2').getByLabel('Value', { exact: true })).toHaveAttribute('aria-readonly', 'true');
  await group('Parameter 1.1').getByLabel('Value', { exact: true }).fill('"wrong"');
  await group('Parameter 1').getByRole('button', { name: 'Collapse parameter 1', exact: true }).click();
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(page.locator('.toast-container:not(.hidden)')).toContainText('selected type');
  await expect(group('Parameter 1.1')).toBeVisible(); await group('Parameter 1.1').getByLabel('Value', { exact: true }).fill('1');
  await group('Parameter 2').getByLabel('Key', { exact: true }).fill('model');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(page.locator('.toast-container:not(.hidden)')).toContainText('cannot include "model"');
  expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
  await group('Parameter 1').getByRole('button', { name: 'Remove parameter 1', exact: true }).click();
  await group('Parameter 1').getByRole('button', { name: 'Remove parameter 1', exact: true }).click();
  await expect(group('Root object').getByLabel('Value', { exact: true })).toHaveText('0 items');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(dialog).toHaveCount(0);
  expect(state.config.request_parameters).toBe('{}'); await expect(setting.locator('.value')).toHaveText('Not configured');
});

test('parameter tree preserves mobile drafts during configuration synchronization and cancel', async ({ page }) => {
  const prompt = 'Long synthetic instruction. '.repeat(500);
  const { state, calls } = await translator(page, { config: { custom_prompt: prompt, request_parameters: '{"custom":[{"nested":{"text":"hello"}}]}' } });
  await page.setViewportSize({ width:390, height:844 }); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  const setting = manager.locator('#mt-setting-request_parameters'); await setting.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog'), leaf = dialog.getByRole('row', { name: 'Parameter 1.1.1.1', exact: true });
  await leaf.getByLabel('Value', { exact: true }).fill('draft');
  const reads = calls.filter(call => call.operation === 'settings.get').length;
  state.config = { ...state.config, request_parameters: '{"custom":true,"other":null}' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(leaf.getByLabel('Value', { exact: true })).toHaveText('draft');
  expect(calls.filter(call => call.operation === 'settings.get')).toHaveLength(reads);
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await discardParameterChanges(page);
  await expect(setting.locator('.value')).toHaveText('Configured: 2 top-level parameters, 2 items total');
  await setting.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(dialog.getByRole('row', { name:'Parameter 1', exact:true }).getByLabel('Type', { exact:true })).toHaveValue('boolean');
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await manager.locator('#mt-setting-custom_prompt').getByRole('button', { name:'Edit', exact:true }).click();
  await expect(dialog.getByRole('textbox', { name:'Additional translation requirements', exact:true })).toHaveValue(prompt);
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click();
  expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
});

test('parameter table has one header, inline cells, type icons and a synchronized read-only JSON pane', async ({ page }) => {
  await translator(page, { config: { request_parameters: '{"thinking":{"type":"disabled"},"seed":9007199254740993,"array":[],"flag":true,"empty":null}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'), table = dialog.getByRole('table', { name:'Request parameter tree', exact:true });
  await expect(table.locator('thead')).toHaveCount(1);
  for (const name of ['Key','Type','Value']) await expect(table.getByRole('columnheader', { name, exact:true })).toHaveCount(1);
  await expect(table.locator('.form-group, textarea, input')).toHaveCount(0);
  const preview = dialog.getByLabel('Formatted JSON (read only)', { exact:true });
  const initial = await preview.textContent(); expect(initial).toContain('\n  "thinking": {\n    "type": "disabled"\n  }'); expect(initial).toContain('9007199254740993');
  await expect(preview).not.toHaveAttribute('contenteditable', 'true');
  const previewBox = await preview.boundingBox(), tableBox = await table.boundingBox(); expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(tableBox.x);
  for (const type of ['object','array','string','number','boolean','null']) await expect(table.locator(`.mt-parameter-type-icon[data-type="${type}"] svg`).first()).toBeVisible();
  const value = table.getByRole('row', { name:'Parameter 1.1', exact:true }).getByRole('textbox', { name:'Value', exact:true });
  await value.fill('enabled'); await expect(preview).toContainText('"type": "enabled"');
  await value.press('End'); await value.press('!'); await value.press('Enter');
  await expect(value).toHaveText('enabled!'); await expect(value).not.toBeFocused();
  expect(await value.evaluate(node => getComputedStyle(node).whiteSpace)).toBe('nowrap');
  const number = table.getByRole('row', { name:'Parameter 2', exact:true }).getByRole('textbox', { name:'Value', exact:true });
  await number.fill('bad'); await expect(preview.locator('.mt-json-error[data-error-kind="syntax"]')).toHaveText('bad'); await expect(dialog.getByRole('status')).toHaveCount(0);
  await expect(preview).toContainText('\"seed\": bad'); await expect(preview).not.toContainText('9007199254740993');
  await number.fill('9007199254740995'); await expect(preview).toContainText('9007199254740995'); await expect(dialog.getByRole('status')).toHaveCount(0);
  await table.getByRole('row', { name:'Root object', exact:true }).getByRole('button', { name:'Collapse root object', exact:true }).click();
  await expect(preview).toContainText('"type": "enabled!"');
  await table.getByRole('row', { name:'Root object', exact:true }).getByRole('button', { name:'Expand root object', exact:true }).click();
  await page.screenshot({ path: '.local/screenshots/translator-parameter-table.png' });
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click(); await discardParameterChanges(page);
});


test('draft preview strictly mirrors every intermediate key, value, type and structure edit', async ({ page }) => {
  const { calls } = await translator(page, { config: { request_parameters: '{"alpha":{"child":"old"},"seed":2}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'), row = name => dialog.getByRole('row', { name, exact:true });
  const preview = dialog.getByLabel('Formatted JSON (read only)', { exact:true });
  const key = row('Parameter 1').getByRole('textbox', { name:'Key', exact:true });
  await key.focus(); await key.press('End');
  for (const remaining of ['alph','alp','al','a','']) {
    await key.press('Backspace'); await expect(key).toHaveText(remaining);
    await expect(preview).toContainText(JSON.stringify(remaining) + ': {');
    if (remaining !== 'alpha') await expect(preview).not.toContainText('"alpha"');
  }
  await row('Root object').getByRole('button', { name:'Add item to root object', exact:true }).click();
  await expect(preview).toContainText('"": ""');
  const added = row('Parameter 3'); await added.getByLabel('Type', { exact:true }).selectOption('object');
  await expect(preview).toContainText('"": {}');
  await added.getByRole('button', { name:'Add item to parameter 3', exact:true }).click();
  await expect(preview).toContainText('"": {\n    "": ""\n  }');
  await row('Parameter 3.1').getByLabel('Key', { exact:true }).fill('child');
  await row('Parameter 3.1').getByLabel('Value', { exact:true }).fill('new');
  await expect(preview).toContainText('"child": "new"');
  await key.fill('same'); await added.getByLabel('Key', { exact:true }).fill('same');
  expect((await preview.textContent()).match(/"same":/g)).toHaveLength(2);
  await row('Parameter 2').getByLabel('Key', { exact:true }).fill('model');
  await expect(preview).toContainText('"model": 2');
  const value = row('Parameter 2').getByLabel('Value', { exact:true });
  for (const next of ['', '-', 'bad', '9007199254740993']) {
    await value.fill(next); await expect(preview).toContainText('"model": ' + next + ',');
  }
  await row('Parameter 2').getByLabel('Type', { exact:true }).selectOption('string');
  await expect(preview).toContainText('"model": "9007199254740993"');
  await row('Parameter 2').getByLabel('Value', { exact:true }).fill(''); await expect(preview).toContainText('"model": ""');
  await row('Parameter 2').getByLabel('Type', { exact:true }).selectOption('boolean');
  await row('Parameter 2').getByLabel('Value', { exact:true }).selectOption('true'); await expect(preview).toContainText('"model": true');
  await row('Parameter 2').getByLabel('Type', { exact:true }).selectOption('null'); await expect(preview).toContainText('"model": null');
  await added.getByLabel('Type', { exact:true }).selectOption('array'); await expect(preview).toContainText('"same": [\n    "new"\n  ]');
  await added.getByRole('button', { name:'Remove parameter 3', exact:true }).click(); await expect(preview).not.toContainText('"new"');
  await dialog.getByRole('button', { name:'Confirm', exact:true }).click(); await expect(page.locator('.toast-container:not(.hidden)')).toContainText('cannot include');
  expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click(); await discardParameterChanges(page);
});

for (const scheme of ['light', 'dark']) test(`parameter editor surfaces remain readable in ${scheme} native controls`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme });
  await translator(page, { config: { request_parameters: '{"samples":[true,null,"text"]}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'), preview = dialog.getByLabel('Formatted JSON (read only)', { exact:true });
  const text = await preview.textContent(), gutters = preview.locator('.mt-json-line-number');
  await expect(gutters).toHaveCount(text.split('\n').length);
  expect(await gutters.evaluateAll(nodes => nodes.map(node => Number(node.dataset.lineNumber)))).toEqual(text.split('\n').map((_, index) => index + 1));
  const surfaces = await dialog.evaluate(node => {
    const option = getComputedStyle(node.querySelector('option')), pane = getComputedStyle(node.querySelector('pre')), modal = getComputedStyle(node.querySelector('.modal-content'));
    const cell = getComputedStyle(node.querySelector('td')), header = getComputedStyle(node.querySelector('th'));
    return { optionFG:option.color, optionBG:option.backgroundColor, paneBG:pane.backgroundColor, modalBG:modal.backgroundColor, borders:[cell.borderLeftWidth,cell.borderRightWidth,cell.borderTopWidth,cell.borderBottomWidth,header.borderRightWidth], icon:node.querySelector('.mt-parameter-type-icon[data-type="array"] svg').dataset.icon };
  });
  expect(surfaces.optionFG).not.toBe(surfaces.optionBG);
  expect(surfaces.optionBG).not.toBe('rgba(0, 0, 0, 0)');
  expect(surfaces.paneBG).not.toBe(surfaces.modalBG); expect(surfaces.paneBG).not.toBe('rgba(0, 0, 0, 0)');
  expect(surfaces.borders, JSON.stringify(surfaces)).toEqual(['1px','1px','1px','1px','1px']); expect(surfaces.icon).toBe('cubes');
  await page.screenshot({ path: `.local/screenshots/translator-parameter-surfaces-${scheme}.png` });
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click();
});

test('JSON diagnostics underline every invalid token live and confirmation uses the native error toast', async ({ page }) => {
  const { calls } = await translator(page, { config:{ request_parameters:'{"custom":{"a":1,"b":2},"count":2}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'), row = name => dialog.getByRole('row', { name, exact:true }), preview = dialog.getByLabel('Formatted JSON (read only)', { exact:true });
  await row('Parameter 1').getByLabel('Key', { exact:true }).fill('');
  await expect(preview.locator('.mt-json-error')).toHaveCount(1); await expect(preview.locator('.mt-json-error')).toHaveText('""');
  await row('Parameter 1.2').getByLabel('Key', { exact:true }).fill('a');
  await row('Parameter 2').getByLabel('Value', { exact:true }).fill('-');
  await expect(preview.locator('.mt-json-error')).toHaveCount(4);
  await expect(preview.locator('[data-error-kind="syntax"]')).toHaveText('-');
  expect(await preview.locator('.mt-json-error').first().evaluate(node => getComputedStyle(node).textDecorationStyle)).toBe('wavy');
  await row('Parameter 2').getByLabel('Value', { exact:true }).fill('');
  await expect(preview.locator('.mt-json-error-empty')).toHaveCount(1);
  await expect(preview).toContainText('"count": ');
  await row('Parameter 1').getByRole('button', { name:'Collapse parameter 1', exact:true }).click();
  await dialog.getByRole('button', { name:'Confirm', exact:true }).click();
  const toast = page.locator('.toast-container:not(.hidden)'); await expect(toast).toContainText('Enter a key');
  await expect(dialog.getByRole('alert')).toHaveCount(0); await expect(dialog).toBeVisible();
  expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
  const visibleToast = toast.locator('.toast'); await expect(visibleToast).toBeVisible();
  expect(await visibleToast.evaluate(node => { const box = node.getBoundingClientRect(); return !!document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('.toast'); })).toBe(true);
  await page.screenshot({path:'.local/screenshots/translator-diagnostic-toast.png'});
  await row('Parameter 1').getByLabel('Key', { exact:true }).fill('custom');
  await row('Parameter 1.2').getByLabel('Key', { exact:true }).fill('b');
  await row('Parameter 2').getByLabel('Value', { exact:true }).fill('9007199254740993');
  await expect(preview.locator('.mt-json-error')).toHaveCount(0); await expect(preview).toContainText('9007199254740993');
  await dialog.getByRole('button', { name:'Confirm', exact:true }).click(); await expect(dialog).toHaveCount(0);
});

test('parameter save failures use the native toast and retain the modal draft for retry', async ({ page }) => {
  const options = { rejectSettings:true, config:{ request_parameters:'{"reasoning_effort":"medium"}' } };
  const { state } = await translator(page, options);
  await page.goto('/settings?tab=plugins#metadata-translator'); const manager = page.locator('.mt-page'); await manager.getByRole('tab', { name:'Settings', exact:true }).click();
  await manager.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'), value = dialog.getByRole('row', { name:'Parameter 1', exact:true }).getByLabel('Value', { exact:true });
  await value.fill('high'); await dialog.getByRole('button', { name:'Confirm', exact:true }).click();
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Unable to save settings.');
  await expect(dialog).toBeVisible(); await expect(value).toHaveText('high'); await expect(manager.locator('.mt-message')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name:'Confirm', exact:true })).toBeEnabled();
  options.rejectSettings = false; await dialog.getByRole('button', { name:'Confirm', exact:true }).click(); await expect(dialog).toHaveCount(0);
  expect(state.config.request_parameters).toBe('{"reasoning_effort":"high"}');
});

test('pending parameter saves prevent duplicate confirmation, editing and dismissal', async ({ page }) => {
  const { state, calls } = await translator(page, { deferSettings:true, config:{ request_parameters:'{"temperature":0.5}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'); await dialog.getByRole('button', { name:'Confirm', exact:true }).click();
  await expect.poll(() => !!state.releaseSettings).toBe(true);
  try {
    for (const name of ['Confirm','Cancel']) await expect(dialog.getByRole('button', { name, exact:true })).toBeDisabled();
    await expect(dialog.getByRole('row', { name:'Parameter 1', exact:true }).getByLabel('Value', { exact:true })).toHaveAttribute('aria-readonly','true');
    await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
    expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(1);
  } finally { state.releaseSettings(); }
  await expect(dialog).toHaveCount(0);
});

for (const viewport of [{width:1440,height:1000}, {width:390,height:844}, {width:1440,height:400}]) test(`parameter modal overflow limits at ${viewport.width}x${viewport.height}px`, async ({ page }) => {
  const parameters = JSON.stringify(Object.fromEntries(Array.from({length:100}, (_, index) => [`parameter_${index}`, 'value'])));
  const { state } = await translator(page, { config:{ request_parameters:parameters } }); await page.setViewportSize(viewport);
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog');
  const size = await dialog.evaluate(node => {
    const pre = node.querySelector('pre'), table = node.querySelector('.mt-parameter-table-scroll'), content = node.querySelector('.modal-content'), body = node.querySelector('.modal-body');
    return { rootFont:parseFloat(getComputedStyle(document.documentElement).fontSize), bodyMax:getComputedStyle(body).maxHeight, bodyOverflow:getComputedStyle(body).overflowY, bodyScroll:body.scrollHeight > body.clientHeight, contentMax:getComputedStyle(content).maxHeight, contentHeight:content.getBoundingClientRect().height, outerOverflow:getComputedStyle(node).overflowY, preMax:getComputedStyle(pre).maxHeight, tableMax:getComputedStyle(table).maxHeight, preScroll:pre.scrollHeight > pre.clientHeight, tableScroll:table.scrollHeight > table.clientHeight };
  });
  console.log(`Parameter modal ${viewport.width}px: ${JSON.stringify(size)}`);
  const limit = viewport.height - (viewport.width < 768 ? 1 : 2) * size.rootFont;
  expect(parseFloat(size.contentMax)).toBeCloseTo(limit, 0); expect(size.contentHeight).toBeLessThanOrEqual(limit + 1);
  expect(size.bodyMax).toBe('none'); expect(size.bodyOverflow).toBe('auto');
  if (viewport.height === 400) { expect(size.contentHeight).toBeCloseTo(limit, 0); expect(size.bodyScroll).toBe(true); }
  for (const part of ['.modal-header','.modal-footer']) {
    const box = await dialog.locator(part).boundingBox(); expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
  expect(size.preScroll).toBe(true); expect(size.tableScroll).toBe(true);
  expect(parseFloat(size.tableMax)).toBeCloseTo(viewport.height * .7, 0);
  expect(parseFloat(size.preMax)).toBeCloseTo(viewport.width < 768 ? 12 * size.rootFont : viewport.height * .65, 0);
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click();
  state.config = { ...state.config, request_parameters:'{}' }; await page.reload();
  await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const compact = await dialog.locator('.modal-content').boundingBox();
  expect(compact.height).toBeLessThan(size.contentHeight - 50);
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click();
});

test('parameter action buttons keep fixed add and delete slots for all node types', async ({ page }) => {
  await translator(page, { config:{ request_parameters:'{"object":{"leaf":"text"},"array":[]}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const dialog = page.getByRole('dialog'), root = dialog.getByRole('row', { name:'Root object', exact:true }), object = dialog.getByRole('row', { name:'Parameter 1', exact:true }), leaf = dialog.getByRole('row', { name:'Parameter 1.1', exact:true }), array = dialog.getByRole('row', { name:'Parameter 2', exact:true });
  const rootAdd = await root.locator('.mt-parameter-add').boundingBox(), objectAdd = await object.locator('.mt-parameter-add').boundingBox(), arrayAdd = await array.locator('.mt-parameter-add').boundingBox();
  const objectRemove = await object.locator('.mt-parameter-remove').boundingBox(), leafRemove = await leaf.locator('.mt-parameter-remove').boundingBox();
  expect(Math.abs(rootAdd.x - objectAdd.x)).toBeLessThan(1); expect(Math.abs(rootAdd.x - arrayAdd.x)).toBeLessThan(1);
  expect(objectRemove.x + objectRemove.width).toBeLessThan(rootAdd.x);
  expect(await object.locator('.mt-parameter-actions').evaluate(node => Math.abs(node.querySelector('.mt-parameter-add').getBoundingClientRect().y - node.querySelector('.mt-parameter-remove').getBoundingClientRect().y))).toBeLessThan(1); expect(Math.abs(objectRemove.x - leafRemove.x)).toBeLessThan(1);
  await expect(root.locator('.mt-parameter-remove')).toHaveCount(0); await expect(leaf.locator('.mt-parameter-add')).toHaveCount(0);
  await dialog.getByRole('button', { name:'Cancel', exact:true }).click(); await expect(dialog).toHaveCount(0);
});

test('canceling edited parameter drafts requires discard confirmation and can continue editing', async ({ page }) => {
  const original = '{"thinking":{"type":"disabled"}}';
  const { calls, state } = await translator(page, { config:{ request_parameters:original } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  const trigger = page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }); await trigger.click();
  const editor = page.getByRole('dialog', { name:'Additional request parameters', exact:true });
  const field = editor.getByRole('row', { name:'Parameter 1.1', exact:true }).getByLabel('Value', { exact:true });
  await field.fill('enabled'); await editor.getByRole('button', { name:'Cancel', exact:true }).click();
  const confirmation = page.getByRole('dialog', { name:'Discard unsaved changes?', exact:true });
  await expect(confirmation).toBeVisible(); await expect(confirmation.getByRole('button', { name:'Continue editing', exact:true })).toBeFocused();
  expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
  await confirmation.getByRole('button', { name:'Continue editing', exact:true }).click(); await expect(confirmation).toHaveCount(0);
  await expect(editor).toBeVisible(); await expect(field).toHaveText('enabled'); await expect(editor.getByRole('button', { name:'Cancel', exact:true })).toBeFocused();
  await editor.getByRole('button', { name:'Cancel', exact:true }).click(); await discardParameterChanges(page); await expect(editor).toHaveCount(0); await expect(trigger).toBeFocused();
  expect(state.config.request_parameters).toBe(original);
  await trigger.click(); await expect(field).toHaveText('disabled'); await editor.getByRole('button', { name:'Cancel', exact:true }).click(); await expect(editor).toHaveCount(0);
});

test('closing edited parameters through Escape or the header also protects unsaved changes', async ({ page }) => {
  const { calls } = await translator(page, { config:{ request_parameters:'{"value":"original"}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  await page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }).click();
  const editor = page.getByRole('dialog', { name:'Additional request parameters', exact:true });
  await editor.getByRole('row', { name:'Parameter 1', exact:true }).getByLabel('Value', { exact:true }).fill('changed');
  await page.keyboard.press('Escape'); const confirmation = page.getByRole('dialog', { name:'Discard unsaved changes?', exact:true }); await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape'); await expect(confirmation).toHaveCount(0); await expect(editor).toBeVisible();
  await editor.locator('.modal-header').getByRole('button', { name:'Close', exact:true }).click(); await expect(confirmation).toBeVisible();
  await discardParameterChanges(page); await expect(editor).toHaveCount(0); expect(calls.filter(call => call.operation === 'settings.update')).toHaveLength(0);
});

test('parameter view changes and reverted data edits close without discard confirmation', async ({ page }) => {
  await translator(page, { config:{ request_parameters:'{"object":{"value":"original"}}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', { name:'Settings', exact:true }).click();
  const trigger = page.locator('#mt-setting-request_parameters').getByRole('button', { name:'Edit', exact:true }); await trigger.click();
  const editor = page.getByRole('dialog', { name:'Additional request parameters', exact:true });
  const value = editor.getByRole('row', { name:'Parameter 1.1', exact:true }).getByLabel('Value', { exact:true });
  await value.fill('changed'); await value.fill('original');
  await editor.getByRole('row', { name:'Parameter 1', exact:true }).getByRole('button', { name:'Collapse parameter 1', exact:true }).click();
  await editor.getByRole('row', { name:'Root object', exact:true }).getByRole('button', { name:'Add item to root object', exact:true }).click();
  await editor.getByRole('row', { name:'Parameter 2', exact:true }).getByRole('button', { name:'Remove parameter 2', exact:true }).click();
  await editor.getByRole('button', { name:'Cancel', exact:true }).click(); await expect(editor).toHaveCount(0);
  await expect(page.getByRole('dialog', { name:'Discard unsaved changes?', exact:true })).toHaveCount(0);
});

test('parameter summary counts nested rows and type choices follow container-first order', async ({ page }) => {
  await translator(page, { config:{ request_parameters:'{"a":{"b":1},"c":[true,{"d":null},[]],"e":""}' } });
  await page.goto('/settings?tab=plugins#metadata-translator'); await page.locator('.mt-page').getByRole('tab', {name:'Settings',exact:true}).click();
  const setting = page.locator('#mt-setting-request_parameters');
  await expect(setting.locator('.value')).toHaveText('Configured: 3 top-level parameters, 8 items total');
  await setting.getByRole('button', {name:'Edit',exact:true}).click();
  const dialog = page.getByRole('dialog', {name:'Additional request parameters',exact:true});
  await expect(dialog.locator('tbody tr')).toHaveCount(9);
  const options = await dialog.getByRole('row', {name:'Parameter 1',exact:true}).getByLabel('Type', {exact:true}).locator('option').evaluateAll(nodes => nodes.map(node => node.value));
  expect(options).toEqual(['object','array','string','number','boolean','null']);
  await dialog.getByRole('row', {name:'Parameter 2',exact:true}).getByRole('button', {name:'Add item to parameter 2',exact:true}).click();
  await dialog.getByRole('row', {name:'Parameter 2.4',exact:true}).getByLabel('Value', {exact:true}).fill('new');
  await dialog.getByRole('button', {name:'Confirm',exact:true}).click(); await expect(dialog).toHaveCount(0);
  await expect(setting.locator('.value')).toHaveText('Configured: 3 top-level parameters, 9 items total');
});

for (const width of [1440,390]) test(`task list starts with the same unique ID as task details at ${width}px`, async ({ page }) => {
  const id = '0123456789abcdef0123456789abcdef';
  await translator(page, { jobs:[{id,state:'failed',target_locale:'zh-Hans',created:Date.now(),total:2,done:1,failed:1,pending:0}] });
  await page.setViewportSize({width,height:900}); await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'), table = manager.locator('table.mt-table');
  await expect(table.getByRole('columnheader').first()).toHaveText('Task ID');
  const row = table.locator('.mt-job'); await expect(row.getByRole('cell').first()).toHaveText(id);
  await expect(row.locator('.mt-task-id')).toHaveAttribute('title',id);
  expect(await manager.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await row.getByRole('button', {name:'Details',exact:true}).click();
  const dialog = page.getByRole('dialog', {name:'Task details',exact:true}); await expect(dialog).toContainText(`Task: ${id}`);
  await dialog.locator('.modal-footer').getByRole('button', {name:'Close',exact:true}).click(); await expect(dialog).toHaveCount(0);
});


test('native queue shows all active scenes and follows individual completions without polling', async ({ page }) => {
  const token = 'a'.repeat(32), description = `Running plugin task: Metadata Translator ${token}`;
  const scene = id => ({ entity_id: id, target_locale: 'en', scene_ref: { id, code: `TEST-00${id}`, title: `Original scene ${id}` } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const { calls, state } = await translator(page, { config: { auto_translate: false },
    nativeJobs: [{ description }, { id: 'unrelated-job', description: 'Scanning library', status: 'READY' }],
    runtimeEntries: [{ token, state: 'running', scenes: [scene('1'), scene('2')] }],
  });
  await page.goto('/settings?tab=tasks');
  const row = page.locator('.job-table .job').filter({ has: page.locator('.mt-queue-label') });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.mt-queue-label')).toHaveText('Metadata Translator');
  await expect(row.locator('.mt-queue-original')).toBeHidden();
  await expect(row.locator('.mt-queue-details .job-subtask')).toHaveCount(2);
  await expect(row.getByRole('link', { name: 'TEST-001 · Original scene 1' })).toHaveAttribute('title', 'ID: 1\nStudio code: TEST-001\nTitle: Original scene 1');
  await expect(row.locator('button.stop')).toBeVisible();
  await expect(page.getByText('Scanning library', { exact: true })).toBeVisible();
  const reads = () => calls.filter(call => call.operation === 'runtime.status').length;
  const before = reads(); await page.waitForTimeout(1000); expect(reads()).toBe(before);
  state.runtimeEntries[0].scenes = [scene('2')]; state.emitTask('RUNNING', description);
  await expect(row.locator('.mt-queue-details .job-subtask')).toHaveCount(1);
  await expect(row.locator('.mt-queue-details')).toContainText('TEST-002');
  await expect(row.locator('.mt-queue-details')).not.toContainText('TEST-001');
  // A late snapshot must never resurrect details after a native terminal event.
  state.emitTask('FINISHED', description);
  await expect(row.locator('.mt-queue-details')).toBeEmpty();
  await page.goto('/scenes?disp=0');
  await expect(page.locator('.mt-queue-label')).toHaveCount(0);
  expect(errors).toEqual([]);
});


test('native terminal status discards delayed scene snapshots and page reentry recovers labels', async ({ page }) => {
  const token = 'b'.repeat(32), description = `Running plugin task: Metadata Translator ${token}`;
  const { state } = await translator(page, { config: { auto_translate: false }, nativeJobs: [{ description }],
    deferOperations: ['runtime.status'], runtimeEntries: [{ token, state: 'running', scenes: [{ entity_id: '1', target_locale: 'en', scene_ref: { id: '1', code: '', title: '' } }] }],
  });
  await page.goto('/settings?tab=tasks');
  const row = page.locator('.job-table .job').filter({ has: page.locator('.mt-queue-label') });
  await expect.poll(() => !!state.releaseOperations['runtime.status']).toBe(true);
  state.emitTask('FINISHED', description);
  await expect(row.locator('.job-status')).toHaveClass(/finished/);
  state.releaseOperations['runtime.status']();
  await expect(row.locator('.mt-queue-details')).toBeEmpty();
  await page.goto('/scenes?disp=0');
  await expect(page.locator('.mt-queue-label')).toHaveCount(0);
  state.releaseOperations['runtime.status'] = null;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings?tab=tasks');
  await expect.poll(() => !!state.releaseOperations['runtime.status']).toBe(true);
  state.releaseOperations['runtime.status']();
  await expect(row.locator('.mt-queue-label')).toHaveCount(1);
  await expect(row.locator('.mt-queue-details').getByRole('link', { name: '1', exact: true })).toHaveAttribute('href', '/scenes/1');
  await expect(row.locator('button.stop')).toBeVisible();
});


test('legacy React subscription fallback updates controls and survives navigation', { tag: '@smoke' }, async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await translator(page, { config: { auto_translate: false } });
  await page.route('**/plugin/metadata-translator/javascript', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const entry = 'const React = api.React, h = React.createElement;';
    expect(source).toContain(entry);
    await route.fulfill({ response, body: source.replace(entry, 'const React = { ...api.React, useSyncExternalStore: undefined }, h = React.createElement;') });
  });
  await page.goto('/scenes?disp=0');
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  await expect(toggle(page)).toHaveText('Original');
  await toggle(page).click();
  await expect(card.locator('.card-section-title')).toHaveText('Translated title 1');
  await toggle(page).click();
  await expect(card.locator('.card-section-title')).toHaveText('Example film 1');
  await page.goto('/settings?tab=plugins#metadata-translator');
  await expect(page.locator('.mt-page')).toBeVisible();
  await expect(toggle(page)).toHaveText('Original');
  await page.goto('/scenes?disp=0');
  await toggle(page).click();
  await expect(card.locator('.card-section-title')).toHaveText('Translated title 1');
  expect(errors).toEqual([]);
});


test('manager mounts without native settings and survives disable and re-enable', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const { calls, state } = await translator(page, { config: { auto_translate: false, language: 'en-GB', fields: ['details'] } });
  state.secret = true;
  let enabled = true;
  await page.route('**/graphql', async route => {
    const body = route.request().postDataJSON();
    if (body.query.includes('runPluginOperation') || !/\bplugins\s*\{/.test(body.query)) return route.fallback();
    const response = await route.fetch();
    const result = await response.json();
    if (Array.isArray(result.data?.plugins)) {
      result.data.plugins = result.data.plugins.map(plugin => plugin.id === 'metadata-translator' ? { ...plugin, enabled } : plugin);
    }
    await route.fulfill({ response, json: result });
  });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const group = page.locator('.setting-group').filter({ has: page.locator('h3').filter({ hasText: /^Metadata Translator \(/ }) });
  const manager = group.locator('.mt-page');
  await expect(manager).toBeVisible();
  await expect(group).toHaveClass(/collapsible/);
  const collapse = group.locator('.setting-group-collapse-button').first();
  await collapse.click(); await expect(manager).toBeHidden();
  await collapse.click(); await expect(manager).toBeVisible();
  enabled = false;
  await page.reload();
  await expect(group).toBeVisible();
  await expect(page.locator('.mt-page')).toHaveCount(0);
  await expect(group.getByText('Metadata Translator settings', { exact: true })).toHaveCount(0);
  await expect(group.locator('.plugin-settings input')).toHaveCount(0);
  enabled = true;
  await page.reload();
  await expect(manager).toBeVisible();
  await expect(collapse).toBeVisible();
  await manager.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(group.locator('#mt-setting-api-key .value')).toHaveText('Configured');
  expect(state.config.language).toBe('en-GB');
  expect(state.config.fields).toEqual(['details']);
  expect(calls.some(call => /^(settings\.update|translations\.(delete|cleanup))/.test(call.operation))).toBe(false);
  expect(errors).toEqual([]);
});


test('whole-library task entry previews incremental scope and requires confirmation', async ({ page }) => {
  const { calls } = await translator(page, { config: { auto_translate: false, fields: ['details'] } });
  await page.goto('/settings?tab=tasks');
  await expect(page.getByRole('button', { name: 'Resume translation queue', exact: true })).toBeVisible();
  await expect(page.getByText(/Submitted translations normally continue automatically/)).toBeVisible();
  const button = page.getByRole('button', { name: 'Complete library translations…', exact: true });
  await expect(button).toBeVisible(); await button.click();
  const dialog = page.getByRole('dialog', { name: 'Complete library translations', exact: true });
  await expect(dialog).toBeVisible(); await expect(dialog).toContainText('10000');
  await expect(dialog).toContainText('Scenes needing translation'); await expect(dialog).not.toContainText('Cached fields'); await expect(dialog).not.toContainText('Active fields');
  expect(calls.find(call => call.operation === 'library.begin').payload).toEqual({ target_locale: 'zh-Hans', fields: ['details'] });
  expect(calls.filter(call => call.operation === 'library.confirm')).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Start translation', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.find(call => call.operation === 'library.confirm').payload).toEqual({ plan_id: 'library-plan' });
  expect(calls.filter(call => call.operation === 'library.cancel')).toHaveLength(0);
});

test('whole-library preparation follows task events and cancellation never confirms', async ({ page }) => {
  const { calls, state } = await translator(page, { config: { auto_translate: false }, preparingLibrary: true });
  await page.goto('/settings?tab=plugins#metadata-translator');
  await page.locator('.mt-page').getByRole('button', { name: 'Complete library translations…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Complete library translations', exact: true });
  await expect(dialog.getByRole('status')).toContainText('Checking your library');
  await expect(dialog.getByRole('button', { name: 'Start translation', exact: true })).toBeDisabled();
  const reads = () => calls.filter(call => call.operation === 'library.get').length;
  const initial = reads(); await page.waitForTimeout(600); expect(reads()).toBe(initial);
  state.libraryPlan = { ...state.libraryPlan, phase: 'ready', checked_scenes: 10000 };
  state.emitTask('FINISHED');
  await expect(dialog.getByRole('button', { name: 'Start translation', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => calls.some(call => call.operation === 'library.cancel')).toBe(true);
  expect(calls.filter(call => call.operation === 'library.confirm')).toHaveLength(0);
});

test('closing a pending whole-library preview disposes its late plan and can reopen', async ({ page }) => {
  const { calls, state } = await translator(page, { config: { auto_translate: false }, deferOperations: ['library.begin'] });
  await page.goto('/settings?tab=tasks');
  const button = page.getByRole('button', { name: 'Complete library translations…', exact: true }); await button.click();
  const dialog = page.getByRole('dialog', { name: 'Complete library translations', exact: true });
  await expect.poll(() => typeof state.releaseOperations['library.begin']).toBe('function');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(button).toBeEnabled(); state.releaseOperations['library.begin']();
  await expect.poll(() => calls.some(call => call.operation === 'library.cancel')).toBe(true);
  await expect(dialog).toHaveCount(0); expect(calls.filter(call => call.operation === 'library.confirm')).toHaveLength(0);
});

test('queue recovery runs on entry and worker failure without creating translation scopes', async ({ page }) => {
  const { calls, state } = await translator(page, { config: { auto_translate: false } });
  await page.goto('/settings?tab=plugins');
  await expect.poll(() => calls.filter(call => call.operation === 'resume').length).toBeGreaterThan(0);
  const before = calls.filter(call => call.operation === 'resume').length;
  state.emitTask('FAILED');
  await expect.poll(() => calls.filter(call => call.operation === 'resume').length).toBeGreaterThan(before);
  expect(calls.some(call => ['jobs.submit','library.begin','translations.retranslate'].includes(call.operation))).toBe(false);
});

test('whole-library dialog fits a narrow viewport and reports preparation in task history', async ({ page }) => {
  const { calls } = await translator(page, { config: { auto_translate: false }, jobs: [{ id: 'library-task', state: 'preparing', target_locale: 'en', created: Date.now(), total: 0, done: 0, failed: 0, pending: 0, library: { enqueued_scenes: 200, total_scenes: 10000, error: '' } }] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings?tab=plugins#metadata-translator');
  const manager = page.locator('.mt-page'), row = manager.locator('.mt-job');
  await expect(row).toContainText('Preparing'); await expect(row).toContainText('200/10000');
  await expect(row.getByRole('button', { name: 'Cancel task', exact: true })).toBeEnabled();
  await manager.getByRole('button', { name: 'Complete library translations…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Complete library translations', exact: true });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.some(call => call.operation === 'library.confirm')).toBe(false);
});

test('queue recovery pause stays visible in task history without automatic resubmission', async ({ page }) => {
 const {calls}=await translator(page,{config:{auto_translate:false},recoveryPaused:true});
 await page.goto('/settings?tab=plugins#metadata-translator');
 const alert=page.locator('.mt-page').getByRole('alert');
 await expect(alert).toContainText('Automatic recovery paused');
 await expect(alert).toContainText('Settings → Tasks');
 expect(calls.some(call=>call.operation==='jobs.submit')).toBe(false);
});

test('whole-library action shares the task pagination footer without the queue hint', async ({ page }) => {
 await translator(page,{config:{auto_translate:false}});
 await page.setViewportSize({width:390,height:844});await page.goto('/settings?tab=plugins#metadata-translator');
 const manager=page.locator('.mt-page'), footer=manager.locator('.mt-pagination');
 await expect(footer.getByRole('button',{name:'Complete library translations…',exact:true})).toBeVisible();
 await expect(manager.getByText(/Translation uses the Stash task queue/)).toHaveCount(0);
 expect(await manager.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
});

test('native recovery setting follows Chinese interface language and retains task identity', async ({ page }) => {
 await translator(page,{config:{auto_translate:false},interfaceLanguage:'zh-CN'});
 let submitted;
 await page.route('**/graphql',async route=>{
  const body=route.request().postDataJSON();
  if(!body.query.includes('runPluginTask'))return route.fallback();
  submitted=body.variables;await route.fulfill({json:{data:{runPluginTask:'synthetic-recovery'}}});
 });
 await page.goto('/settings?tab=tasks');
 const button=page.getByRole('button',{name:'恢复翻译队列',exact:true});
 await expect(button).toBeVisible();await expect(page.getByText(/已提交的翻译通常会自动继续/)).toBeVisible();
 await expect(page.getByRole('button',{name:'补全媒体库译文…',exact:true})).toBeVisible();
 await button.click();await expect.poll(()=>JSON.stringify(submitted)).toContain('Resume translation queue');
});

for (const variant of [{name:'normal order',options:{}},{name:'reversed order',options:{reverse:true}},{name:'Translator alone',options:{withoutJAV:true}},{name:'JAV tab codes disabled',options:{javConfig:{show_code_in_tab:false}}}]) test(`native tab titles compose independently in ${variant.name}`, async ({page})=>{
 const {calls}=await translator(page,{...variant.options,siteTitle:'Test library',config:{auto_translate:false}});
 const prefix=variant.options.withoutJAV||variant.options.javConfig?.show_code_in_tab===false?'':'ABP-101 · ';
 await page.goto('/scenes/1');await expect(page).toHaveTitle(`${prefix}Example film 1 | Scenes | Test library`);
 const player=await page.locator('video').first().elementHandle();
 await toggle(page).click();await expect(page).toHaveTitle(`${prefix}Translated title 1 | Scenes | Test library`);
 await expect(page.locator('.scene-header')).toContainText('Translated title 1');
 await toggle(page).click();await expect(page).toHaveTitle(`${prefix}Example film 1 | Scenes | Test library`);
 await toggle(page).click();await expect(page).toHaveTitle(`${prefix}Translated title 1 | Scenes | Test library`);
 expect(await player.evaluate(node=>node.isConnected)).toBe(true);
 await page.getByRole('link',{name:'Scenes',exact:true}).first().click();
 await expect(page).toHaveTitle(/^(Scenes \| )?Test library$/);
 await page.goBack();await expect(page).toHaveTitle(`${prefix}Translated title 1 | Scenes | Test library`);
 expect(calls.some(call=>['jobs.submit','translations.retranslate'].includes(call.operation))).toBe(false);
});

test('native tab title keeps original until a translated cache result arrives', async ({page})=>{
 const {state,calls}=await translator(page,{missing:true,config:{auto_translate:false}});
 await page.goto('/scenes/1');await toggle(page).click();
 await expect(page).toHaveTitle('ABP-101 · Example film 1 | Scenes | Stash');
 state.ready=true;state.emitTask('FINISHED');
 await expect(page).toHaveTitle('ABP-101 · Translated title 1 | Scenes | Stash');
 expect(calls.some(call=>call.operation==='jobs.submit')).toBe(false);
});

test('native tab title avoids duplicate codes and restores them when displayed text changes', async ({ page }) => {
  await translator(page, { config: { auto_translate: false }, sceneOverrides: { '1': { title: 'ABP-101 · Original title' } } });
  await page.goto('/scenes/1');
  await expect(page).toHaveTitle('ABP-101 · Original title | Scenes | Stash');
  await toggle(page).click();
  await expect(page).toHaveTitle('ABP-101 · Translated title 1 | Scenes | Stash');
  await toggle(page).click();
  await expect(page).toHaveTitle('ABP-101 · Original title | Scenes | Stash');
});

test('native tab title follows localized scene suffixes without a translation for the title', async ({ page }) => {
  await translator(page, { missingTitle: true, interfaceLanguage: 'zh-CN', siteTitle: 'My library', config: { auto_translate: false, fields: ['details'] } });
  await page.goto('/scenes/1');
  await expect(page).toHaveTitle('ABP-101 · Example film 1 | 短片 | My library');
  await toggle(page).click();
  await expect(page).toHaveTitle('ABP-101 · Example film 1 | 短片 | My library');
});

for (const reverse of [false, true]) test('WhisperJAV native tab with all plugins, reversed=' + reverse, async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await translator(page, { reverse, companions: true });
  await page.route('**/graphql', async route => {
    const body = route.request().postDataJSON();
    if (!body.query.includes('whisperjav-headless-companion')) return route.fallback();
    const data = { Settings: { URL: '' }, Items: [], Active: 0 };
    await route.fulfill({ json: { data: { runPluginOperation: { ok: true, data } } } });
  });
  await page.goto('/scenes/1');
  await expect(page.locator('.jav-detail-code')).toHaveText('ABP-101');
  await expect(page.locator('.scene-toolbar .mt-scene-translate')).toBeVisible();
  await expect(page.locator('.wj-tab')).toBeVisible();
  await expect(page.locator('.scene-toolbar .wj-generate')).toBeVisible();
  expect(await page.locator('.mt-scene-translate').evaluate(el=>!!el.parentElement.previousElementSibling?.querySelector('.wj-generate'))).toBe(true);
  expect(errors).toEqual([]);
});

test('shared tag translations preserve links, detail actions and original edits', async ({ page }) => {
  const tag = { id: '1', __typename: 'Tag', name: 'Synthetic category', description: 'Synthetic description', aliases: [], parents: [], children: [], sort_name: null, favorite: false, image_path: '', stash_ids: [], custom_fields: {}, ignore_auto_tag: false };
  for (const type of ['scene', 'studio', 'performer', 'scene_marker', 'image', 'gallery', 'group', 'parent', 'child']) {
    tag[type + '_count'] = tag[type + '_count_all'] = 0;
  }
  const { calls } = await translator(page, { config: { tag_fields: ['name', 'description'] }, sceneOverrides: { 1: { tags: [tag] } } });
  await page.route('**/graphql', async route => {
    const { query } = route.request().postDataJSON();
    if (/\bfindTags\s*\(/.test(query)) return route.fulfill({ json: { data: { findTags: { __typename: 'FindTagsResultType', count: 1, tags: [tag] } } } });
    if (/\bfindTag\s*\(/.test(query)) return route.fulfill({ json: { data: { findTag: tag } } });
    return route.fallback();
  });
  for (const [path, selector] of [['/scenes/1', 'a'], ['/tags?disp=0', '.tag-card'], ['/tags?disp=1', '.tag-table'], ['/tags/1', '.tag-head']]) {
    await page.goto(path);
    const view = page.locator(selector).filter({ hasText: tag.name }).first();
    await expect(view).toBeVisible();
    await toggle(page).click();
    await expect(page.locator(selector).filter({ hasText: 'Translated tag' }).first()).toBeVisible();
    if (path === '/scenes/1') await expect(page.getByText('Translated tag', { exact: true }).first().locator('xpath=ancestor::a[1]')).toHaveAttribute('href', /scenes/);
  }
  await expect(page.locator('.tag-head')).toContainText('Translated description');
  await page.locator('.tag-head .mt-scene-translate').click();
  await expect.poll(() => calls.find(c => c.operation === 'translations.retranslate')?.payload.entity_type).toBe('tag');
  await page.locator('.tag-head [aria-label="Delete tag translations"]').click();
  await page.getByRole('dialog').getByText('Cancel').click();
  await page.locator('.tag-head').getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('input[value="Synthetic category"]')).toBeVisible();
});

test('native tag filters translate presentation without changing selections', async ({ page }) => {
  const tag = { __typename: 'Tag', id: '87', name: 'Original tag', sort_name: null, aliases: [], image_path: '', stash_ids: [] };
  await translator(page, { config: { tag_fields: ['name'] } });
  await page.route('**/graphql', async route => {
    const { query } = route.request().postDataJSON();
    if (/\bfindTags\s*\(/.test(query)) return route.fulfill({ json: { data: { findTags: { __typename: 'FindTagsResultType', count: 1, tags: [tag] } } } });
    return route.fallback();
  });
  await page.goto('/scenes?disp=0');
  await expect(toggle(page)).toBeVisible();
  await toggle(page).click();
  const sidebar = page.locator('.sidebar-list-filter').filter({ has: page.getByRole('button', { name: 'Tags', exact: true }) });
  const section = sidebar.locator('.collapse-button');
  await expect(section).toBeAttached();
  if (await page.locator('.sidebar-pane.hide-sidebar').count()) await page.locator('.sidebar-toggle-button').click();
  await expect(section).toBeInViewport();
  await section.click();
  const candidate = sidebar.locator('.unselected-object:not(.modifier-object)').filter({ hasText: tag.name }).first();
  await expect(candidate).toBeVisible();
  await expect(candidate.locator('.mt-filter-name')).toContainText('Translated tag');
  await candidate.locator('a').click();
  await expect(sidebar.locator('.selected-object .mt-filter-name')).toHaveText('Translated tag');
  await expect(page.locator('.filter-tags')).toContainText('Translated tag');
  await toggle(page).click();
  await expect(page.locator('.filter-tags')).toContainText(tag.name);
  await toggle(page).click();
  const applied = page.locator('.filter-tags .tag-item').filter({ hasText: 'Translated tag' }).first();
  await applied.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-type="tags"] .selected-object .mt-filter-name')).toHaveAttribute('title', tag.name);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await applied.locator('button').click();
  await expect(applied).toHaveCount(0);
  await candidate.hover();
  await candidate.locator('.exclude-button').click();
  await expect(sidebar.locator('.excluded-list .mt-filter-name')).toHaveText('Translated tag');
  await expect(applied).toBeVisible();
  const url = decodeURIComponent(page.url()).replaceAll('+', ' ');
  expect(url).toContain(tag.id);
  expect(url).not.toContain('Translated tag');
  await applied.locator('button').click();
  await expect(applied).toHaveCount(0);
});
