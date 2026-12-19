(function (w) {
  'use strict';
  if (!w) return;
  const { api, React, h, useText, useRead, useAction, rpc, message, button, select, dialog, notify, label } = w;
  const languages = { ja: 'japanese', en: 'english', ko: 'korean', zh: 'chinese' };

  const SceneContext = React.createContext(null);

  function SceneProvider({ scene, children }) {
    const t = useText(), jobs = w.useJobs(scene.id);
    const [form,setForm] = React.useState(null);
    const [file,setFile] = React.useState('');
    const [dirty,setDirty] = React.useState(false);
    // Scope probe reuse to this scene and the exact media selection.
    const probe = React.useRef(null);
    function inspect() {
      if (probe.current?.file === file && probe.current.until > Date.now()) return probe.current.result;
      const result = rpc('scene',{Scene:scene.id,File:file});
      probe.current = {file,result,until:Date.now()+60000};
      result.then(data=>{
        if (!data.Tracks?.length && probe.current?.result === result) probe.current = null;
      },()=>{ if (probe.current?.result === result) probe.current = null; });
      return result;
    }
    const state = { jobs, file, setFile, dirty, setDirty, open:setForm, opened:!!form };
    return h(SceneContext.Provider, { value:state }, children,
      form?.history ? dialog(t('Subtitle tasks','字幕任务'),h(w.Tasks,jobs),
        h(React.Fragment,null,
          button(t('Close','关闭'),()=>setForm(null)),
          button(t('Regenerate','重新生成'),()=>setForm({}),
            dirty || jobs.list.Configured === false || !!jobs.list.Active,'primary')),
        ()=>setForm(null)) :
      form && h(Submission,{scene, jobs, inspect, source:form.source, media:form.media, dismiss:()=>setForm(null)}));
  }

  function SubtitleAction() {
    const t = useText(), {jobs, open, opened, dirty} = React.useContext(SceneContext);
    const { Button } = api.libraries.Bootstrap, icons = api.libraries.FontAwesomeSolid;
    const { Icon } = api.components;
    const pending = !!jobs.list?.Active;
    const running = pending && (jobs.list.Running ?? jobs.list.Items.some(j=>j.Active && !['pending','queued'].includes(j.Status)));
    const history = !!jobs.list?.Total;
    const title = t('Subtitles','字幕');
    const hint = pending ? (running ? t('Subtitle task in progress','字幕任务正在执行') : t('Subtitle task queued','字幕任务正在排队')) :
      history ? t('View subtitle tasks','查看字幕任务') :
      dirty ? t('Finish editing subtitles first','请先完成字幕编辑') : jobs.list?.Configured === false ?
        t('Configure the Headless address first','请先配置 Headless 地址') : label('generate',t);
    return h(Button, { type:'button', variant:'secondary', className:'minimal wj-generate',
      title:title + ' · ' + hint, 'aria-label':title, 'aria-busy':pending,
      disabled:!jobs.list || pending || opened || (!history && (dirty || jobs.list.Configured === false)),
      onClick:()=>open({history}) },
      h('span',{className:'wj-icon','aria-hidden':true},
        h(Icon,{icon:icons.faClosedCaptioning || icons.faFileAlt}),
        running ? h('span',{className:'wj-state spinner-border',role:'status'}) :
          pending ? h('span',{className:'wj-state'},h(Icon,{icon:icons.faClock})) :
          jobs.list?.Completed && h('span',{className:'wj-state text-success'},h(Icon,{icon:icons.faCheck}))));
  }

  function Submission({ scene, jobs, inspect, source, media, dismiss }) {
    const t = useText(), action = useAction(), toast = api.hooks.useToast();
    const [form,setForm] = React.useState(null), [track,setTrack] = React.useState('-1');
    React.useEffect(()=>{
      let live = true;
      void action.run(async ()=>{
        const [cfg,data,caps] = await Promise.all([
          rpc('settings.get'), media || inspect(), rpc('test'),
        ]);
        if (!live) return;
        const draft = { ...cfg.Settings.Defaults };
        if (source) draft.Language = languages[source.Language] || '';
        setForm({ data, draft, caps, mode:source?'translate':'both' });
      });
      return ()=>{live=false;};
    },[]);
    function close() { if (!form || !action.busy) dismiss(); }
    function submit() {
      void action.run(async ()=>{
        await rpc('submit',{Scene:scene.id, File:data.File, Mode:mode, Options:draft, Track:Number(track),
          Source:source?.Name, Hash:source?.Hash});
        dismiss();
        notify();
        w.invalidateCards(scene.id);
        toast.success(t('Subtitle task submitted','字幕任务已提交'));
      });
    }
    if (!form) return dialog(label(source ? 'translate' : 'generate',t), action.alert || h(w.Loading), null, close);
    const { data, draft, mode, caps } = form;
    const blocked = action.busy || data.Ambiguous || (!source && !data.Tracks?.length) || !!jobs.list?.Items.some(j => j.File === data.File && j.Active);
    function parameters() {
      const missingProvider = mode !== 'generate' && !Object.keys(caps.Providers || {}).length;
      return dialog(label(source ? 'translate' : 'generate',t), h(React.Fragment, null,
        action.alert,
        data.Ambiguous && h('p',{className:'text-warning'},message('ambiguous',t)),
        !source && !data.Tracks?.length && h('p',{className:'text-warning'},message('audio',t)),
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
          t('Only extracted audio is uploaded. Existing subtitles are kept until you confirm replacement.', '仅上传提取的音频。已有字幕将在确认替换前保留。'),
          t(' Headless receives the Stash tag and a filename based on the studio code or scene ID.', '上传文件以工作室代码或影片 ID 命名，任务附带 Stash 标签。')),
        mode !== 'generate' && h('p', null, t('Headless sends subtitle text to the selected translation service.', 'Headless 会将字幕文本发送给所选翻译服务。')),
        missingProvider && h('p', { className: 'text-warning' }, message('translation', t))),
      h(React.Fragment, null,
        button(t('Cancel','取消'), close, action.busy),
        button(t('Submit','提交'), submit, blocked || (!!source && !draft.Language) || missingProvider, 'primary')), close);
    }
    return parameters();
  }

  function SceneContent({ scene, setTimestamp }) {
    return h(api.libraries.Bootstrap.Tab.Pane, { eventKey:w.id, mountOnEnter:true },
      h(Panel,{scene,setTimestamp}));
  }

  function Panel({ scene, setTimestamp }) {
    const t = useText(), action = useAction(), toast = api.hooks.useToast();
    const icons = api.libraries.FontAwesomeSolid;
    const {jobs, file, setFile, dirty, setDirty, open} = React.useContext(SceneContext);
    const results = jobs.list?.Items.flatMap(j => j.Artifacts.map(x => x.ID + ':' + x.State)).join('|') || '';
    React.useEffect(() => { w.invalidateCards(scene.id); }, [scene.id, results]);
    const [media,error] = useRead('scene.files',{Scene:scene.id,File:file},false,results);
    const data = file && media?.File !== file ? null : media;
    const request = { Scene:scene.id, File:data?.File };
    const active = jobs.list?.Items.some(j => j.Active && j.File === data?.File);
    const blocked = dirty || action.busy || active || !jobs.list || jobs.list.Configured === false || data?.Ambiguous;
    function manage(sub, remove) {
      if (remove && !window.confirm(t('Back up and delete this subtitle?', '备份并删除此字幕？') + ' ' + sub.Name)) return;
      void action.run(async () => {
        const out = await rpc(remove ? 'delete' : 'download', { ...request, Source: sub.Name, Hash: sub.Hash, Confirm: remove });
        if (remove) { notify(); w.invalidateCards(scene.id); toast.success(t('Subtitle deleted', '字幕已删除')); return; }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(out.Data), c => c.charCodeAt(0))]));
        link.download = out.Name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      });
    }
    return h('section', { className: 'wj-panel' },
      error && h('p', { className: 'text-danger' }, message(error,t)),
      action.alert,
      !data && !error && h(w.Loading),
      jobs.list?.Configured === false && h('p', null, t('Set the Headless service address in Settings → Plugins.', '请在设置 → 插件中配置 Headless 服务地址。')),
      media && media.Files.length > 1 && select(t('Media file','媒体文件'), file || media.File,
        media.Files.map((f,i) => [f.ID, f.Path + (i ? '' : t(' (primary)','（主文件）'))]), setFile, null, null, action.busy || dirty),
      data && h(React.Fragment, null,
        !data.Primary && h('p', { className: 'text-warning' }, t('The native player uses subtitles from the primary file.', '原生播放器仅使用主文件的字幕。')),
        data.Ambiguous && h('p', { className: 'text-warning' }, message('ambiguous', t)),
        h('div', { className: 'wj-actions justify-content-between' },
          h('h5', {className:'m-0'}, t('External subtitles','外置字幕')),
          button(label('generate',t), () => open({}), blocked, 'primary')),
        !data.Subs.length && h('p', { className: 'text-muted' }, t('No external subtitles','暂无外置字幕')),
        h(w.Reader,{key:data.File, data, scene, setTimestamp, dirtyChanged:setDirty,
          renderActions:s=>h('div',{className:'wj-actions'},
            w.iconButton(icons.faLanguage,t('Translate','翻译'), () => open({media:data,source:s}), blocked || s.State === 'invalid'),
            w.iconButton(icons.faDownload,t('Download','下载'), () => manage(s,false), action.busy || !s.Hash),
            w.iconButton(icons.faTrash,t('Delete','删除'), () => manage(s,true), dirty || action.busy || !s.Hash || data.Ambiguous,{danger:true}))})));
  }
  Object.assign(w,{SceneContent,SceneProvider,SubtitleAction});
})(globalThis.WhisperJAVCompanion);
