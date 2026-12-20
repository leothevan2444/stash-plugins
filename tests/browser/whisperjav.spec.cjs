const { test, expect } = require('@playwright/test');
const { mockLibrary } = require('./fixtures.cjs');

async function openCompanionSettings(page) {
  await page.goto('/settings?tab=plugins');
  const group = page.locator('.setting-group').filter({ has: page.locator('#whisperjav-headless-companion') });
  const toggle = group.locator('.setting-group-collapse-button');
  await expect(toggle).toBeVisible();
  await expect(group.locator('.wj-manager')).toBeHidden();
  await toggle.click();
  await expect(group.locator('.wj-manager')).toBeVisible();
}

for (const zh of [false,true]) test('WhisperJAV native scene and task controls ' + (zh?'Chinese':'English'), async ({page})=>{
  const errors = [], calls = [];
  page.on('pageerror', e => errors.push(e.message));
  await mockLibrary(page, { withWhisper:true, reversePlugins:zh, interfaceLanguage:zh?'zh-CN':'en-GB' });
  let settings = { URL:'http://headless.test', Defaults:{Format:'srt'} };
  let configured = false, failTest = false;
  let sync = { Enabled:true, Running:true, Healthy:true, Mode:"live", Internal:123456 };
  const jobs = [];
  let releaseProbe, releaseTasks;
  const slowProbe = new Promise(resolve=>{releaseProbe=resolve;});
  const slowTasks = new Promise(resolve=>{releaseTasks=resolve;});
  async function centered(scope) {
    const spinner=scope.locator('.wj-loading .spinner-border').first();
    await expect(spinner).toBeVisible();
    expect(await spinner.evaluate(el=>{
      const box=el.closest('.wj-loading').getBoundingClientRect(), icon=el.getBoundingClientRect();
      return Math.abs(box.x+box.width/2-icon.x-icon.width/2);
    })).toBeLessThan(3);
  }
  let release;
  const slowScene = new Promise(resolve=>{ release=resolve; });
  await page.route('**/graphql', async route=>{
    const body = route.request().postDataJSON();
    if (!body.query.includes('runPluginOperation') || !body.query.includes('whisperjav-headless-companion')) return route.fallback();
    const { operation, payload } = body.variables.args;
    calls.push(operation);
    if (operation === 'scene.files') await slowScene;
    if (operation === 'scene') await slowProbe;
    if (operation === 'jobs' && !payload.Scene) await slowTasks;
    if (operation === 'submit' && calls.filter(x => x === 'submit').length === 1) {
      return route.fulfill({json:{data:{runPluginOperation:{ok:false,error:'directory_check_failed'}}}});
    }
    if (operation === 'test' && failTest) {
      return route.fulfill({json:{data:{runPluginOperation:{ok:false,error:'http_401'}}}});
    }
    let data = true;
    switch (operation) {
      case 'sync.status': data=sync;break;
      case 'settings.panel': data={Settings:settings,Configured:configured,Sync:sync};break;
      case 'subtitles.read': data={Stamp:'media',Lines:[{Start:0,End:1,Text:'Demo'}]};break;
      case 'settings.get': data={Settings:settings,Configured:configured};break;
      case 'settings.save':
        settings=payload.Settings;
        if (payload.Key || payload.ClearKey) configured = !!payload.Key;
        break;
      case 'test': data={Languages:['japanese'],Translation_sources:['japanese'],Translation_targets:['chinese'],Pipelines:{balanced:{Available:true}},Providers:{demo:{Models:['test']}},Max_upload_mb:2048};break;
      case 'scene.files':case 'scene': data={Files:[{ID:'1',Path:'example.mp4'}],File:'1',Primary:true,Tracks:[{Index:1,Tags:{Language:'ja',Title:''}}],Subs:[{Name:'example.ja.srt',Language:'ja',Format:'srt',Hash:'abc',State:'indexed',Origin:'original'}]};break;
      case 'jobs': data={Items:jobs.slice((payload.Page-1)*20,payload.Page*20),Total:jobs.length,Active:jobs.filter(j=>j.Active).length,Completed:jobs.some(j=>j.Status==="succeeded")};break;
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
  await page.evaluate(()=>{for (let i=0;i<10;i++) window.dispatchEvent(new Event('focus'));});
  if (zh) await page.setViewportSize({width:390,height:844});
  const shortcut = page.locator('.scene-toolbar .wj-generate');
  await shortcut.click();
  await centered(page.locator('.wj-modal'));
  releaseProbe();
  await expect(page.locator('.wj-modal input[type=checkbox]')).toBeChecked();
  await page.locator('.wj-modal').getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  await tab.click();
  const panel = page.locator('.wj-panel');
  await centered(panel);
  release();
  const modal = page.locator('.wj-modal').first();
  await expect(panel).toContainText(zh?'WhisperJAV · 转写':'WhisperJAV · Transcription');
  await expect(panel.getByRole('button',{name:zh?'生成并翻译':'Generate and translate',exact:true})).toHaveCount(0);
  const generate = panel.getByRole('button',{name:zh?'生成字幕':'Generate subtitles',exact:true});
  await generate.click();
  await expect(modal).toBeVisible();
  const translate = modal.getByRole('checkbox');
  const uploadNote = zh ? '上传文件以工作室代码或影片 ID 命名，任务附带 Stash 标签。' :
    'Headless receives the Stash tag and a filename based on the studio code or scene ID.';
  await expect(translate).toBeChecked();
  await expect(modal).toContainText(uploadNote);
  await translate.uncheck();
  await expect(modal.getByLabel(zh?'目标语言':'Target language')).toHaveCount(0);
  await modal.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  await generate.click();
  await expect(translate).toBeChecked();
  await modal.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  const actions=panel.locator('.wj-file-actions');
  await expect(actions.locator('button svg')).toHaveCount(3);
  await expect(actions).toHaveText('');
  await expect(actions.getByRole('button',{name:zh?'删除':'Delete'})).toHaveClass(/text-danger/);
  const layout = await panel.locator('.wj-file').evaluate(row=>{
    const rect = selector=>row.querySelector(selector).getBoundingClientRect();
    return { height:row.offsetHeight/parseFloat(getComputedStyle(document.documentElement).fontSize), inline:rect('small').left >= rect('strong').right,
      width:rect('.wj-file-actions button').width, source:rect('.wj-origin').width };
  });
  const colors=await panel.locator('.wj-files').evaluate(table=>{
    const read=()=>[...table.querySelectorAll('th, strong, small, .wj-origin')].map(el=>getComputedStyle(el).color);
    const normal=read();
    table.style.color='#202b33';
    table.style.backgroundColor='white';
    const light=read();
    table.style.removeProperty('color');
    table.style.removeProperty('background-color');
    return {normal,light};
  });
  expect(new Set(colors.normal)).toEqual(new Set(['rgb(245, 248, 250)']));
  expect(new Set(colors.light)).toEqual(new Set(['rgb(32, 43, 51)']));
  expect(layout.inline).toBe(true);
  expect(layout.height).toBeCloseTo(2.8,1);
  expect(await actions.locator('svg').first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize) /
    parseFloat(getComputedStyle(el.closest('button')).fontSize))).toBeCloseTo(1.25,1);
  expect(layout.width).toBeLessThan(32);
  expect(layout.source).toBeGreaterThan(40);
  for (const name of (zh?['翻译','下载','删除']:['Translate','Download','Delete'])) {
    await expect(actions.getByRole('button',{name,exact:true})).toHaveAttribute('title',name);
  }
  await panel.getByRole('button',{name:zh?'翻译':'Translate',exact:true}).click();
  await expect(modal.locator('select').first()).toHaveValue('japanese');
  await expect(modal).toContainText(uploadNote);
  await modal.getByRole('button',{name:zh?'提交':'Submit'}).click();
  await expect(modal).toContainText(zh ? '视频目录写入权限检查未通过，任务未提交' : 'The video directory failed the write permission check. No task was submitted.');
  await modal.getByRole('button',{name:zh?'提交':'Submit'}).click();
  await expect(panel.locator('.wj-tasks')).toHaveCount(0);
  await expect(modal).toHaveCount(0);
  await expect(shortcut).toBeDisabled();
  await expect(shortcut.locator('.wj-state.spinner-border')).toBeVisible();
  jobs[0].Status='queued';
  await page.evaluate(()=>globalThis.WhisperJAVCompanion.notify());
  await expect(shortcut.locator('.wj-state svg')).toBeVisible();
  Object.assign(jobs[0],{Status:'succeeded',Active:false,WaitSeconds:0,UploadSeconds:0.05,
    RemoteSeconds:{waiting_translation:3,translating:62},SyncSeconds:1.5});
  await page.evaluate(()=>globalThis.WhisperJAVCompanion.notify());
  await tab.locator('xpath=ancestor::*[@role="tablist"]').getByRole('tab').first().click();
  await expect(panel).not.toBeVisible();
  await tab.click();
  await expect(panel.locator('.wj-tasks')).toHaveCount(0);
  await expect(shortcut.locator('.wj-state .fa-check')).toBeVisible();
  await shortcut.click();
  await expect(modal).toContainText(zh?'字幕任务':'Subtitle tasks');
  await expect(modal.locator('.wj-job')).toContainText(zh?'就绪':'Ready');
  await modal.getByRole('button',{name:zh?'重新生成':'Regenerate'}).click();
  await expect(translate).toBeChecked();
  await modal.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  expect(await player.evaluate(el=>el.isConnected)).toBe(true);
  expect(calls.filter(x=>x==='resume')).toHaveLength(1);
  const longModel='large-v3-turbo-custom-model-with-a-long-name';
  Object.assign(settings.Defaults,{Model:longModel,TranslationModel:longModel,Provider:'custom-translation-provider-with-a-long-name',Pipeline:'custom-speech-pipeline-with-a-long-name'});
  await openCompanionSettings(page);
  const manager = page.locator('.wj-manager');
  await centered(manager);
  releaseTasks();
  await expect(manager).toContainText('abcdefgh');
  await manager.getByText('abcdefgh',{exact:true}).click();
  const timings=modal.getByRole('region',{name:zh?'分阶段耗时':'Stage timings'});
  await expect(timings).toContainText(zh?'1 分 2 秒':'1 min 2 s');
  await expect(timings).toContainText(zh?'不足 0.1 秒':'<0.1 s');
  await expect(timings).not.toContainText(zh?'提取音频':'Audio extraction');
  await modal.getByRole('button',{name:zh?'关闭':'Close',exact:true}).last().click();
  expect(await manager.locator('.wj-tasks').evaluate(el=>parseFloat(getComputedStyle(el).paddingLeft))).toBeGreaterThan(0);
  const hook=page.getByText('Resume background sync',{exact:true});
  await expect(hook).toHaveCount(0);
  const pager=manager.locator('.wj-tasks nav');
  await expect(pager).toContainText(zh?'第 1 页 · 共 1 项':'Page 1 · 1 entries');
  await expect(manager.getByRole('button',{name:zh?'清理已完成记录':'Clear completed history'})).toHaveCount(0);
  await expect(pager.locator('button:disabled')).toHaveCount(2);
  const link = manager.locator('tbody a');
  await expect(link).toHaveText(zh?'1':'ABP-101');
  await expect(link).toHaveAttribute('title','1 · ABP-101 Example');
  await expect(manager).toContainText(zh?'就绪':'Ready');
  if (!zh) {
    for (let i=1;i<=20;i++) jobs.push({...jobs[0],ID:'task-'+i});
    await page.evaluate(()=>globalThis.WhisperJAVCompanion.notify());
    await expect(pager).toContainText('Page 1 · 21 entries');
    await pager.getByRole('button',{name:'Next page'}).click();
    await expect(manager.locator('tbody')).toContainText('task-20');
    await expect(pager).toContainText('Page 2 · 21 entries');
    await expect(pager.getByRole('button',{name:'Next page'})).toBeDisabled();
  }
  await manager.getByText(zh?'设置':'Settings',{exact:true}).click();
  const background=manager.locator('#wj-setting-background');
  await expect(background).toContainText(zh?'正常运行 · 实时同步':'Running · Live sync');
  await expect(background.getByRole('status')).toHaveAttribute('title',/SSE/);
  const concurrency=manager.getByLabel(zh?'音频提取并发数':'Audio extraction concurrency',{exact:true});
  await expect(concurrency).toHaveValue('1');
  await expect(concurrency.locator('option')).toHaveText(['1','2','3','4','5']);
  await concurrency.selectOption('5');
  await expect.poll(()=>settings.ExtractionConcurrency).toBe(5);
  await expect(concurrency).toBeEnabled();
  const controls=manager.locator('.wj-settings select');
  await expect(controls).toHaveCount(8);
  await expect(manager.locator('#wj-setting-Model select')).toHaveAttribute('title',longModel);
  const viewport=page.viewportSize();
  for (const width of [390,1440]) {
    await page.setViewportSize({width,height:viewport.height});
    const layouts=await controls.evaluateAll(elements=>elements.map(el=>{
      const style=getComputedStyle(el), rect=el.getBoundingClientRect(), font=parseFloat(style.fontSize);
      const canvas=document.createElement('canvas').getContext('2d');
      canvas.font=style.font;
      const text=el.selectedOptions[0].text;
      const available=el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
      return {text, arrowSpace:parseFloat(style.paddingRight)/font,
        fits:rect.left>=0 && rect.right<=innerWidth,
        readable:available>=canvas.measureText(text).width ||
          (available>=6*font && style.textOverflow==='ellipsis' && el.title===text)};
    }));
    for (const field of layouts) {
      expect(field.arrowSpace,field.text).toBeGreaterThanOrEqual(1.5);
      expect(field.fits,field.text).toBe(true);
      expect(field.readable,field.text).toBe(true);
    }
  }
  await page.setViewportSize(viewport);
  const intake=manager.locator('#wj-ingest-toggle');
  await expect(intake).not.toBeChecked();
  if (zh) await intake.press('Space');
  else {
    // Bootstrap draws the clickable switch on the label's ::before element.
    const label = manager.locator('label[for="wj-ingest-toggle"]');
    await intake.scrollIntoViewIfNeeded();
    const point = await label.evaluate(node => {
      const box=node.getBoundingClientRect(), track=getComputedStyle(node,'::before');
      return [box.left+parseFloat(track.left)+parseFloat(track.width)/2,box.top+parseFloat(track.top)+parseFloat(track.height)/2];
    });
    await page.mouse.click(...point);
  }
  await expect.poll(()=>settings.GenerateOnCreate).toBe(true);
  await expect(intake).toBeChecked();
  const hooksRow=manager.locator('#wj-setting-ingest + .setting');
  await expect(hooksRow).toContainText('Resume background sync');
  await expect(hook).toHaveCount(1);
  await hooksRow.locator('.collapse-button').click();
  await expect(hooksRow.locator('code')).toHaveText('Scene.Create.Post');
  await expect(hooksRow.locator('code')).toBeVisible();
  await manager.getByRole('button',{name:zh?'测试连接':'Test connection',exact:true}).click();
  const toast = page.locator('.toast-container:not(.hidden)');
  await expect(toast).toContainText('2048 MiB');
  await expect(manager).not.toContainText('2048 MiB');
  const checks = calls.filter(op=>op==='test').length;
  sync.Mode='polling';
  await manager.getByText(zh?'任务':'Tasks',{exact:true}).click();
  await expect(hook).toHaveCount(0);
  await manager.getByText(zh?'设置':'Settings',{exact:true}).click();
  await expect(manager.locator('#wj-setting-Format select')).toBeEnabled();
  await expect(concurrency).toHaveValue('5');
  await expect(background).toContainText(zh?'定时同步':'Periodic sync');
  await expect(background.getByRole('status')).toHaveAttribute('title',/REST/);
  expect(calls).not.toContain('sync');
  expect(calls.filter(op=>op==='test')).toHaveLength(checks);
  failTest = true;
  await manager.getByRole('button',{name:zh?'测试连接':'Test connection',exact:true}).click();
  await expect(toast).toContainText(zh?'请检查 Headless API Key':'Check the Headless API key');
  failTest = false;
  await manager.locator('#wj-setting-Format select').selectOption('vtt');
  await expect.poll(() => settings.Defaults.Format).toBe('vtt');
  await expect(manager.locator('input[type=checkbox]')).toHaveCount(1);
  await expect(intake).toBeChecked();
  if (!zh) {
    for (const [id,value] of [['url','http://other.test'],['key','synthetic-key']]) {
      await manager.locator('#wj-setting-' + id).getByRole('button',{name:'Edit',exact:true}).click();
      const editor = page.getByRole('dialog');
      await editor.locator('input').fill(value);
      await editor.getByRole('button',{name:'Confirm',exact:true}).click();
      await expect(manager.locator('#wj-setting-' + id)).toContainText(id === 'url' ? value : 'Configured');
    }
    await expect(manager).not.toContainText('synthetic-key');
    for (const healthy of [true,false]) {
      sync = { ...sync, Mode:"idle", Healthy: healthy };
      await manager.getByText('Tasks',{exact:true}).click();
      await manager.getByText('Settings',{exact:true}).click();
      await expect(manager.locator('#wj-setting-background')).toContainText(healthy ? 'Running · Standby' : 'Check overdue');
    }
  }
  expect(calls.filter(x=>x==='scene')).toHaveLength(1);
  expect(calls.filter(x=>x==='submit')).toHaveLength(2);
  let submitted;
  await page.route('**/graphql',async route=>{
    const body=route.request().postDataJSON();
    if (!body.query.includes('runPluginTask')) return route.fallback();
    submitted=body.variables;
    return route.fulfill({json:{data:{runPluginTask:'mock-sync'}}});
  });
  await page.goto('/settings?tab=tasks');
  const synchronize=page.getByRole('button',{name:zh?'同步进度':'Sync progress',exact:true});
  await expect(synchronize).toBeVisible();
  await expect(page.getByText(zh?/字幕进度长时间未更新/:/If subtitle progress stops updating/)).toBeVisible();
  await synchronize.click();
  await expect.poll(()=>JSON.stringify(submitted)).toContain('Synchronize subtitles');
  expect(errors).toEqual([]);
});

test('WhisperJAV native reader follows a long track, aligns translations and preserves edits', async ({page}) => {
  await page.addInitScript(()=>Object.defineProperty(navigator,'language',{configurable:true,value:'ja-JP'}));
  await mockLibrary(page,{withWhisper:true,sceneOverrides:{'1':{captions:[{language_code:'ja',caption_type:'srt',__typename:'VideoCaption'}]}}});
  const saved = [], errors = [], batches = [];
  page.on('pageerror', e=>errors.push(e.message));
  const Subs = ['zh','ja'].map(Language => ({Language,Name:'sample.'+Language+'.srt',Format:'srt',Hash:Language,State:'indexed'}));
  let running = false;
  await page.route('**/graphql',async route=>{
    const body=route.request().postDataJSON();
    if (!body.query.includes('whisperjav-headless-companion')) return route.fallback();
    const {operation,payload}=body.variables.args;
    let data=true;
    switch(operation){
      case 'settings.panel':case 'settings.get':data={Settings:{URL:'',Defaults:{Format:'srt'}}};break;
      case 'sync.start':running=true;break;
      case 'sync.stop':running=false;break;
      case 'sync.status':data={Enabled:running,Running:running,Healthy:running};break;
      case 'jobs':data={Items:[],Total:0,Active:0};break;
      case 'scene.files':case 'scene':data={File:'1',Files:[{ID:'1',Path:'sample.mp4'}],Primary:true,Subs};break;
      case 'subtitles.read':data={Stamp:'media',Lines:Array.from({length:3000},(_,i)=>({
        Start:i*2+(payload.Hash==='zh'?.1:0),End:i*2+1.9,Text:payload.Hash+' line '+i,
      }))};break;
      case 'subtitles.save':
        saved.push(payload);
        if (saved.length===1) return route.fulfill({json:{data:{runPluginOperation:{ok:false,error:'changed'}}}});
        Subs[1].Hash='edited';
        data={Hash:'edited'};break;
      case 'cards':
        batches.push(payload.IDs);
        data={'1':{Tracks:[{Language:'ja',Format:'srt',Origin:'original'},{Language:'zh',Format:'srt',Origin:'translation'}]},
          '2':{Tracks:[],Active:true}};break;
    }
    await route.fulfill({json:{data:{runPluginOperation:{ok:true,data}}}});
  });
  await page.goto('/scenes/1');
  await page.locator('.wj-tab').click();
  const panel=page.locator('.wj-panel');
  const ja=panel.locator('.wj-select[title="sample.ja.srt"]');
  await expect(ja).toHaveAttribute('aria-pressed','true');
  await expect(panel.locator('select')).toHaveCount(0);
  const selectedRow=panel.locator('.table-list .table-striped tr[aria-selected=true]');
  await expect(selectedRow).toHaveCount(1);
  await expect(selectedRow.locator('td').first()).toHaveCSS('box-shadow',/inset/);
  await expect(selectedRow.locator('input,.wj-choice')).toHaveCount(0);
  await ja.click();
  await expect(ja).toHaveAttribute('aria-pressed','false');
  await expect(panel.locator('.wj-lines')).toHaveCount(0);
  await panel.locator('.wj-select[title="sample.zh.srt"]').click();
  await expect(panel.locator('.wj-line').first()).toContainText('zh line 0');
  await ja.click();
  await expect(ja).toHaveAttribute('aria-pressed','true');
  const compare=panel.getByRole('button',{name:'Compare',exact:true});
  await expect(compare.locator('svg')).toHaveCount(1);
  const actions=panel.locator('.wj-file[aria-selected=false] .wj-file-actions');
  const remove=actions.getByRole('button',{name:'Delete',exact:true});
  const deleteBox=await remove.boundingBox(), compareBox=await compare.boundingBox();
  expect(compareBox.x).toBeGreaterThanOrEqual(deleteBox.x+deleteBox.width);
  expect(compareBox.y).toBeCloseTo(deleteBox.y,0);
  await expect(selectedRow.locator('.wj-file-actions button')).toHaveCount(3);
  await compare.click();
  await expect(panel.getByRole('button',{name:'Stop comparing'})).toHaveAttribute('aria-pressed','true');
  await expect(panel.locator('.wj-line').first()).toContainText('zh line 0');
  await panel.locator('.wj-lines').evaluate(el=>{
    el.addEventListener('scroll',()=>el.dataset.steps=String(Number(el.dataset.steps||0)+1));
  });
  await page.locator('.scene-player-container video').first().evaluate(video=>{
    Object.defineProperty(video,'currentTime',{configurable:true,value:2400.2});
    video.dispatchEvent(new Event('timeupdate'));
  });
  const line=panel.locator('.wj-line[aria-current=true]');
  await expect(line).toContainText('zh line 1200');
  await expect(line).toBeInViewport();
  expect(Number(await panel.locator('.wj-lines').getAttribute('data-steps'))).toBeGreaterThan(1);
  await expect(line.getByRole('button')).toBeEnabled();
  await expect(line.getByRole('button')).toHaveText('00:40:00');
  expect(await panel.locator('.wj-line').count()).toBeLessThan(60);
  await panel.locator('.wj-lines').dispatchEvent('wheel');
  await panel.locator('.wj-lines').evaluate(el=>el.scrollTop=0);
  await expect(panel.locator('.wj-transcript > .wj-reader-toolbar').getByLabel('Follow playback')).toBeChecked();
  await expect(panel.locator('.wj-transcript > .wj-lines')).toBeVisible();
  await expect(line).toHaveCount(0);
  await expect(line).toBeInViewport({timeout:6000});
  await expect(panel.getByRole('button',{name:'Edit subtitles'})).toHaveCount(0);
  await line.locator('.wj-cue').dblclick();
  await expect(panel.locator('textarea')).toHaveCount(1);
  await line.locator('textarea').fill('Updated text');
  await panel.getByRole('button',{name:'Save changes'}).click();
  await expect(panel).toContainText('File changed');
  await expect(line.locator('textarea')).toHaveValue('Updated text');
  await panel.getByRole('button',{name:'Save changes'}).click();
  await expect(line).toContainText('Updated text');
  await expect(panel.getByText('Reload',{exact:true})).toHaveCount(0);
  expect(saved[1].Edits).toEqual([{Index:1200,Text:'Updated text'}]);
  await page.goto('/scenes?disp=0');
  const cc=page.locator('.scene-specs-overlay .wj-badge');
  await expect(cc).toHaveCount(2);
  await expect(cc.first()).toContainText('CC JA ZH');
  await expect(cc.first()).toHaveAttribute('title',/WhisperJAV/);
  expect(await cc.first().evaluate(el=>el.getBoundingClientRect().bottom < el.parentElement.getBoundingClientRect().top)).toBe(true);
  await expect(cc.last().locator('.spinner-border')).toHaveCount(1);
  expect(batches.some(ids=>ids.includes('1') && ids.includes('2'))).toBeTruthy();
  await openCompanionSettings(page);
  await expect(page.locator('.wj-manager .wj-tasks nav')).toContainText('Page 1 · 0 entries');
  await page.locator('.wj-manager').getByText('Settings',{exact:true}).click();
  const timer=page.locator('#wj-setting-background');
  await timer.getByRole('button',{name:'Start'}).click();
  await expect(timer).toContainText('Running');
  await timer.getByRole('button',{name:'Stop'}).click();
  await expect(timer).toContainText('Stopped');
  expect(errors).toEqual([]);
});

for (const zh of [false,true]) test('WhisperJAV batch selection, preview and control '+(zh?'Chinese':'English'),async({page})=>{
  const errors=[], scopes=[], starts=[];
  page.on('pageerror',e=>errors.push(e.message));
  await mockLibrary(page,{withWhisper:true,reversePlugins:zh,interfaceLanguage:zh?'zh-CN':'en-GB'});
  const summary={ID:'batch123456',Mode:'complete',Group:true,Active:true,Status:'running',Total:2,Done:1,Counts:{waiting:1,ready:1},Created:1};
  await page.route('**/graphql',async route=>{
    const body=route.request().postDataJSON();
    if (!body.query.includes('runPluginOperation') || !body.query.includes('whisperjav-headless-companion')) return route.fallback();
    const {operation,payload}=body.variables.args;
    let data=true;
    switch(operation){
      case 'settings.get':data={Settings:{Defaults:{Language:'japanese',Target:'chinese',Format:'srt'}}};break;
      case 'test':data={Languages:['japanese'],Translation_sources:['japanese'],Translation_targets:['chinese'],Providers:{demo:{Models:[]}}};break;
      case 'cards':data={};break;
      case 'batch.scope':scopes.push(payload.Scope);data={ID:'batch123456',Total:payload.Scope.Selected?1:2};break;
      case 'batch.preview':data={Count:1,Counts:{[payload.Mode==='complete'?'translate':payload.Mode]:1}};break;
      case 'batch.start':starts.push(payload);data={ID:summary.ID};break;
      case 'batch.details':data={Summary:summary,Items:[{ID:'j',Code:'DEMO-123',Scene:'1',Status:'preparing',Active:true,Mode:'both',ExtractPercent:63,ExtractSeconds:15,WaitSeconds:3}]};break;
      case 'batch.pause':summary.Status='paused';summary.Problem='manual';break;
      case 'batch.resume':summary.Status='running';break;
      case 'jobs':data={Total:1,Active:1,Items:[summary]};break;
    }
    await route.fulfill({json:{data:{runPluginOperation:{ok:true,data}}}});
  });
  await page.goto('/scenes?disp=0');
  const batch=page.locator('.wj-batch'), dialog=page.locator('.wj-modal');
  await batch.click();
  await expect(dialog).toContainText(zh?'预计处理影片':'Estimated scenes');
  expect(scopes[0].Filter).toBeDefined();
  await expect(dialog.locator('input[type=checkbox]')).toBeChecked();
  await dialog.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  await page.locator('.scene-card .card-check').first().check();
  await expect(batch).toContainText('(1)');
  await batch.click();
  const action=dialog.getByLabel(zh?'操作':'Action',{exact:true});
  await action.selectOption('translate');
  await expect(dialog.locator('input[type=checkbox]')).toHaveCount(0);
  await action.selectOption('complete');
  await dialog.getByRole('button',{name:zh?'开始处理':'Start processing'}).click();
  await expect(dialog).toContainText('DEMO-123');
  await expect(dialog).toContainText(zh?'正在提取音频 · 63% · 已用时 15 秒':'Extracting audio · 63% · Elapsed 15 s');
  await dialog.locator('summary').click();
  await expect(dialog).toContainText(zh?'本地等待':'Local wait');
  expect(scopes[1].IDs).toHaveLength(1);
  expect(starts).toHaveLength(1);
  expect(starts[0].Mode).toBe('complete');
  await dialog.getByRole('button',{name:zh?'暂停':'Pause'}).click();
  await dialog.getByRole('button',{name:zh?'继续':'Resume'}).click();
  await expect(dialog.getByRole('button',{name:zh?'暂停':'Pause'})).toBeVisible();
  await openCompanionSettings(page);
  const library=zh?'补全媒体库字幕…':'Complete library subtitles…';
  await page.locator('.wj-manager nav').getByRole('button',{name:library}).click();
  await expect(dialog).toContainText(zh?'整个媒体库':'Entire library');
  await expect(action).toHaveCount(0);
  await dialog.getByRole('button',{name:zh?'取消':'Cancel',exact:true}).click();
  expect(starts).toHaveLength(1);
  await page.locator('.wj-manager').getByText('batch123').click();
  await expect(dialog).toContainText('1 / 2');
  await page.goto('/settings?tab=tasks');
  await page.getByRole('button',{name:library}).click();
  await dialog.getByRole('button',{name:zh?'开始处理':'Start processing'}).click();
  await expect.poll(()=>starts.length).toBe(2);
  expect(starts[1].Mode).toBe('complete');
  expect(scopes.at(-1)).toEqual({Filter:{}});
  expect(errors).toEqual([]);
});
