const { test, expect } = require('@playwright/test');
const { mockLibrary, performer } = require('./fixtures.cjs');

const MOJI_URL = 'http://moji.test:8080';

async function setupMoji(page, options = {}) {
  const state = {
    pluginConfig: options.pluginConfig !== undefined
      ? { ...options.pluginConfig }
      : { moji_url: MOJI_URL, api_key: 'moji-secret' },
    performerStates: {
      '1': {
        performerId: '1',
        exists: true,
        subscribed: true,
        lastCheckedAt: '2026-12-10T10:00:00Z',
        nextCheckAt: '2026-12-11T10:00:00Z',
        pendingReviewCount: 2,
        activity: { evaluationStatus: 'READY', value: 1.75, rank: 3, lowerBound: false, observedAt: '2026-12-10T10:00:00Z', lastSuccessAt: '2026-12-10T10:00:00Z' },
      },
      '2': {
        performerId: '2',
        exists: true,
        subscribed: false,
        lastCheckedAt: null,
        nextCheckAt: null,
        pendingReviewCount: null,
        activity: { evaluationStatus: 'NOT_CHECKED', value: null, rank: null, lowerBound: false, observedAt: null, lastSuccessAt: null },
      },
      '3': {
        performerId: '3',
        exists: false,
        subscribed: false,
        lastCheckedAt: null,
        nextCheckAt: null,
        pendingReviewCount: null,
        activity: null,
      },
      ...(options.performerStates || {}),
    },
    checkPolls: 0,
    mojiRequests: [],
    configuredInputs: [],
  };

  await mockLibrary(page, {
    withMoji: true,
    withTranslator: options.withTranslator,
    reversePlugins: options.reverse,
    interfaceLanguage: options.interfaceLanguage,
    performers: options.performers,
    mojiConfig: state.pluginConfig,
  });

  // Intercept Stash plugin configuration saves cleanly without mutating real stash-dev DB.
  await page.route('**/graphql', async route => {
    const body = route.request().postDataJSON();
    const query = body?.query || '';
    if (query.includes('ConfigureMojiCompanion')) {
      state.pluginConfig = { ...body.variables?.input };
      state.configuredInputs.push(state.pluginConfig);
      await route.fulfill({ json: { data: { configurePlugin: state.pluginConfig } } });
      return;
    }
    if (query.includes('MojiCompanionConfig')) {
      await route.fulfill({
        json: { data: { configuration: { plugins: { 'moji-companion': state.pluginConfig } } } },
      });
      return;
    }
    await route.fallback();
  });

  await page.route(`${MOJI_URL}/graphql`, async route => {
    const req = route.request();
    const headers = req.headers();
    const corsHeaders = {
      'Access-Control-Allow-Origin': headers.origin || '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, ApiKey, Authorization',
    };

    if (options.mojiOffline) {
      await route.abort('connectionrefused');
      return;
    }
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders, body: '' });
      return;
    }

    const body = req.postDataJSON();
    state.mojiRequests.push({ headers, body });

    if (options.mojiStatus) {
      await route.fulfill({ status: options.mojiStatus, headers: corsHeaders, json: {} });
      return;
    }
    const query = body?.query || '';
    if (options.incompatibleVersion && query.includes('PerformerStates')) {
      await route.fulfill({
        headers: corsHeaders,
        json: { errors: [{ message: 'Cannot query field "performerSubscriptionStates" on type "Query".' }] },
      });
      return;
    }
    if (query.includes('CompanionNavSummary')) {
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            homeTaskSnapshot: { total: 8, attention: 2 },
            releaseWorkSummary: { pendingCount: 5, upcomingCount: 12 },
            performerWorkspace: { filterCounts: { subscribed: 36 } },
          },
        },
      });
      return;
    }
    if (query.includes('CompanionConnectionCheck')) {
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            health: { ok: true, message: 'ok' },
            version: 'v0.9.0',
          },
        },
      });
      return;
    }
    if (query.includes('PerformerStates')) {
      const ids = body.variables?.ids || [];
      const list = ids.map(id => state.performerStates[String(id)] || {
        performerId: String(id),
        exists: true,
        subscribed: false,
        lastCheckedAt: null,
        nextCheckAt: null,
        pendingReviewCount: null,
        activity: { evaluationStatus: 'NOT_CHECKED', value: null, rank: null, lowerBound: false },
      });
      await route.fulfill({ headers: corsHeaders, json: { data: { performerSubscriptionStates: list } } });
      return;
    }
    if (query.includes('SubscribePerformer')) {
      const id = String(body.variables?.id);
      if (state.performerStates[id]) state.performerStates[id].subscribed = true;
      if (options.timeoutSubscribeAfterServerUpdate) {
        await route.abort('timedout');
        return;
      }
      await route.fulfill({
        headers: corsHeaders,
        json: { data: { subscribePerformer: { performer: { id, name: `Performer ${id}`, subscribed: true } } } },
      });
      return;
    }
    if (query.includes('UnsubscribePerformer')) {
      const id = String(body.variables?.id);
      if (state.performerStates[id]) state.performerStates[id].subscribed = false;
      await route.fulfill({ headers: corsHeaders, json: { data: { unsubscribePerformer: true } } });
      return;
    }
    if (query.includes('PerformerProfileAndState')) {
      const id = String(body.variables?.id);
      const perf = state.performerStates[id];
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            stashPerformerProfile: {
              performer: { id, name: `Performer ${id}`, aliasList: [], favorite: false, imagePath: null, sceneCount: 3, subscribed: Boolean(perf?.subscribed) },
            },
            performerSubscriptionStates: perf ? [perf] : [],
            subscriptionCheckActivity: { activeCount: 0, allRunId: null, performers: [] },
          },
        },
      });
      return;
    }
    if (query.includes('PerformerDetailStats')) {
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            stashPerformerDetail: {
              latestRelease: { code: 'ABP-999', title: 'Latest Film', date: '2026-12-01' },
              matchedStashBox: { name: 'StashDB', endpoint: 'https://stashdb.org/graphql', performerId: 'sb-1', performerName: 'Actor A' },
              totalSceneCount: 20,
              stashSceneCount: 3,
              stashBoxSceneCount: 18,
              dedupedSceneCount: 19,
              activeTaskCount: 2,
              sceneStatsComplete: false,
              sceneStatsStale: true,
            },
          },
        },
      });
      return;
    }
    if (query.includes('StartSubscriptionCheck')) {
      const id = String((body.variables?.ids || ['1'])[0]);
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            startSubscriptionCheck: {
              id: 'run-42',
              trigger: 'MANUAL',
              scope: 'SINGLE',
              status: 'RUNNING',
              startedAt: '2026-12-11T09:00:00Z',
              finishedAt: null,
              error: null,
              totalCount: 1,
              completedCount: 0,
              succeededCount: 0,
              failedCount: 0,
              skippedCount: 0,
              items: [{ performerId: id, name: 'Actor A', status: 'RUNNING', error: null, details: null }],
            },
          },
        },
      });
      return;
    }
    if (query.includes('SubscriptionCheck')) {
      state.checkPolls += 1;
      const done = state.checkPolls >= 1;
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            subscriptionCheck: {
              id: 'run-42',
              trigger: 'MANUAL',
              scope: 'SINGLE',
              status: done ? 'SUCCEEDED' : 'RUNNING',
              startedAt: '2026-12-11T09:00:00Z',
              finishedAt: done ? '2026-12-11T09:00:05Z' : null,
              error: null,
              totalCount: 1,
              completedCount: done ? 1 : 0,
              succeededCount: done ? 1 : 0,
              failedCount: 0,
              skippedCount: 0,
              items: [{
                performerId: '1',
                name: 'Actor A',
                status: done ? 'SUCCEEDED' : 'RUNNING',
                error: null,
                details: done ? {
                  phase: 'FINISHED',
                  catalogStatus: 'OK',
                  catalogErrorCode: '',
                  newCount: 1,
                  knownCount: 2,
                  upcomingCount: 1,
                  inLibraryCount: 1,
                  queuedCount: 1,
                  reviewCount: 0,
                  skippedCount: 0,
                  creationFailedCount: 0,
                } : null,
              }],
            },
          },
        },
      });
      return;
    }
    await route.fulfill({ status: 400, headers: corsHeaders, json: { errors: [{ message: `Unhandled query: ${query}` }] } });
  });

  return state;
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'wait' });
});

test('settings configure Moji URL and API key, test connection, and expose origin hint', { tag: '@smoke' }, async ({ page }) => {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const state = await setupMoji(page, { pluginConfig: { moji_url: '', api_key: '' } });

  await page.goto('/settings?tab=plugins');
  const section = page.locator('.setting-group').filter({ has: page.locator('#moji-companion') });
  await expect(section).toBeVisible();
  await expect(section.locator('#mc-setting-moji-url')).toBeHidden();
  await section.locator('.setting-group-collapse-button').click();
  await expect(section.locator('#mc-setting-moji-url')).toBeVisible();
  await expect(section.locator('#mc-setting-moji-url')).toContainText('Not configured');
  await expect(section.locator('#mc-setting-api-key')).toContainText('Not configured');
  await expect(section.locator('.mc-origin-code')).toBeVisible();

  await section.locator('#mc-setting-moji-url').getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').fill(`${MOJI_URL}/`);
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(section.locator('#mc-setting-moji-url')).toContainText(MOJI_URL);

  await section.locator('#mc-setting-api-key').getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('dialog').locator('input').fill('secret-token');
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(section.locator('#mc-setting-api-key')).toContainText('Configured');
  await expect(section).not.toContainText('secret-token');
  expect(state.pluginConfig).toEqual({ moji_url: MOJI_URL, api_key: 'secret-token' });

  await section.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Connection test passed (v0.9.0).');
  expect(errors).toEqual([]);
});

test('settings connection test distinguishes 401, 403 origin, and incompatible Moji version', async ({ page }) => {
  await setupMoji(page, { mojiStatus: 401 });
  await page.goto('/settings?tab=plugins#moji-companion');
  const section = page.locator('.setting-group').filter({ has: page.locator('#moji-companion') });
  await section.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('HTTP 401');

  await page.unrouteAll({ behavior: 'wait' });
  await setupMoji(page, { mojiStatus: 403 });
  await page.goto('/settings?tab=plugins#moji-companion');
  await section.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('HTTP 403');
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('Access & Auth');

  await page.unrouteAll({ behavior: 'wait' });
  await setupMoji(page, { incompatibleVersion: true });
  await page.goto('/settings?tab=plugins#moji-companion');
  await section.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.locator('.toast-container:not(.hidden)')).toContainText('does not support');
});

test('navigation menu links to Moji pages and performer cards batch, toggle, and handle unmatched actors', { tag: '@smoke' }, async ({ page }) => {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const state = await setupMoji(page);

  await page.goto('/performers');
  await expect(page).toHaveURL(/\/performers\?/);
  const navToggle = page.locator('.mc-nav-toggle:visible').first();
  await expect(navToggle).toBeVisible();
  await expect(navToggle.locator('.mc-moji-icon')).toBeVisible();
  await navToggle.click();
  const popover = page.locator('#mc-nav-popover');
  await expect(popover).toBeVisible();
  await expect(popover.locator(`a[href="${MOJI_URL}/tasks"]`).first()).toContainText('8');
  await expect(popover.locator(`a[href="${MOJI_URL}/?review=1"]`)).toContainText('5');
  await expect(popover.locator(`a[href="${MOJI_URL}/?upcoming=1"]`)).toContainText('12');
  await expect(popover.locator(`a[href="${MOJI_URL}/performers"]`)).toContainText('36');
  await expect(popover.getByRole('link', { name: 'Open Moji' })).toBeVisible();
  await expect(popover.getByRole('link', { name: 'Plugin Settings' })).toBeVisible();
  await navToggle.click();

  const card1Wrap = page.locator('.mc-card-sub-wrap[data-mc-performer-id="1"]');
  const card2Wrap = page.locator('.mc-card-sub-wrap[data-mc-performer-id="2"]');
  await expect(card1Wrap.getByRole('button', { name: 'Subscribed' })).toBeVisible();
  await expect(card2Wrap.getByRole('button', { name: 'Subscribe' })).toBeVisible();

  const card1 = page.locator('.performer-card').filter({ has: card1Wrap });
  await expect(card1.locator('.mc-card-title-row .mc-card-moji-link')).toHaveAttribute('href', `${MOJI_URL}/performers/1`);
  await expect(card1.locator('.card-popovers .mc-card-review-btn')).toHaveText('2');
  expect(await card1.evaluate(el => {
    const review = el.querySelector('.mc-card-review-btn');
    const scene = el.querySelector('.scene-count button');
    if (!review || !scene) return false;
    return getComputedStyle(review).backgroundColor === getComputedStyle(scene).backgroundColor
      && Math.abs(review.getBoundingClientRect().height - scene.getBoundingClientRect().height) < 1;
  })).toBe(true);
  const card2 = page.locator('.performer-card').filter({ has: card2Wrap });
  await expect(card2.locator('.card-popovers .mc-card-review-btn')).toHaveCount(0);

  // Exists=false must never render an enabled subscribe button or Moji title link.
  const card3 = page.locator('.performer-card').filter({ hasText: 'Unmatched Actor' });
  await expect(card3.locator('.mc-card-sub-bar')).toHaveText('Not in Moji');
  await expect(card3.locator('.mc-card-sub-bar')).toBeDisabled();
  await expect(card3.locator('.mc-card-moji-link')).toHaveCount(0);

  // Only one batched PerformerStates call for all visible cards, with ApiKey header.
  const stateCalls = state.mojiRequests.filter(r => r.body.query.includes('PerformerStates'));
  expect(stateCalls.length).toBe(1);
  expect(stateCalls[0].headers.apikey).toBe('moji-secret');
  expect(stateCalls[0].body.variables.ids.slice().sort()).toEqual(['1', '2', '3']);

  // Subscribe actor 2 directly from card without navigating into performer detail.
  await card2Wrap.getByRole('button', { name: 'Subscribe' }).click();
  await expect(card2Wrap.getByRole('button', { name: 'Subscribed' })).toBeVisible();
  await expect(page).toHaveURL(/\/performers(?:\?|$)/);
  expect(errors).toEqual([]);
});

test('card subscribe timeout reconciles authoritative state and offline Moji keeps native UI intact', async ({ page }) => {
  await setupMoji(page, { timeoutSubscribeAfterServerUpdate: true });
  await page.goto('/performers');
  const card2 = page.locator('.mc-card-sub-wrap[data-mc-performer-id="2"]');
  await expect(card2.getByRole('button', { name: 'Subscribe' })).toBeVisible();
  await card2.getByRole('button', { name: 'Subscribe' }).click();
  await expect(card2.getByRole('button', { name: 'Subscribed' })).toBeVisible();

  // Offline Moji must show unavailable state rather than faking unsubscribed, and native links still work.
  await page.unrouteAll({ behavior: 'wait' });
  await setupMoji(page, { mojiOffline: true });
  await page.goto('/performers');
  await expect(page.locator('.mc-card-status-error').first()).toContainText('Moji unavailable');
  await page.locator('.performer-card').first().locator('.mc-card-title-row a').first().click();
  await expect(page).toHaveURL(/\/performers\/\d+/);
});

test('large performer pages split PerformerStates into batches of at most 100 IDs', async ({ page }) => {
  const manyPerformers = Array.from({ length: 120 }, (_, i) => performer(String(i + 1), { name: `Actor ${i + 1}` }));
  const state = await setupMoji(page, { performers: manyPerformers });
  await page.goto('/performers?perPage=120');
  await expect(page.locator('.mc-card-sub-wrap[data-mc-performer-id="120"] .mc-card-sub-bar')).toHaveText('Subscribe');
  const stateCalls = state.mojiRequests.filter(r => r.body.query.includes('PerformerStates'));
  const lengths = stateCalls.map(c => c.body.variables.ids.length);
  expect(lengths.every(len => len <= 100)).toBe(true);
  expect(lengths.reduce((a, b) => a + b, 0)).toBe(120);
});

test('performer detail loads two-stage stats, runs controlled check polling, and supports Chinese mobile layout', { tag: '@smoke' }, async ({ page }) => {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await setupMoji(page, { interfaceLanguage: 'zh-CN', withTranslator: true, reverse: true });

  await page.goto('/performers/1');
  const rows = page.locator('.mc-detail-rows[data-mc-performer-id="1"]');
  const actions = page.locator('.mc-detail-actions[data-mc-performer-id="1"]');
  const subIcon = page.locator('.name-icons .mc-detail-sub-icon');
  const mojiIconLink = page.locator('.name-icons .mc-detail-moji-link');
  await expect(subIcon).toBeVisible();
  await expect(subIcon).toHaveClass(/is-subscribed/);
  await expect(subIcon).toHaveCSS('color', 'rgb(180, 83, 9)');
  await expect(mojiIconLink).toHaveAttribute('href', `${MOJI_URL}/performers/1`);
  await expect(rows.locator('#mc-moji-status')).toHaveCount(0);
  await expect(rows.locator('.mc-activity-icons')).toBeVisible();
  await expect(rows.locator('.mc-activity-icons .is-active')).toHaveCount(3);
  await expect(rows.locator('.mc-activity-icons')).toHaveAttribute('title', /1\.75/);
  await expect(rows.locator(`a[href="${MOJI_URL}/?review=1&review.performer=1"]`)).toHaveText('2');

  // Active tasks auto-load in the background without a manual stats button.
  await expect(actions.getByRole('button', { name: '加载来源统计' })).toHaveCount(0);
  await expect(rows).toContainText('进行中任务');
  await expect(rows.locator('.detail-item-value.mc-active-tasks')).toContainText('≥ 2');
  await expect(rows.locator('.mc-source-scenes')).toHaveCount(0);
  await expect(rows.locator('.mc-latest-release')).toHaveCount(0);

  // Start check and verify no check-run row or job link is rendered.
  await actions.getByRole('button', { name: '通过 Moji 检查更新' }).click();
  await expect(rows.locator('#mc-check-run')).toHaveCount(0);
  await expect(actions.getByRole('link', { name: '查看检查任务' })).toHaveCount(0);
  expect(errors).toEqual([]);
});
