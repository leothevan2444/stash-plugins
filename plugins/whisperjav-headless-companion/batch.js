(function (w) {
  'use strict';
  if (!w) return;
  const { api, React, h, useText, useRead, useAction, rpc, message, button, select, dialog, notify, label } = w;
  const { Button, ButtonGroup, Form } = api.libraries.Bootstrap;
  const icons = api.libraries.FontAwesomeSolid;

  function BatchActions({ selectedIds, filter }) {
    const t = useText(), [scope, setScope] = React.useState(null), [task, view] = React.useState('');
    const title = selectedIds.size ? t('Process selected subtitles', '处理选中影片字幕') + ' (' + selectedIds.size + ')' :
      t('Batch subtitles','批量处理字幕');
    function open() {
      setScope(selectedIds.size ? { Selected:true, IDs:[...selectedIds] } :
        { Filter:filter.makeFindFilter(), SceneFilter:filter.makeFilter() });
    }
    return h(React.Fragment,null,
      h(ButtonGroup,null,h(Button,{type:'button',variant:'secondary',className:'wj-batch',onClick:open},
        h(api.components.Icon,{icon:icons.faClosedCaptioning || icons.faFileAlt,className:'mr-2'}),title)),
      scope && h(Setup,{scope,close:()=>setScope(null),view}),
      task && h(BatchDetails,{id:task,close:()=>view('')}));
  }

  function LibraryAction({native=false}) {
    const t=useText(), [open,setOpen]=React.useState(false), [task,view]=React.useState('');
    const title=t('Complete library subtitles','补全媒体库字幕');
    const body=h(React.Fragment,null,
      h(Button,{type:'button',size:native?undefined:'sm',variant:native?'primary':'secondary',onClick:()=>setOpen(true)},title+'…'),
      open && h(Setup,{scope:{Filter:{}},library:true,close:()=>setOpen(false),view}),
      task && h(BatchDetails,{id:task,close:()=>view('')}));
    return native ? h(api.components.Setting,{heading:title,subHeading:t('Review missing originals and translations before starting.','预览全库缺少的原文字幕和译文，确认后开始。')},body) : body;
  }

  function Setup({scope,close,view,library=false}) {
    const t = useText(), action = useAction(), toast = api.hooks.useToast();
    const [data,set] = React.useState(null), [options,change] = React.useState({});
    const [mode,choose] = React.useState(library?'complete':'both'), [match,setMatch] = React.useState(false);
    const [estimate,update] = React.useState(null);
    const key = JSON.stringify({ID:data?.ID,Options:options,Mode:mode,MatchAudio:match});
    const translating = mode !== 'generate';
    const invalid = !options.Language || translating && (!options.Target || options.Target === options.Language);
    const providerMissing = translating && !Object.keys(data?.caps.Providers || {}).length;
    React.useEffect(()=>{
      let live = true;
      void action.run(async()=>{
        const [draft,caps,cfg] = await Promise.all([rpc('batch.scope',{Scope:scope}),rpc('test'),rpc('settings.get')]);
        if (!live) return;
        const defaults = cfg.Settings.Defaults, tr = caps.Translation_defaults;
        change({...defaults,Language:defaults.Language || tr?.Default_source || '',
          Target:defaults.Target || tr?.Default_target || '',Format:defaults.Format || 'srt'});
        set({...draft,caps});
      });
      return ()=>{live=false;};
    },[]);
    React.useEffect(()=>{
      if (!data || invalid || providerMissing) return;
      let live = true;
      const timer = setTimeout(async()=>{
        try {
          const result = await rpc('batch.preview',JSON.parse(key));
          if (live) update({key,result});
        } catch(e) { if (live) update({key,error:e.message}); }
      },180);
      return ()=>{live=false;clearTimeout(timer);};
    },[key,invalid,providerMissing]);
    const preview = estimate?.key === key ? estimate : null;
    const filtered = scope.Filter?.q || Object.values(scope.SceneFilter || {}).some(v=>v!=null && (!Array.isArray(v) || v.length));
    const scopeText = scope.Selected ? t('Selected scenes','选中影片') :
      filtered ? t('All matching scenes across pages','全部筛选结果（跨页）') : t('Entire library','整个媒体库');
    function submit() {
      void action.run(async()=>{
        const result = await rpc('batch.start',JSON.parse(key));
        notify(); w.refreshCards();
        toast.success(t('Subtitle batch submitted','批量字幕任务已提交'));
        close();
        view(result.ID);
      });
    }
    const generation = ['both','generate'].includes(mode);
    const summary = preview?.result;
    const locked = data && action.busy;
    const dismiss = ()=>{ if (!locked) close(); };
    return dialog(library?t('Complete library subtitles','补全媒体库字幕'):t('Batch subtitles','批量处理字幕'),h(React.Fragment,null,action.alert,
      !data ? !action.alert && h(w.Loading) : h(React.Fragment,null,
        h('p',{className:!scope.Selected && !filtered ? 'text-warning' : ''},scopeText,' · ',data.Total),
        h('div',{className:'wj-fields'},
          !library && select(t('Action','操作'),generation?'generate':mode,[
            ['generate',label('generate',t)],['translate',label('translate',t)],['complete',label('complete',t)]],
            v=>choose(v==='generate'?'both':v),null,null,locked),
          mode!=='translate' && select(t('Audio track','音轨'),match?'language':'default',[
            ['default',t('Default audio track','默认音轨')],['language',t('Match source language or skip','匹配源语言，否则跳过')]],
            v=>setMatch(v==='language'),null,null,locked)),
        generation && h(Form.Check,{id:'wj-batch-translate',className:'mb-3',label:label('translate',t),
          checked:mode==='both',disabled:locked,onChange:e=>choose(e.target.checked?'both':'generate')}),
        h(w.Options,{value:options,change,caps:data.caps,mode,batch:true,disabled:locked}),
        h('p',{className:'text-muted small mt-2'},
          generation ? t('Skip scenes with original subtitles. Only extracted audio is uploaded.','跳过已有原文字幕的影片，仅上传提取的音频。') :
          mode==='translate' ? t('Upload only a matching original subtitle when the translation is missing.','仅在缺少译文时上传匹配的原文字幕。') :
          t('Upload an existing original subtitle for translation or extract audio if the original is missing.','优先上传已有原文字幕进行翻译，缺少原文时提取并上传音频。'),
          t(' Primary video only. Existing files are kept.',' 仅处理主视频，保留已有文件。'),
          t(' Uploads use the Stash tag and studio code or scene ID.', ' 上传时附带 Stash 标签，文件以工作室代码或影片 ID 命名。'),
          translating && t(' Subtitle text is sent to the translation provider.',' 字幕文本会发送至翻译服务。')),
        h('div',{className:'border-top pt-2','aria-live':'polite'},
          providerMissing || invalid || preview?.error ?
            h('span',{className:'text-warning'},message(providerMissing?'translation':invalid?'batch_languages':preview.error,t)) :
          !summary ? h(w.Loading) : h(React.Fragment,null,
            h('strong',null,summary.Count ? t('Estimated scenes to process','预计处理影片')+' · '+summary.Count : message('nothing',t)),
            h('div',{className:'wj-actions small'},Object.entries(summary.Counts).map(([k,n])=>
              h('span',{key:k},['both','generate','translate'].includes(k)?label(k,t):message(k,t),' · ',n))))))),
      h(React.Fragment,null,button(t('Cancel','取消'),dismiss,locked),
        button(t('Start processing','开始处理'),submit,locked || invalid || providerMissing || !summary?.Count,'primary')),dismiss);
  }

  function BatchDetails({id,close}) {
    const t = useText(), action = useAction();
    const [page,go] = React.useState(1), [state,filter] = React.useState('');
    const [data,error] = useRead('batch.details',{ID:id,State:state,Page:page},2000);
    const b = data?.Summary;
    const count = state ? b?.Counts[state] || 0 : b?.Total;
    const pages = Math.max(1,Math.ceil((count || 0)/20));
    React.useEffect(()=>{ if (data && page>pages) go(pages); },[data,page,pages]);
    function run(name) {
      if (name==='cancel' && !window.confirm(t('Cancel unfinished tasks? Saved files will be kept.','取消未完成的任务？已保存的字幕将保留。'))) return;
      void action.run(async()=>{
        await rpc('batch.'+name,{ID:id,Confirm:name==='cancel'});
        notify();w.refreshCards();
      });
    }
    const controls = b && h(React.Fragment,null,
      b.Active && b.Status==='running' && button(t('Pause','暂停'),()=>run('pause'),action.busy),
      b.Status==='paused' && button(t('Resume','继续'),()=>run('resume'),action.busy),
      b.Active && b.Status!=='canceling' && button(t('Cancel batch','取消任务'),()=>run('cancel'),action.busy),
      !b.Active && b.Counts.failed>0 && button(t('Retry failed scenes','重试失败项'),()=>run('retry'),action.busy),
      button(t('Close','关闭'),close));
    return dialog(t('Subtitle batch','批量字幕任务'),h(React.Fragment,null,action.alert,
      error && h('p',{className:'text-danger'},message(error,t)),
      !b ? !error && h(w.Loading) : h(React.Fragment,null,
        h('div',{className:'d-flex justify-content-between'},h('strong',null,label(b.Mode,t),' · ',label(b.Status,t)),b.Done+' / '+b.Total),
        h('progress',{className:'w-100',max:b.Total || 1,value:b.Done}),
        b.Status==='paused' && b.Problem!=='manual' && h('p',{className:'text-warning'},message(b.Problem,t)),
        h('div',{className:'wj-actions my-2'},['','waiting','active','ready','failed','skipped','canceled'].map(k=>
          h(Button,{type:'button',size:'sm',key:k,variant:state===k?'primary':'secondary',onClick:()=>{filter(k);go(1);}},
            k?label(k,t):t('All','全部'),' ',k?b.Counts[k] || 0:b.Total))),
        h('div',{className:'table-responsive'},h('table',{className:'table table-sm table-hover'},
          h('thead',null,h('tr',null,[t('Scene','影片'),t('Action','操作'),t('Status','状态'),t('Details','详情')].map(x=>h('th',{key:x},x)))),
          h('tbody',null,data.Items.map(j=>h('tr',{key:j.ID},
            h('td',null,h(api.libraries.ReactRouterDOM.Link,{to:'/scenes/'+j.Scene,onClick:close,title:j.Scene+' · '+j.Label},j.Code||j.Scene)),
            h('td',null,label(j.Mode,t)),h('td',null,w.status(j,t)),
            h('td',null,j.Problem || j.RemoteError ? message(j.Problem || j.RemoteError,t) :
              j.Artifacts?.map(x=>x.Language+' · '+label(x.State,t)).join(', ') || label(j.Stage,t), w.timings(j,t,true))))))),
        h('div',{className:'wj-actions justify-content-end'},page+' / '+pages,
          button(t('Previous page','上一页'),()=>go(page-1),page<=1),
          button(t('Next page','下一页'),()=>go(page+1),page>=pages)))),controls,close);
  }
  function installBatch() {
    api.patch.after('FilteredSceneList',(props,...rest)=>{
      function visit(node) {
        if (!React.isValidElement(node)) return node;
        const {listSelect,filter,operationComponent,children} = node.props;
        if (listSelect?.selectedIds && filter?.makeFindFilter && filter.makeFilter && operationComponent) {
          const effective = props.filterHook ? props.filterHook(filter.clone()) : filter;
          return React.cloneElement(node,{operationComponent:h(React.Fragment,null,operationComponent,
            h(BatchActions,{selectedIds:listSelect.selectedIds,filter:effective}))});
        }
        return children ? React.cloneElement(node,null,React.Children.map(children,visit)) : node;
      }
      return visit(rest.at(-1));
    });
  }
  Object.assign(w,{installBatch,BatchDetails,LibraryAction});
})(globalThis.WhisperJAVCompanion);
