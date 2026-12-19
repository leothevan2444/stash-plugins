(function (w) {
  'use strict';
  if (!w) return;
  const { api, React, h, useText, useRead, useAction, rpc, message, button, select, dialog, notify, label } = w;
  const languages = { ja: 'japanese', en: 'english', ko: 'korean', zh: 'chinese' };

  function SceneContent({ scene }) {
    const jobs = w.useJobs(scene.id);
    return h(api.libraries.Bootstrap.Tab.Pane, { eventKey: w.id, mountOnEnter: true, unmountOnExit: true },
      h(Panel, { scene, jobs }));
  }

  function Panel({ scene, jobs }) {
    const t = useText(), action = useAction(), toast = api.hooks.useToast();
    const [file, setFile] = React.useState('');
    const [track, setTrack] = React.useState('-1');
    const [cfg, settingsError] = useRead('settings.get');
    const [form, setForm] = React.useState(null);
    const { mode, source, draft, caps } = form || {};
    const results = jobs.list?.Items.flatMap(j => j.Artifacts.map(x => x.ID + ':' + x.State)).join('|') || '';
    const [media, error] = useRead('scene', { Scene: scene.id, File: file }, false, results);
    const data = file && media?.File !== file ? null : media;
    const request = { Scene: scene.id, File: data?.File };
    const active = jobs.list?.Items.some(j => j.Active && j.File === data?.File);
    const blocked = action.busy || active || !cfg?.Settings.URL || data?.Ambiguous;
    function start(sub) {
      void action.run(async () => {
        const options = { ...cfg.Settings.Defaults };
        if (sub) options.Language = languages[sub.Language] || '';
        setTrack('-1');
        setForm({ mode: sub ? 'translate' : 'both', source: sub, draft: options, caps: await rpc('test') });
      });
    }
    function close() {
      if (action.busy) return;
      action.reset();
      setForm(null);
    }
    function submit() {
      void action.run(async () => {
        await rpc('submit', { ...request, Mode: mode, Options: draft, Track: Number(track), Source: source?.Name, Hash: source?.Hash });
        setForm(null);
        notify();
        toast.success(t('Subtitle task submitted', '字幕任务已提交'));
      });
    }
    function manage(sub, remove) {
      if (remove && !window.confirm(t('Back up and delete this subtitle?', '备份并删除此字幕？') + ' ' + sub.Name)) return;
      void action.run(async () => {
        const out = await rpc(remove ? 'delete' : 'download', { ...request, Source: sub.Name, Hash: sub.Hash, Confirm: remove });
        if (remove) { notify(); toast.success(t('Subtitle deleted', '字幕已删除')); return; }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(out.Data), c => c.charCodeAt(0))]));
        link.download = out.Name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      });
    }
    function parameters() {
      const missingProvider = mode !== 'generate' && !Object.keys(caps.Providers || {}).length;
      return dialog(label(source ? 'translate' : 'generate',t), h(React.Fragment, null,
        action.alert,
        h('p', null, source?.Name || data.Files.find(f => f.ID === data.File)?.Path),
        !source && select(t('Audio track','音轨'), track, [
          ['-1',t('Default audio track','默认音轨')],
          ...(data.Tracks || []).map(x => [x.Index, [x.Index,x.Tags.Language,x.Tags.Title].filter(v => v !== '').join(' · ')]),
        ], setTrack),
        !source && h(api.libraries.Bootstrap.Form.Check, {
          id: 'wj-translate', type: 'checkbox', className: 'mb-3', label: t('Translate subtitles', '翻译字幕'),
          checked: mode === 'both', disabled: action.busy,
          onChange: e => setForm({ ...form, mode: e.target.checked ? 'both' : 'generate' }),
        }),
        h(w.Options, { value: draft, change: value => setForm({ ...form, draft: value }), caps, mode }),
        h('p', { className: 'text-muted' }, source ? t('Only the selected subtitle is uploaded.', '仅上传选中的字幕。') :
          t('Only extracted audio is uploaded. Existing subtitles are kept until you confirm replacement.', '仅上传提取的音频。已有字幕将在确认替换前保留。')),
        mode !== 'generate' && h('p', null, t('Headless sends subtitle text to the selected translation service.', 'Headless 会将字幕文本发送给所选翻译服务。')),
        missingProvider && h('p', { className: 'text-warning' }, message('translation', t))),
      h(React.Fragment, null,
        button(t('Cancel','取消'), close, action.busy),
        button(t('Submit','提交'), submit, blocked || (!!source && !draft.Language) || missingProvider, 'primary')), close);
    }
    return h('section', { className: 'wj-panel' },
      (error || settingsError) && h('p', { className: 'text-danger' }, message(error || settingsError,t)),
      !form && action.alert,
      cfg && !cfg.Settings.URL && h('p', null, t('Set the Headless service address in Settings → Plugins.', '请在设置 → 插件中配置 Headless 服务地址。')),
      media && media.Files.length > 1 && select(t('Media file','媒体文件'), file || media.File,
        media.Files.map((f,i) => [f.ID, f.Path + (i ? '' : t(' (primary)','（主文件）'))]), setFile, null, null, action.busy),
      data && h(React.Fragment, null,
        !data.Primary && h('p', { className: 'text-warning' }, t('The native player uses subtitles from the primary file.', '原生播放器仅使用主文件的字幕。')),
        data.Ambiguous && h('p', { className: 'text-warning' }, message('ambiguous', t)),
        h('div', { className: 'wj-actions' },
          button(label('generate',t), () => start(), blocked || !data.Tracks?.length, 'primary')),
        h('h5', null, t('External subtitles','外置字幕')),
        !data.Subs.length && h('p', { className: 'text-muted' }, t('No external subtitles','暂无外置字幕')),
        data.Subs.map(s => h('div', { key: s.Name, className: 'wj-actions' },
          h('strong', { title: s.Name }, s.Language === '00' ? t('Unknown','未知') : s.Language, ' · ', s.Format.toUpperCase()),
          h('small', { className: 'text-muted' }, s.Origin === 'original' ? t('WhisperJAV · Transcription','WhisperJAV · 转写') :
            s.Origin === 'translation' ? t('WhisperJAV · Translation','WhisperJAV · 翻译') : t('External subtitle','外部字幕')),
          s.State === 'indexed' ? t('Ready','就绪') : s.State === 'invalid' ? t('Invalid','无效') : t('On disk','已在磁盘'),
          button(t('Translate','翻译'), () => start(s), blocked || s.State === 'invalid'),
          button(t('Download','下载'), () => manage(s,false), action.busy || !s.Hash),
          button(t('Delete','删除'), () => manage(s,true), action.busy || !s.Hash || data.Ambiguous))),
        h('small', { className: 'text-muted' }, t('Reopen the scene to refresh player tracks after saving.', '保存后可重新打开影片刷新播放器字幕。')),
        form && parameters()),
      h('h5', null, t('Subtitle tasks','字幕任务')), h(w.Tasks, jobs));
  }
  w.SceneContent = SceneContent;
})(globalThis.WhisperJAVCompanion);
