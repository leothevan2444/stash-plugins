(function (w) {
  'use strict';
  if (!w) return;
  const { React, api, h, useText, rpc, useAction, select, message } = w;
  const { Form, Nav, Button } = api.libraries.Bootstrap;
  const languageNames = { japanese: '日语', english: '英语', chinese: '中文', korean: '韩语', portuguese: '葡萄牙语', spanish: '西班牙语', french: '法语', italian: '意大利语', thai: '泰语', indonesian: '印尼语' };
  function Options({ value, change, caps, mode, disabled, batch }) {
    const t = useText();
    const languages = list => (list || []).map(x => [x, t(x, languageNames[x] || x)]);
    const available = obj => Object.keys(obj || {}).filter(k => obj[k].Available);
    const pipelines = caps?.Pipelines, providers = caps?.Providers || {};
    function field(key, label, list, reset) {
      if (value[key] && !list.some(x => (Array.isArray(x) ? x[0] : x) === value[key])) list = [...list, value[key]];
      const placeholder = batch && ['Language','Target'].includes(key) ? t('Choose language','选择语言') : t('Headless default', '跟随 Headless');
      return select(label, value[key], list, v => change({ ...value, ...reset, [key]: v }), placeholder, mode ? null : key, disabled);
    }
    const advanced = [
      mode !== 'translate' && field('Model', t('Speech model', '转写模型'), available(pipelines?.[value.Pipeline]?.Models)),
      mode !== 'generate' && field('Provider', t('Translation service', '翻译服务'), Object.keys(providers), { TranslationModel: '' }),
      mode !== 'generate' && field('TranslationModel', t('Translation model', '翻译模型'), providers[value.Provider || caps?.Translation_defaults?.Default_provider]?.Models || []),
    ];
    return h('div', { className: mode ? 'wj-fields' : undefined },
      field('Language', t('Source language', '源语言'), languages(mode === 'translate' ? caps?.Translation_sources : caps?.Languages)),
      select(t('Subtitle format', '字幕格式'), value.Format || 'srt', [['srt','SRT'],['vtt','VTT']], Format => change({ ...value, Format }), null, mode ? null : 'Format', disabled),
      mode !== 'translate' && field('Pipeline', t('Pipeline', '转写管线'), available(pipelines), { Model: '' }),
      mode !== 'generate' && field('Target', t('Target language', '目标语言'), languages(caps?.Translation_targets)),
      mode ? h('details', { className: 'wj-wide' }, h('summary', null, t('Advanced options', '高级选项')),
        h('div', { className: 'wj-fields' }, ...advanced)) : h(React.Fragment, null, ...advanced));
  }
  function SyncStatus({ initial }) {
    const t = useText(), action = useAction();
    const [status,setStatus] = React.useState(initial);
    const [revision,refresh] = React.useReducer(n => n+1,0);
    React.useEffect(() => {
      let live = true, timer;
      async function read() {
        if (!live || document.hidden) return;
        const next = await rpc('sync.status').catch(() => ({failed:true}));
        if (!live) return;
        setStatus(next);
        timer = setTimeout(read, (next.Running && (!next.Enabled || !next.Healthy)) ? 2500 : 30000);
      }
      if (!revision && initial) timer = setTimeout(read, initial.Running && !initial.Healthy ? 2500 : 30000);
      else void read();
      function visible() { if (!document.hidden) refresh(); }
      document.addEventListener('visibilitychange',visible);
      return () => {
        live = false;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange',visible);
      };
    },[revision]);
    const toggle = start => action.run(async () => {
      await rpc(start ? 'sync.start' : 'sync.stop');
      refresh();
    });
    const s = status || {};
    const state = !status ? '…' : s.failed ? t('Unavailable','无法获取状态') :
      !s.Enabled ? (s.Running ? t('Stopping','正在停止') : t('Stopped','已停止')) :
      s.Healthy ? t('Running','正常运行') : !s.Running ? t('Interrupted','已中断') :
      s.Internal ? t('Check overdue','检查超时') : t('Starting','正在启动');
    const modes = {
      live: [t('Live sync','实时同步'), t('Receiving task events from Headless via SSE.','正在通过 SSE 接收 Headless 任务事件。')],
      polling: [t('Periodic sync','定时同步'), t('Checking tasks via REST while live updates are unavailable.','实时更新暂不可用，正在通过 REST 定期检查任务。')],
      idle: [t('Standby','待命'), t('No remote tasks need updates.','当前没有需要同步的远端任务。')],
    };
    const mode = s.Enabled && s.Healthy && modes[s.Mode];
    const last = t('Last check','最近检查');
    return h(React.Fragment,null,
      h(api.components.Setting, {
        id: 'wj-setting-background', heading: t('Built-in background sync','内置后台同步服务'),
        subHeading: h(React.Fragment,null,
          h('span',{role:'status',title:mode ? mode[1] : undefined,className:s.Healthy?'text-success':s.Enabled?'text-warning':'text-muted'},
            state,mode && ' · '+mode[0]),
          s.ImportProblem && h('div',{className:'text-warning'},t('New scenes are waiting. ','新影片正在等待处理。'),message(s.ImportProblem,t)),
          s.Internal > 0 && ' · ' + last + ' ' + new Date(s.Internal*1000).toLocaleString(),
          h('div',null,t('Sync starts automatically and continues after the browser closes. After a restart, opening Stash or adding a scene can resume it. If you stop it here, it stays off until you start it again.',
            '默认自动启动，关闭浏览器后仍会同步。Stash 重启后，打开网页或新增影片可恢复服务。手动停止后，需在此重新启动。'))),
      }, h('div',{className:'wj-actions'},
        (!s.Enabled || !s.Running) && h(Button,{disabled:!status || s.failed || s.Running || action.busy,onClick:()=>toggle(true)},
          s.Enabled?t('Restart','重新启动'):t('Start','启动')),
        s.Enabled && h(Button,{variant:'secondary',disabled:action.busy,onClick:()=>toggle(false)},t('Stop','停止')))),
      action.alert);
  }

  // Retain only service capabilities across tab changes. Always read settings and live status.
  let cached;
  function Settings({hooksRow}) {
    const t = useText(), action = useAction();
    const [cfg, set] = React.useState(null), [caps, setCaps] = React.useState(null);
    const toast = api.hooks.useToast();
    const generation = React.useRef(0);
    async function checkConnection(announce, url = cfg.Settings.URL) {
      const ticket = ++generation.current;
      try {
        const result = await rpc('test');
        if (ticket !== generation.current) return;
        cached = {url, result, until: Date.now()+60000};
        setCaps(result);
        if (announce) toast.success(t('Connected to Headless. Upload limit per file: ', 'Headless 连接成功。单文件上传上限为 ') +
          result.Max_upload_mb + ' MiB' + t('. Translation providers: ', '，已配置的翻译服务数为 ') + Object.keys(result.Providers || {}).length);
      } catch (e) {
        if (ticket === generation.current) {
          cached = null;
          setCaps(null);
          if (announce) toast.error(new Error(message(e.message, t)));
        }
      }
    }
    React.useEffect(() => {
      let live = true;
      void action.run(async () => {
        const value = await rpc('settings.panel');
        if (!live) return;
        set(value);
        const url = value.Settings.URL;
        if (url && cached?.url === url && cached.until > Date.now()) setCaps(cached.result);
        else if (url) void checkConnection(false,url);
      });
      return () => { live = false; generation.current++; };
    }, []);
    if (!cfg) return action.alert || h(w.Loading);
    const s = cfg.Settings;
    function save(patch, secret) {
      return action.run(async () => {
        const changed = 'URL' in patch || secret !== undefined;
        if (changed) { generation.current++; cached = null; }
        await rpc('settings.save', { Settings: { ...s, ...patch }, Key: secret, ClearKey: secret === '' });
        const value = await rpc('settings.get');
        set(value);
        if (changed) {
          setCaps(null);
          if (value.Settings.URL) void checkConnection(false,value.Settings.URL);
        }
      });
    }
    function editor(key) {
      const heading = key ? 'API Key' : t('Service address','服务地址');
      return h(api.components.ModalSetting, {
        id: key ? 'wj-setting-key' : 'wj-setting-url', heading, disabled: action.busy,
        subHeading: key ? t('Only required for authenticated services. Confirm a blank value to remove it.', '仅在服务启用认证时填写。留空并确认可清除密钥。') :
          t('Headless address reachable from Stash. Changing it clears the saved key.', '填写 Stash 可访问的 Headless 地址。更改地址会清除已保存的密钥。'),
        value: key ? '' : s.URL,
        renderValue: value => h('span', null, key && cfg.Configured ? t('Configured','已配置') : value || t('Not configured','未配置')),
        onChange: next => key ? save({}, next.trim()) : save({ URL: next.trim() }),
        validateChange: key ? undefined : next => {
          let url;
          try { url = new URL(next.trim()); } catch { throw new Error(message('address',t)); }
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) throw new Error(message('address',t));
        },
        renderField: (value, change, error) => h(React.Fragment, null,
          h(Form.Control, { type: key ? 'password' : 'text', className: 'text-input', autoComplete: key ? 'new-password' : 'off',
            'aria-label': heading, value: value ?? '', isInvalid: !!error, onChange: e => change(e.target.value) }),
          error && h(Form.Control.Feedback, { type: 'invalid' }, error)),
      });
    }
    return h('section', { className: 'wj-settings' },
      action.alert, editor(false), editor(true),
      h(api.components.Setting, {
        id: 'wj-setting-connection', heading: t('Connection test','连接测试'),
      }, h(Button, { disabled: action.busy || !s.URL, onClick: () => action.run(() => checkConnection(true)) },
        t('Test connection','测试连接'))),
      h(SyncStatus,{initial:cfg.Sync}),
      h(api.components.Setting, {
        id:'wj-setting-extraction',heading:t('Audio extraction concurrency','音频提取并发数'),
        subHeading:t('Maximum videos to extract at once. Higher values increase disk load and temporary space usage. Use 1 for a single hard drive.',
          '同时提取音频的影片数上限。并发越高，磁盘负载和临时空间需求越大。单块机械硬盘建议选 1。'),
      }, h(Form.Control,{as:'select',className:'input-control','aria-label':t('Audio extraction concurrency','音频提取并发数'),
        value:s.ExtractionConcurrency || 1,disabled:action.busy || !s.URL,
        onChange:e=>save({ExtractionConcurrency:Number(e.target.value)})},
        [1,2,3,4,5].map(n=>h('option',{key:n,value:n},n)))),
      h(api.components.Setting, {
        id:'wj-setting-ingest',heading:t('Generate subtitles for newly added scenes','入库时自动生成字幕'),
        subHeading:t('Background sync uploads audio from the primary video to Headless for missing original subtitles. No translation.','后台同步服务会提取新影片主视频的音频并上传至 Headless，仅生成缺少的原文字幕，不自动翻译。'),
      }, h(Form.Switch,{id:'wj-ingest-toggle',role:'switch','aria-label':t('Generate subtitles for newly added scenes','入库时自动生成字幕'),
        checked:!!s.GenerateOnCreate,disabled:action.busy || !s.URL,
        onChange:e=>save({GenerateOnCreate:e.target.checked})})),
      hooksRow,
      h('fieldset', null, h('legend', { className: 'content h5 mb-0' }, t('Subtitle defaults', '字幕默认设置')),
        h(Options, { caps, value: s.Defaults, change: Defaults => save({ Defaults }), disabled: action.busy || !s.URL })));
  }

  function Manager({hooksRow}) {
    const t = useText(), [tab, set] = React.useState('jobs');
    return h('div', { className: 'wj-manager' },
      h(Nav, { variant: 'tabs', className: 'justify-content-center', activeKey: tab, onSelect: set },
        h(Nav.Link, { eventKey: 'jobs' }, t('Tasks','任务')), h(Nav.Link, { eventKey: 'settings' }, t('Settings','设置'))),
      tab === 'jobs' ? h(w.ManagerTasks) : h(Settings,{hooksRow}));
  }
  Object.assign(w, { Options, Manager });
})(globalThis.WhisperJAVCompanion);
