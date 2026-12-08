const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { mockLibrary } = require('./fixtures.cjs');

test.beforeEach(async ({ page }) => { await mockLibrary(page); });
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'wait' }); });

async function openView(page, mode) {
  await page.goto(`/scenes?disp=${mode}`);
  await expect(page.locator(mode === 0 ? '.scene-card' : mode === 1 ? '.scene-table' : '.scene-wall').first()).toBeVisible();
}
async function screenshot(page, name) {
  fs.mkdirSync('.local/screenshots', { recursive: true });
  await page.screenshot({ path: path.join('.local/screenshots', `${name}.png`), fullPage: true });
}

function wallRowAligned(element) {
  const row = element.querySelector('.jav-wall-meta').getBoundingClientRect();
  const date = element.querySelector('.jav-wall-date').getBoundingClientRect();
  const names = element.querySelector('.jav-performers')?.getBoundingClientRect();
  const footer = element.querySelector('.wall-item-footer');
  const bottomInset = parseFloat(getComputedStyle(footer).paddingBottom);
  return Math.abs(date.right - row.right) < 1
    && Math.abs(element.getBoundingClientRect().bottom - date.bottom - bottomInset) < 1
    && (!names || (Math.abs(date.top - names.top) < 1 && names.right <= date.left));
}

test('grid shows overlays without changing uncoded scenes or native content', { tag: '@smoke' }, async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openView(page, 0);
  await expect(page.locator('.jav-grid-overlay')).toHaveCount(3);
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  await expect(card.locator('.jav-grid-code')).toHaveText('ABP-101');
  await expect(card.locator('.jav-grid-performers')).toHaveAttribute('title', 'Actor A, Actor B, Actor C');
  await expect(card.locator('.jav-grid-performers')).toHaveText('Actor A, Actor B, Actor C');
  await expect(card.locator('.jav-grid-performers a')).toHaveCount(3);
  await expect(card.locator('.jav-grid-performers a').last()).toHaveText('Actor C');
  await expect(card.locator('.jav-performer-more')).toHaveCount(0);
  await expect(card.locator('.jav-grid-date')).toHaveText('2026-01-20');
  await expect(card.locator('.scene-card__date')).toHaveCount(0);
  await expect(card.locator('.jav-grid-code')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(card.locator('.jav-grid-code')).toHaveCSS('border-radius', '0px');
  expect(await card.evaluate(el => {
    const date = el.querySelector('.jav-grid-date').getBoundingClientRect();
    const specs = el.querySelector('.scene-specs-overlay').getBoundingClientRect();
    const image = el.querySelector('.thumbnail-section').getBoundingClientRect();
    const code = el.querySelector('.jav-grid-code').getBoundingClientRect();
    const studio = el.querySelector('.studio-overlay').getBoundingClientRect();
    return Math.abs(date.top - specs.top) < 1
      && Math.abs((date.left - image.left) - (image.right - specs.right)) < 1
      && Math.abs(code.right - studio.right) < 1
      && code.bottom < studio.top;
  })).toBe(true);
  await expect(card.locator('.card-section-title')).toContainText('Example film 1');
  await expect(card.locator('.studio-overlay')).toContainText('Example Studio');
  await expect(card.locator('.rating-banner')).toBeVisible();
  await expect(page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="2"]') }).locator('.jav-grid-performers')).toHaveCount(0);
  await expect(page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="2"]') }).locator('.card-section-title')).toBeHidden();
  await expect(page.locator('.scene-card').filter({ hasText: 'Uncoded scene' }).locator('.jav-grid-overlay')).toHaveCount(0);
  await screenshot(page, 'grid-desktop');
  await card.locator('.scene-card-link').click();
  await expect(page).toHaveURL(/\/scenes\/1(?:\?|$)/);
  expect(errors).toEqual([]);
});

test('list makes the code primary and reuses performer links', async ({ page }) => {
  await openView(page, 1);
  await expect(page.locator('.jav-list-heading')).toHaveCount(3);
  const heading = page.locator('.jav-list-heading[data-jav-scene-id="1"]');
  await expect(heading.locator('.jav-code')).toHaveText('ABP-101');
  await expect(heading.locator('.jav-original-title')).toHaveText('Example film 1');
  const row = page.locator('tr').filter({ has: heading });
  await expect(row.locator('.performers-data a')).toHaveCount(2);
  await expect(row.locator('.jav-performer-more')).toHaveText('+1');
  await expect(row.locator('.jav-list-performers')).toHaveAttribute('title', 'Actor A · Actor B · Actor C');
  await screenshot(page, 'list-desktop');
  await heading.click();
  await expect(page).toHaveURL(/\/scenes\/1(?:\?|$)/);
});

test('wall metadata remains visible without hovering and retains selection', async ({ page }) => {
  await openView(page, 2);
  await expect(page.locator('.jav-wall-item')).toHaveCount(3);
  const item = page.locator('.jav-wall-item[data-jav-scene-id="1"]');
  await expect(item.locator('.jav-code')).toHaveText('ABP-101');
  await expect(item.locator('.jav-original-title')).toHaveText('Example film 1');
  await expect(item.locator('.wall-item-footer')).toHaveCSS('opacity', '1');
  await expect(item.locator('.jav-performer-more')).toHaveCount(0);
  await expect(item.locator('.jav-performer-names')).toHaveText('Actor A, Actor B, Actor C');
  await expect(item.locator('.jav-performers')).toHaveAttribute('title', 'Actor A, Actor B, Actor C');
  await expect(page.locator('.wall-item').filter({ hasText: 'Uncoded scene' }).locator('.jav-code')).toHaveCount(0);
  for (const wallItem of await page.locator('.jav-wall-item').all()) {
    expect(await wallItem.evaluate(wallRowAligned)).toBe(true);
  }
  await screenshot(page, 'wall-desktop');
  const checkbox = item.locator('input[type=checkbox]');
  await checkbox.check({ force: true });
  await expect(checkbox).toBeChecked();
  await item.locator('.jav-code').click();
  await expect(checkbox).not.toBeChecked();
  await expect(page).toHaveURL(/\/scenes\?/);
});

test('view switches and repeated script loads do not duplicate enhancement', async ({ page }) => {
  await openView(page, 0);
  await page.addScriptTag({ path: 'plugins/jav-enhancer/jav-enhancer.js' });
  await expect(page.locator('.jav-grid-overlay')).toHaveCount(3);
  // Client-side navigation exercises cached wrapper identities and React hooks.
  for (const mode of [1, 2, 0]) {
    await page.evaluate(mode => {
      const button = Array.from(document.querySelectorAll('.display-mode-select button, .display-mode-select a'))[mode];
      if (button) button.click();
      else { window.history.pushState({}, '', `/scenes?disp=${mode}`); window.dispatchEvent(new PopStateEvent('popstate')); }
    }, mode);
    await expect(page.locator(mode === 0 ? '.jav-grid-overlay' : mode === 1 ? '.jav-list-heading' : '.jav-wall-item')).toHaveCount(3);
  }
});

test('narrow layouts constrain long metadata to their card', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const mode of [0, 1, 2]) {
    await openView(page, mode);
    const metadata = page.locator(mode === 0 ? '.jav-grid-code' : mode === 1 ? '.jav-list-heading .jav-code' : '.jav-wall-item .jav-code');
    await expect(metadata).toHaveCount(3);
    for (const element of await metadata.all()) {
      const bounded = await element.evaluate(el => {
        const container = el.closest('.scene-card, td, .wall-item');
        const box = el.getBoundingClientRect();
        const parent = container.getBoundingClientRect();
        return box.left >= parent.left - 1 && box.right <= parent.right + 1;
      });
      expect(bounded).toBe(true);
    }
    if (mode === 0) {
      for (const card of await page.locator('.scene-card:has(.jav-grid-code)').all()) {
        expect(await card.evaluate(el => {
          const code = el.querySelector('.jav-grid-code').getBoundingClientRect();
          const studio = el.querySelector('.studio-overlay').getBoundingClientRect();
          return el.querySelector(".jav-grid-overlay-rated")
            ? Math.abs(code.right - studio.right) < 1 && code.bottom < studio.top
            : Math.abs((code.top + code.bottom) / 2 - (studio.top + studio.bottom) / 2) < 1
              && code.right <= studio.left;
        })).toBe(true);
      }
      for (const row of await page.locator('.jav-grid-performers').all()) {
        expect(await row.evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true);
      }
    }
    if (mode === 2) {
      for (const item of await page.locator('.jav-wall-item').all()) {
        expect(await item.evaluate(wallRowAligned)).toBe(true);
      }
    }
    await screenshot(page, ['grid-mobile', 'list-mobile', 'wall-mobile'][mode]);
  }
});

test('filtering and pagination keep codes associated with the current scenes', async ({ page }) => {
  await page.goto('/scenes?disp=1&perPage=1');
  await expect(page.locator('.jav-list-heading .jav-code')).toHaveText('ABP-101');
  await page.getByRole('button', { name: '>', exact: true }).first().click();
  await expect(page.locator('.jav-list-heading .jav-code')).toHaveText('MIDV-577');
  await expect(page.locator('.jav-original-title')).toHaveCount(0);
  const search = page.getByRole('toolbar').getByRole('textbox');
  await search.fill('LONG-');
  await search.press('Enter');
  await expect(page.locator('.jav-list-heading .jav-code')).toHaveText('LONG-1234567890-EXTRA-LONG-CODE');
});

test('grid selection retains the preview node and hover behavior', async ({ page }) => {
  await openView(page, 0);
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  await card.hover();
  const video = card.locator('.scene-card-preview-video');
  await expect(video).toHaveAttribute('src', '/fixture-preview.mp4');
  await expect(video).toHaveCSS('top', '0px');
  await video.evaluate(el => { window.__previewUnderTest = el; });
  const checkbox = card.locator('input[type=checkbox]').first();
  await checkbox.check({ force: true });
  await expect(checkbox).toBeChecked();
  expect(await video.evaluate(el => window.__previewUnderTest === el)).toBe(true);
  await card.locator('.scene-card-link').click();
  await expect(checkbox).not.toBeChecked();
  await expect(page).toHaveURL(/\/scenes\?/);
  await checkbox.check({ force: true });
  await card.locator('.jav-grid-performers a').first().click();
  await expect(checkbox).not.toBeChecked();
  await expect(page).toHaveURL(/\/scenes\?/);
});

test('grid performer names navigate to the performer without selecting the card', async ({ page }) => {
  await openView(page, 0);
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  await card.locator('.jav-grid-performers a').last().click();
  await expect(page).toHaveURL(/\/performers\/performer-2$/);
});

test('grid poster metadata fades with native overlays and leaves the first checkbox clickable', async ({ page }) => {
  await openView(page, 0);
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="2"]') });
  const overlay = card.locator('.jav-grid-overlay');
  await expect(overlay).toHaveCSS('opacity', '1');
  await card.hover();
  await expect(card.locator('.jav-grid-code')).toHaveCSS('opacity', '0');
  await expect(card.locator('.jav-grid-date')).toHaveCSS('opacity', '0');
  await expect(card.locator('.scene-specs-overlay')).toHaveCSS('opacity', '0');
  await expect(card.locator('.studio-overlay')).toHaveCSS('opacity', '0');
  await expect(card.locator('.jav-grid-code')).toHaveCSS('pointer-events', 'none');
  await expect(card.locator('.jav-grid-date')).toHaveCSS('pointer-events', 'none');
  // Do not force the click: this must work before any card is selected.
  await card.locator('input[type=checkbox]').first().check();
  await expect(card.locator('input[type=checkbox]').first()).toBeChecked();
  await page.mouse.move(1400, 900);
  await expect(overlay).toHaveCSS('opacity', '1');
  await expect(card.locator('.jav-grid-code')).toHaveCSS('color', 'rgb(102, 179, 255)');
  await expect(card.locator('.jav-grid-code')).toHaveCSS('opacity', '1');
  await expect(card.locator('input[type=checkbox]').first()).toHaveCSS('opacity', '0');
  await expect(card.locator('.jav-grid-date')).toBeVisible();
});

test('touch selection works without moving the code or requiring a hover', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await mockLibrary(page);
  try {
    await page.goto(`${process.env.STASH_TEST_URL || 'http://127.0.0.1:9998'}/scenes?disp=0`);
    const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="2"]') });
    await card.scrollIntoViewIfNeeded();
    const code = card.locator('.jav-grid-code');
    const originalTop = await code.evaluate(el => getComputedStyle(el).top);
    await card.locator('input[type=checkbox]').first().tap();
    await expect(card.locator('input[type=checkbox]').first()).toBeChecked();
    expect(await code.evaluate(el => getComputedStyle(el).top)).toBe(originalTop);
    await expect(code).toHaveCSS('color', 'rgb(102, 179, 255)');
    await expect(code).toHaveCSS('opacity', '1');
    await expect(card.locator('input[type=checkbox]').first()).toHaveCSS('opacity', '0');
    await card.locator('input[type=checkbox]').first().tap();
    await expect(card.locator('input[type=checkbox]').first()).not.toBeChecked();
    await expect(code).toHaveCSS('visibility', 'visible');
    await expect(code).not.toHaveCSS('color', 'rgb(102, 179, 255)');
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('grid codes and checkboxes follow all four selection and hover states', async ({ page }) => {
  await openView(page, 0);
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  const code = card.locator('.jav-grid-code');
  const originalColor = await code.evaluate(el => getComputedStyle(el).color);
  const originalShadow = await code.evaluate(el => getComputedStyle(el).textShadow);
  const originalPosition = await code.boundingBox();
  const checkbox = card.locator('input[type=checkbox]').first();
  await expect(code).toHaveCSS('color', 'rgb(245, 248, 250)');
  await expect(code).toHaveCSS('opacity', '1');
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toHaveCSS('opacity', '0');
  await card.hover();
  await expect(code).toHaveCSS('opacity', '0');
  await expect(checkbox).toHaveCSS('opacity', '0.75');
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await page.mouse.move(1400, 900);
  await expect(card.locator('.jav-grid-overlay')).toHaveCSS('opacity', '1');
  await expect(code).toBeVisible();
  await expect(code).toHaveCSS('opacity', '1');
  await expect(code).toHaveCSS('color', 'rgb(102, 179, 255)');
  await expect(code).toHaveCSS('text-shadow', 'rgba(0, 0, 0, 0.8) 0px 1px 2px');
  await expect(checkbox).toHaveCSS('opacity', '0');
  await expect(checkbox).toBeChecked();
  await expect(card.locator('.jav-grid-date')).toBeVisible();
  await expect(card.locator('.jav-grid-performers')).toBeVisible();
  await expect(card.locator('.jav-grid-performers a')).toHaveCount(3);
  const other = page.locator('.jav-grid-overlay[data-jav-scene-id="2"] .jav-grid-code');
  await expect(other).toBeVisible();
  await expect(other).not.toHaveCSS('color', 'rgb(102, 179, 255)');
  await screenshot(page, 'grid-selected');
  await card.hover();
  await expect(code).toHaveCSS('opacity', '0');
  await expect(code).toHaveCSS('text-shadow', 'rgba(0, 0, 0, 0.8) 0px 1px 2px');
  await expect(card.locator('.jav-grid-date')).toHaveCSS('opacity', '0');
  await expect(checkbox).toHaveCSS('opacity', '0.75');
  await expect(checkbox).toBeChecked();
  await screenshot(page, 'grid-selected-hover');
  await card.locator('.scene-card-link').click();
  await expect(checkbox).not.toBeChecked();
  await expect(code).toHaveCSS('opacity', '0');
  await expect(checkbox).toHaveCSS('opacity', '0.75');
  await page.mouse.move(1400, 900);
  await expect(code).toHaveCSS('visibility', 'visible');
  await expect(code).toHaveCSS('opacity', '1');
  await expect(code).toHaveCSS('color', originalColor);
  await expect(code).toHaveCSS('text-shadow', originalShadow);
  await expect(card.locator('.jav-grid-overlay')).toHaveCSS('opacity', '1');
  expect(await code.boundingBox()).toEqual(originalPosition);
});

test('hovering an upper-right code reveals only that code and preserves native clicks', async ({ page }) => {
  await openView(page, 0);
  const card = page.locator('.scene-card').filter({ has: page.locator('[data-jav-scene-id="1"]') });
  const code = card.locator('.jav-grid-code');
  const checkbox = card.locator('.card-check');
  await card.hover();
  await expect(code).toHaveCSS('opacity', '0');
  await code.hover();
  await expect(code).toHaveCSS('opacity', '1');
  await expect(code).toHaveCSS('color', 'rgb(245, 248, 250)');
  await expect(card.locator('.studio-overlay')).toHaveCSS('opacity', '0');
  await expect(card.locator('.jav-grid-date')).toHaveCSS('opacity', '0');
  await expect(card.locator('.scene-specs-overlay')).toHaveCSS('opacity', '0');
  await expect(card.locator('.scene-card-preview video')).toHaveCount(1);
  await card.hover();
  await expect(code).toHaveCSS('opacity', '0');
  await checkbox.check();
  await code.hover();
  await expect(code).toHaveCSS('opacity', '1');
  await expect(code).toHaveCSS('color', 'rgb(102, 179, 255)');
  await expect(checkbox).toBeChecked();
  await code.click();
  await expect(checkbox).not.toBeChecked();
  await expect(page).toHaveURL(/\/scenes\?/);
  await code.click();
  await expect(page).toHaveURL(/\/scenes\/1(?:\?|$)/);
});

test('hidden selected checkboxes retain keyboard and Shift selection while uncoded cards remain native', async ({ page }) => {
  await openView(page, 0);
  const cards = page.locator('.scene-card');
  const first = cards.filter({ has: page.locator('[data-jav-scene-id="1"]') });
  const last = cards.filter({ has: page.locator('[data-jav-scene-id="4"]') });
  const uncoded = cards.filter({ hasText: 'Uncoded scene' });
  const checkbox = first.locator('.card-check');
  const code = first.locator('.jav-grid-code');
  await checkbox.focus();
  await page.keyboard.press('Space');
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeFocused();
  await expect(checkbox).toHaveCSS('opacity', '0');
  await expect(code).toHaveCSS('color', 'rgb(102, 179, 255)');
  await expect(code).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Space');
  await expect(checkbox).not.toBeChecked();
  await expect(first).not.toHaveClass(/jav-grid-card-selected/);
  await checkbox.check();
  await last.hover();
  await last.locator('.card-check').click({ modifiers: ['Shift'] });
  await expect(cards.locator('.card-check:checked')).toHaveCount(4);
  await expect(cards.locator('.jav-grid-code-selected')).toHaveCount(3);
  const codedCheckboxes = page.locator('.scene-card.jav-grid-card-selected .card-check');
  await expect(codedCheckboxes).toHaveCount(3);
  await page.mouse.move(1400, 900);
  for (const input of await codedCheckboxes.all()) {
    await expect(input).toHaveCSS('opacity', '0');
  }
  await expect(uncoded).not.toHaveClass(/jav-grid-card-selected/);
  await uncoded.hover();
  await expect(uncoded.locator('.card-check')).toHaveCSS('opacity', '0.75');
  await expect(uncoded.locator('.card-check')).toBeChecked();
});

test('home cards retain the normal code and hover behavior without selection controls', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('.slick-slide.slick-active .scene-card').filter({ has: page.locator('.jav-grid-overlay') }).first();
  const code = card.locator('.jav-grid-code');
  await expect(code).toBeVisible();
  await expect(page.locator('.scene-card .card-check')).toHaveCount(0);
  await expect(page.locator('.jav-grid-card-selected, .jav-grid-code-selected')).toHaveCount(0);
  await expect(code).not.toHaveCSS('color', 'rgb(102, 179, 255)');
  await expect(code).toHaveCSS('opacity', '1');
  await card.hover();
  await expect(code).toHaveCSS('opacity', '0');
});
