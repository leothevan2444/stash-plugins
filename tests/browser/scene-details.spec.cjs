const { test, expect } = require('@playwright/test');
const { mockLibrary } = require('./fixtures.cjs');

test.beforeEach(async ({ page }) => { await mockLibrary(page); });
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'wait' }); });

test('detail identity preserves native controls without adding copy or navigation UI', { tag: '@smoke' }, async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/scenes/1');
  await expect(page.locator('.jav-detail-code')).toHaveText('ABP-101');
  await expect(page.locator('.jav-detail-title')).toHaveText('Example film 1');
  await expect(page.locator('.scene-header-container .studio-logo a')).toHaveAttribute('href', '/studios/studio');
  await expect(page.locator('.scene-subheader .date')).toHaveAttribute('data-value', '2026-01-20');
  await expect(page.locator('.scene-toolbar')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Edit', exact: true })).toBeVisible();
  await expect(page.locator('.jav-detail-header button')).toHaveCount(0);
  await expect(page.locator('.jav-detail-relations, .jav-detail-aliases')).toHaveCount(0);
  const video = page.locator('video').first();
  await expect(video).toBeAttached();
  const player = await video.elementHandle();
  await page.getByRole('tab', { name: 'Edit', exact: true }).click();
  await expect(page.locator('.jav-detail-code')).toHaveText('ABP-101');
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  expect(await player.evaluate(el => el.isConnected)).toBe(true);
  await expect(page.locator('.scene-details')).toContainText('ABP-101');
  await expect(page.locator('.scene-performers')).toBeVisible();
  await page.screenshot({ path: '.local/screenshots/scene-details-desktop.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('uncoded details remain native and missing metadata adds no empty sections', async ({ page }) => {
  await page.goto('/scenes/3');
  await expect(page.locator('.scene-header')).toHaveText('Uncoded scene');
  await expect(page.locator('.jav-detail-identity, .jav-detail-relations')).toHaveCount(0);
  await page.goto('/scenes/2');
  await expect(page.locator('.jav-detail-code')).toHaveText('MIDV-577');
  await expect(page.locator('.jav-detail-title, .jav-detail-cast, .jav-detail-groups')).toHaveCount(0);
  await expect(page.locator('.jav-detail-header')).not.toContainText('example-2.mp4');
});

test('long detail metadata wraps on mobile and inherits theme text color', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/scenes/4');
  await expect(page.locator('.jav-detail-code')).toBeVisible();
  await page.addStyleTag({ content: '.scene-tabs { color: rgb(30, 40, 50); background: white; }' });
  await expect(page.locator('.jav-detail-code')).toHaveCSS('color', 'rgb(30, 40, 50)');
  for (const selector of ['.jav-detail-code', '.jav-detail-title']) {
    expect(await page.locator(selector).evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
    })).toBe(true);
  }
  await page.screenshot({ path: '.local/screenshots/scene-details-mobile.png', fullPage: true });
});
