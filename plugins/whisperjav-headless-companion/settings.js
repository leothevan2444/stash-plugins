(function (w) {
  'use strict';
  if (!w) return;
  const { React, api, h, useText, rpc, useAction, select, message } = w;
  const { Form, Nav, Button } = api.libraries.Bootstrap;
  const languageNames = { japanese: '日语', english: '英语', chinese: '中文', korean: '韩语', portuguese: '葡萄牙语', spanish: '西班牙语', french: '法语', italian: '意大利语', thai: '泰语', indonesian: '印尼语' };
  function Options({ value, change, caps, mode, disabled }) {
    const t = useText();
    const languages = list => (list || []).map(x => [x, t(x, languageNames[x] || x)]);
    const available = obj => Object.keys(obj || {}).filter(k => obj[k].Available);
    const pipelines = caps?.Pipelines, providers = caps?.Providers || {};
    function field(key, label, list, reset) {
      if (value[key] && !list.some(x => (Array.isArray(x) ? x[0] : x) === value[key])) list = [...list, value[key]];
      return select(label, value[key], list, v => change({ ...value, ...reset, [key]: v }), t('Headless default', '跟随 Headless'), mode ? null : key, disabled);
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
  function SyncStatus() {
    const t = useText(), [status, setStatus] = React.useState(null);
    React.useEffect(() => {
      let ticket = 0, timer;
      async function refresh() {
        const current = ++ticket;
        if (document.hidden) return;
        const next = await rpc('sync.status').catch(() => ({ failed: true }));
        if (current !== ticket) return;
        setStatus(next);
        timer = setTimeout(refresh, 30000);
      }
      function visibility() {
        clearTimeout(timer);
        void refresh();
      }
      document.addEventListener('visibilitychange', visibility);
      void refresh();
      return () => {
        ticket++;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', visibility);
      };
    }, []);
    const last = status?.Heartbeat;
    const text = !status ? '…' : status.failed ? t('Unavailable', '无法获取状态') :
      status.Recent ? t('Active', '正常运行') : last ? t('Check overdue', '检查超时') : t('Not detected','未检测到');
    const hint = last ? t('Last scheduled check', '最近一次定时检查') + ' · ' + new Date(last * 1000).toLocaleString() : '';
    return h(api.components.Setting, {
      id: 'wj-setting-background', heading: t('Background sync', '后台同步状态'),
      subHeading: h(React.Fragment, null,
        status?.failed ? t('Could not read the timer status from Stash.', '无法从 Stash 获取定时器状态。') :
        status?.Recent ? t('The timer can check subtitle tasks after you close the browser.', '关闭浏览器后，定时器仍可检查字幕任务。') :
          last ? t('No scheduled check for over 90 seconds. Check the timer and its connection to Stash.', '超过 90 秒未收到定时请求，请检查定时器及其与 Stash 的连接。') :
          t('Set up the timer to keep saving subtitles after you close the browser.', '如需关闭浏览器后继续自动保存字幕，请配置定时唤醒器。'),
        hint && h('div', null, hint)),
    }, h('span', { role: 'status', className: status?.Recent ? 'text-success' : last || status?.failed ? 'text-warning' : 'text-muted' }, text));
  }

  function Settings() {
    const t = useText(), action = useAction();
    const [cfg, set] = React.useState(null), [caps, setCaps] = React.useState(null);
    const toast = api.hooks.useToast();
    const generation = React.useRef(0);
    async function checkConnection(announce) {
      const ticket = ++generation.current;
      try {
        const result = await rpc('test');
        if (ticket !== generation.current) return;
        setCaps(result);
        if (announce) toast.success(t('Connected to Headless. Upload limit per file: ', 'Headless 连接成功。单文件上传上限为 ') +
          result.Max_upload_mb + ' MiB' + t('. Translation providers: ', '，已配置的翻译服务数为 ') + Object.keys(result.Providers || {}).length);
      } catch (e) {
        if (ticket === generation.current) {
          setCaps(null);
          if (announce) toast.error(new Error(message(e.message, t)));
        }
      }
    }
    React.useEffect(() => {
      let live = true;
      void action.run(async () => {
        const value = await rpc('settings.get');
        if (!live) return;
        set(value);
        if (value.Settings.URL) void checkConnection(false);
      });
      return () => { live = false; generation.current++; };
    }, []);
    if (!cfg) return action.alert;
    const s = cfg.Settings;
    function save(patch, secret) {
      return action.run(async () => {
        const changed = 'URL' in patch || secret !== undefined;
        if (changed) { generation.current++; }
        await rpc('settings.save', { Settings: { ...s, ...patch }, Key: secret, ClearKey: secret === '' });
        const value = await rpc('settings.get');
        set(value);
        if (changed) {
          setCaps(null);
          if (value.Settings.URL) void checkConnection(false);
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
      h(SyncStatus),
      h('fieldset', null, h('legend', { className: 'content h5 mb-0' }, t('Subtitle defaults', '字幕默认设置')),
        h(Options, { caps, value: s.Defaults, change: Defaults => save({ Defaults }), disabled: action.busy || !s.URL })));
  }

  function Manager() {
    const t = useText(), [tab, set] = React.useState('jobs');
    return h('div', { className: 'wj-manager' },
      h(Nav, { variant: 'tabs', className: 'justify-content-center', activeKey: tab, onSelect: set },
        h(Nav.Link, { eventKey: 'jobs' }, t('Tasks','任务')), h(Nav.Link, { eventKey: 'settings' }, t('Settings','设置'))),
      tab === 'jobs' ? h(w.ManagerTasks) : h(Settings));
  }
  Object.assign(w, { Options, Manager });
})(globalThis.WhisperJAVCompanion);
