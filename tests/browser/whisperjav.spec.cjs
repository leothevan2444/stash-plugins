const { test, expect } = require('@playwright/test');
const { mockLibrary } = require('./fixtures.cjs');

for (const zh of [false,true]) test('WhisperJAV native scene and task controls ' + (zh?'Chinese':'English'), async ({page})=>{
  const errors = [], calls = [];
  page.on('pageerror', e => errors.push(e.message));
  await mockLibrary(page, { withWhisper:true, reversePlugins:zh, interfaceLanguage:zh?'zh-CN':'en-GB' });
  let settings = { URL:'http://headless.test', Defaults:{Format:'srt'} };
  let configured = false, failTest = false;
  let sync = { Heartbeat: 0, Recent: false };
  const jobs = [];
  await page.route('**/graphql', async route=>{
    const body = route.request().postDataJSON();
    if (!body.query.includes('runPluginOperation') || !body.query.includes('whisperjav-headless-companion')) return route.fallback();
    const { operation, payload } = body.variables.args;
    calls.push(operation);
    if (operation === 'submit' && calls.filter(x => x === 'submit').length === 1) {
      return route.fulfill({json:{data:{runPluginOperation:{ok:false,error:'directory_check_failed'}}}});
    }
    if (operation === 'test' && failTest) {
      return route.fulfill({json:{data:{runPluginOperation:{ok:false,error:'http_401'}}}});
    }
    let data = true;
    switch (operation) {
      case 'sync.status': data=sync;break;
      case 'settings.get': data={Settings:settings,Configured:configured};break;
      case 'settings.save':
        settings=payload.Settings;
        if (payload.Key || payload.ClearKey) configured = !!payload.Key;
        break;
      case 'test': data={Languages:['japanese'],Translation_sources:['japanese'],Translation_targets:['chinese'],Pipelines:{balanced:{Available:true}},Providers:{demo:{Models:['test']}},Max_upload_mb:2048};break;
      case 'scene': data={Files:[{ID:'1',Path:'example.mp4'}],File:'1',Primary:true,Tracks:[{Index:1,Tags:{Language:'ja',Title:''}}],Subs:[{Name:'example.ja.srt',Language:'ja',Format:'srt',Hash:'abc',State:'indexed',Origin:'original'}]};break;
      case 'jobs': data={Items:jobs,Total:jobs.length,Active:jobs.length};break;
      case 'submit': jobs.push({...payload,ID:'abcdefgh1234',Code:zh?'':'ABP-101',Label:'ABP-101 Example',Created:1,Status:'running',Active:true,Percent:32,Artifacts:[{ID:'a',State:'synced',Language:'ja',Role:'original'}],Source:{}});break;
    }
    await route.fulfill({json:{data:{runPluginOperation:{ok:true,data}}}});
  });
  await page.goto('/scenes/1');
  await expect(page.locator('.jav-detail-code')).toHaveText('ABP-101');
  const player = await page.locator('video').first().elementHandle();
  const tab = page.locator('.wj-tab');
  await expect(tab).toHaveText(zh ? '字幕' : 'Subtitles');
  await expect(page.locator('a[href="http://headless.test"]')).toHaveCount(0);
  expect(calls).not.toContain('scene');
  if (zh) await page.setViewportSize({width:390,height:844});
  await tab.click();
  const panel = page.locator('.wj-panel');
  await expect(panel).toBeVisible();
  const modal = page.locator('.wj-modal').first();
  await expect(panel).toContainText(zh?'WhisperJAV · 转写':'WhisperJAV · Transcription');
  await expect(panel.getByRole('button',{name:zh?'生成并翻译':'Generate and translate',exact:true})).toHaveCount(0);
  const generate = panel.getByRole('button',{name:zh?'生成字幕':'Generate subtitles',exact:true});
  await generate.click();
  await expect(modal).toBeVisible();
  const translate = modal.getByRole('checkbox');
  await expect(translate).toBeChecked();
  await translate.uncheck();
  await expect(modal.getByLabel(zh?'目标语言':'Target language')).toHaveCount(0);
  await modal.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  await generate.click();
  await expect(translate).toBeChecked();
  await modal.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  await panel.getByRole('button',{name:zh?'翻译':'Translate',exact:true}).click();
  await expect(modal.locator('select').first()).toHaveValue('japanese');
  await modal.getByRole('button',{name:zh?'提交':'Submit'}).click();
  await expect(modal).toContainText(zh ? '视频目录写入权限检查未通过，任务未提交' : 'The video directory failed the write permission check. No task was submitted.');
  await modal.getByRole('button',{name:zh?'提交':'Submit'}).click();
  await expect(panel).toContainText('32%');
  await expect(modal).toHaveCount(0);
  await tab.locator('xpath=ancestor::*[@role="tablist"]').getByRole('tab').first().click();
  await expect(panel).not.toBeVisible();
  await tab.click();
  await expect(panel).toContainText('32%');
  expect(await player.evaluate(el=>el.isConnected)).toBe(true);
  await page.goto('/settings?tab=plugins');
  const manager = page.locator('.wj-manager');
  await expect(manager).toContainText('abcdefgh');
  const link = manager.locator('tbody a');
  await expect(link).toHaveText(zh?'1':'ABP-101');
  await expect(link).toHaveAttribute('title','1 · ABP-101 Example');
  await expect(manager).toContainText(zh?'就绪':'Ready');
  await manager.getByText(zh?'设置':'Settings',{exact:true}).click();
  await expect(manager.locator('#wj-setting-background')).toContainText(zh?'未检测到':'Not detected');
  await manager.getByRole('button',{name:zh?'测试连接':'Test connection',exact:true}).click();
  const toast = page.locator('.toast-container:not(.hidden)');
  await expect(toast).toContainText('2048 MiB');
  await expect(manager).not.toContainText('2048 MiB');
  failTest = true;
  await manager.getByRole('button',{name:zh?'测试连接':'Test connection',exact:true}).click();
  await expect(toast).toContainText(zh?'请检查 Headless API Key':'Check the Headless API key');
  failTest = false;
  await manager.locator('#wj-setting-Format select').selectOption('vtt');
  await expect.poll(() => settings.Defaults.Format).toBe('vtt');
  await expect(manager.locator('input[type=checkbox]')).toHaveCount(0);
  if (!zh) {
    for (const [id,value] of [['url','http://other.test'],['key','synthetic-key']]) {
      await manager.locator('#wj-setting-' + id).getByRole('button',{name:'Edit',exact:true}).click();
      const editor = page.getByRole('dialog');
      await editor.locator('input').fill(value);
      await editor.getByRole('button',{name:'Confirm',exact:true}).click();
      await expect(manager.locator('#wj-setting-' + id)).toContainText(id === 'url' ? value : 'Configured');
    }
    await expect(manager).not.toContainText('synthetic-key');
    for (const recent of [true,false]) {
      sync = { Heartbeat: 123456, Recent: recent };
      await manager.getByText('Tasks',{exact:true}).click();
      await manager.getByText('Settings',{exact:true}).click();
      await expect(manager.locator('#wj-setting-background')).toContainText(recent ? 'Active' : 'Check overdue');
    }
  }
  expect(calls.filter(x=>x==='submit')).toHaveLength(2);
  expect(errors).toEqual([]);
});
