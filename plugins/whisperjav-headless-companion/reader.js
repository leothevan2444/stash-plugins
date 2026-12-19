(function (w) {
  'use strict';
  if (!w) return;
  const { React, h, api, useText, button, useAction, rpc, notify } = w;
  const { Form } = api.libraries.Bootstrap;
  function floorIndex(values, time) {
    let lo = 0, hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (values[mid] <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }
  const clock = n => [Math.floor(n / 3600), Math.floor(n / 60) % 60, Math.floor(n) % 60]
    .map(x => String(x).padStart(2, '0')).join(':');

  function compare(lines, other) {
    let first = 0;
    return lines.map(line => {
      while (first < other.length && other[first].End <= line.Start) first++;
      const text = [];
      for (let i = first; i < other.length && other[i].Start < line.End; i++) {
        if (other[i].End > line.Start) text.push(other[i].Text);
      }
      return text.join('\n');
    });
  }

  function usePosition(lines, enabled) {
    const [current, set] = React.useState(-1);
    React.useEffect(() => {
      if (!enabled) return;
      const starts = lines.map(line => line.Start);
      function update(event) {
        const video = event?.target || document.querySelector('.scene-player-container video, #VideoJsPlayer video');
        if (!video?.matches?.('.scene-player-container video, #VideoJsPlayer video')) return;
        const i = floorIndex(starts, video.currentTime);
        set(i >= 0 && video.currentTime < lines[i].End ? i : -1);
      }
      const events = ['timeupdate','seeking','seeked','loadedmetadata'];
      events.forEach(name => document.addEventListener(name, update, true));
      update();
      return () => events.forEach(name => document.removeEventListener(name, update, true));
    }, [enabled, lines]);
    return current;
  }

  // Measure only rendered rows. The spacer keeps the native scrollbar usable for long files.
  function CueList({ lines, other, current, follow, seek, editing, begin, changes, change, busy }) {
    const t = useText(), box = React.useRef(null);
    const [top, scroll] = React.useState(0);
    const [paused, setPaused] = React.useState(false);
    const resume = React.useRef(), automatic = React.useRef(0);
    const destination = React.useRef(0);
    React.useEffect(() => () => clearTimeout(resume.current), []);
    function pause() {
      if (!follow) return;
      setPaused(true);
      clearTimeout(resume.current);
      resume.current = setTimeout(()=>setPaused(false), 2500);
    }
    const [sizes, resize] = React.useState({});
    const heights = React.useMemo(() => {
      const offsets = [0];
      for (let i = 0; i < lines.length; i++) offsets.push(offsets[i] + (sizes[i] || (other ? 76 : 48)));
      return offsets;
    }, [lines, sizes, other]);
    const first = Math.max(0, floorIndex(heights, top) - 6);
    const last = Math.min(lines.length, floorIndex(heights, top + (box.current?.clientHeight || 600)) + 8);
    React.useLayoutEffect(() => {
      if (!window.ResizeObserver) return;
      const observer = new ResizeObserver(entries => {
        resize(prev => {
          const next = { ...prev };
          let changed = false;
          for (const { target } of entries) {
            const index = target.dataset.index, height = target.offsetHeight;
            if (height && prev[index] !== height) { next[index] = height; changed = true; }
          }
          return changed ? next : prev;
        });
      });
      box.current.querySelectorAll('[data-index]').forEach(row => observer.observe(row));
      return () => observer.disconnect();
    }, [first,last]);
    // Update the destination as virtual rows are measured without restarting the animation.
    React.useLayoutEffect(() => {
      const el = box.current;
      if (!follow || paused || current < 0) return;
      const center = (heights[current] + heights[current+1] - el.clientHeight) / 2;
      destination.current = Math.max(0, Math.min(center, el.scrollHeight - el.clientHeight));
    }, [follow,paused,current,heights]);
    React.useLayoutEffect(() => {
      if (!follow || paused || current < 0) return;
      const el = box.current, start = el.scrollTop, since = performance.now();
      const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 :
        Math.min(520, 210 + Math.sqrt(Math.abs(destination.current-start))*6);
      let frame;
      function move(now) {
        const progress = duration ? Math.min(1, Math.max(0, (now-since)/duration)) : 1;
        const ease = progress * progress * (3 - 2 * progress);
        el.scrollTop = start + (destination.current-start) * ease;
        automatic.current = el.scrollTop;
        if (progress < 1) frame = requestAnimationFrame(move);
      }
      frame = requestAnimationFrame(move);
      return () => cancelAnimationFrame(frame);
    }, [follow,paused,current,other]);
    return h('div', { className:'wj-lines', ref:box, tabIndex:0, onWheel:pause, onTouchMove:pause,
      onPointerDown:e => { if (e.target === box.current) pause(); },
      onKeyDown:e => { if (['ArrowUp','ArrowDown','PageDown','PageUp','Home','End'].includes(e.key)) pause(); },
      onScroll:e => {
        const position = e.currentTarget.scrollTop;
        if (position !== automatic.current) pause();
        scroll(position);
      } },
      h('div', { style:{ height:heights[lines.length], position:'relative' } },
        lines.slice(first,last).map((line,n) => {
          const i = first+n, value = changes[i] ?? line.Text;
          return h('div', { key:i, 'data-index':i, 'aria-current':current===i ? 'true' : undefined,
            className:'wj-line', style:{top:heights[i]} },
            h('button',{ type:'button',className:'btn btn-link btn-sm p-0', disabled:!seek,
              title:t('Jump to this line','跳转到此句'), onClick:()=>seek(line.Start) },clock(line.Start)),
            h('div',null,
              editing === i ? h(Form.Control,{ as:'textarea',autoFocus:true,rows:Math.min(6,value.split('\n').length+1),
                'aria-label':clock(line.Start), value, disabled:busy, onChange:e=>change(i,e.target.value) }) :
                h('div',{className:'wj-cue',tabIndex:0,title:t('Double-click to edit','双击编辑'),
                  onDoubleClick:()=>begin(i),onKeyDown:e=>{
                    if (e.key==='Enter') { e.preventDefault(); begin(i); }
                  }},value),
              other?.[i] && h('div',{className:'text-muted'},other[i])));
        })));
  }

  function defaultSource(data, scene) {
    const readable = data.Subs.filter(s => s.State !== 'invalid');
    if (data.Primary) {
      // Stash selects the first caption matching the browser's base language.
      const language = navigator.language.split(/[-_]/)[0];
      for (const caption of scene.captions || []) {
        if (caption.language_code !== language) continue;
        const sub = readable.find(s => s.Language === language && s.Format === caption.caption_type);
        if (sub) return sub;
      }
      const indexed = readable.find(s => s.State === 'indexed' && s.Language === language);
      if (indexed) return indexed;
    }
    return readable.find(s=>s.State==='indexed') || readable[0];
  }

  function Reader({ data, scene, setTimestamp, dirtyChanged, renderActions }) {
    const t = useText(), action = useAction(), toast = api.hooks.useToast();
    const [main, setMain] = React.useState(null), [secondary, setSecondary] = React.useState(null);
    const [follow, setFollow] = React.useState(true), [editing, edit] = React.useState(null);
    const [cleared,setCleared] = React.useState(false);
    const [changes, setChanges] = React.useState({});
    const options = data.Subs.filter(s => s.State !== 'invalid').map(s => s.Name);
    const fallback = defaultSource(data,scene);
    const selected = main?.request.Source;
    const lines = main?.Lines;
    const current = usePosition(lines, !!lines && data.Primary);
    const other = React.useMemo(() => lines && secondary ? compare(lines,secondary.Lines) : null,[lines,secondary]);
    const dirty = Object.keys(changes).length > 0;
    const discard = t('Discard unsaved subtitle edits?', '放弃尚未保存的字幕修改？');
    React.useEffect(() => {
      dirtyChanged(dirty || action.busy);
      if (!dirty) return;
      const warn = e => { e.preventDefault(); e.returnValue = ''; };
      window.addEventListener('beforeunload',warn);
      return () => window.removeEventListener('beforeunload',warn);
    },[dirty,action.busy,dirtyChanged]);
    function load(name, second) {
      if (!second && dirty && !window.confirm(discard)) return;
      void action.run(async () => {
        const sub = data.Subs.find(s => s.Name === name);
        const request = sub && { Scene:scene.id, File:data.File, Source:sub.Name, Hash:sub.Hash };
        const next = request ? { request, ...await rpc('subtitles.read',request) } : null;
        if (second) { setSecondary(next); return; }
        edit(null); setChanges({}); setCleared(!name); setMain(next); setSecondary(null);
      });
    }
    const attempted = React.useRef('');
    React.useEffect(() => {
      if (dirty || action.busy || cleared) return;
      if (secondary && !options.includes(secondary.request.Source)) setSecondary(null);
      if (selected && options.includes(selected)) {
        attempted.current = '';
        return;
      }
      if (!fallback) {
        attempted.current = '';
        if (main) { setMain(null); setSecondary(null); edit(null); }
        return;
      }
      const key = fallback.Name + ':' + fallback.Hash;
      if (attempted.current === key) return;
      attempted.current = key;
      load(fallback.Name,false);
    },[data,dirty,action.busy,selected,cleared]);
    function change(i,value) {
      setChanges(prev => {
        const next = { ...prev };
        if (value === lines[i].Text) delete next[i];
        else next[i] = value;
        return next;
      });
    }
    function save() {
      void action.run(async () => {
        const Edits = Object.entries(changes).map(([index,Text]) => ({Index:Number(index),Text}));
        const {Hash,Warning} = await rpc('subtitles.save',{...main.request, Stamp:main.Stamp, Edits});
        setMain({...main, request:{...main.request,Hash}, Lines:lines.map((line,i)=>({...line,Text:changes[i] ?? line.Text}))});
        setChanges({}); edit(null);
        notify(); w.invalidateCards(scene.id);
        if (Warning) toast.error(new Error(w.message(Warning,t)));
        else toast.success(t('Subtitles saved. Reopen the scene to refresh player tracks.', '字幕已保存，重新打开影片可刷新播放器字幕。'));
      });
    }
    function begin(i) { if (!action.busy && !data.Ambiguous && !stale) edit(i); }
    if (!data.Subs.length && !main) return null;
    const stale = main && !data.Subs.some(s => s.Name === main.request.Source && s.Hash === main.request.Hash);
    const Prompt = api.libraries.ReactRouterDOM.Prompt;
    return h('section',{className:'wj-reader'},
      dirty && Prompt && h(Prompt,{when:true,message:discard}),
      data.Subs.length > 0 && h('div',{className:'table-list wj-files'},
        h('table',{className:'table table-striped table-bordered table-sm'},
          h('thead',null,h('tr',null,
            h('th',{scope:'col'},t('Subtitle','字幕')),
            h('th',{scope:'col'},t('Source','来源')),
            h('th',{scope:'col'},t('Actions','操作')))),
          h('tbody',null,data.Subs.map(s => {
            const origin = w.originLabel(s.Origin,t);
            const chosen = selected === s.Name, comparison = secondary?.request.Source === s.Name;
            const invalid = s.State === 'invalid', disabled = invalid || action.busy;
            const toggle = () => { if (!disabled) load(chosen ? '' : s.Name,false); };
            return h('tr',{key:s.Name,className:'wj-file', 'aria-selected':chosen,
              'aria-disabled':disabled,onClick:e=>{ if (!e.target.closest('button')) toggle(); }},
              h('td',null,h('button',{type:'button',className:'wj-select',disabled,
                'aria-pressed':chosen,title:s.Name,onClick:toggle},
                h('strong',null,s.Language === '00' ? t('Unknown','未知') : s.Language,' · ',s.Format.toUpperCase()),
                h('small',{className:'ml-2'},s.State==='indexed'?t('Ready','就绪'):invalid?t('Invalid','无效'):t('On disk','已在磁盘')))),
              h('td',{className:'wj-origin',title:origin},origin),
              h('td',null,h('div',{className:'wj-file-actions'},
                renderActions(s),
                main && !chosen && !invalid && w.iconButton(api.libraries.FontAwesomeSolid.faColumns,
                  comparison?t('Stop comparing','取消对照'):t('Compare','对照'),
                  ()=>load(comparison ? '' : s.Name,true),action.busy,{pressed:comparison}))));
          })))),
      action.busy && h(w.Loading),
      action.alert,
      stale && h('div',{className:'text-warning'},t('This file has changed. Reload it before editing.', '文件已更改，请重新加载后再编辑。'),
        options.includes(main.request.Source) && button(t('Reload','重新加载'),()=>load(main.request.Source,false),action.busy)),
      main && h('div',{className:'wj-transcript'},
        (data.Primary || editing !== null) && h('div',{className:'wj-actions wj-reader-toolbar'},
          data.Primary && h(Form.Check,{type:'checkbox',id:'wj-follow',checked:follow,disabled:editing !== null,
            label:t('Follow playback','跟随播放'),onChange:e=>setFollow(e.target.checked)}),
          editing !== null &&
            h(React.Fragment,null,
              button(t('Save changes','保存修改'),save,action.busy || stale || !dirty,'primary'),
              button(t('Cancel','取消'),()=>{if (!dirty || window.confirm(discard)) {
                edit(null); setChanges({}); action.reset();
              }},action.busy))),
        h(CueList,{ key:main.request.Source,lines,other,current,follow:follow && editing === null,
          seek:data.Primary ? setTimestamp : null,editing,begin,changes,change,busy:action.busy })));
  }
  w.Reader = Reader;
})(globalThis.WhisperJAVCompanion);
