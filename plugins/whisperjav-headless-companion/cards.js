(function (w) {
  'use strict';
  if (!w) return;
  const { React, h, api, useText, rpc } = w;
  const visible = new Map(), cache = new Map(), pending = new Set();
  let timer, loading = false;
  function schedule(delay = 50) {
    clearTimeout(timer);
    if (!loading && visible.size && !document.hidden) timer = setTimeout(refresh, delay);
  }
  function invalidateCards(id) {
    cache.delete(id);
    if (visible.has(id)) { pending.add(id); schedule(); }
  }
  async function refresh() {
    if (document.hidden || loading) return;
    const ids = [...visible.keys()].filter(id => pending.has(id) || !(cache.get(id)?.expires > Date.now()));
    loading = true;
    for (let i=0; i<ids.length; i+=100) {
      const IDs = ids.slice(i,i+100).filter(id => visible.has(id));
      if (!IDs.length) continue;
      IDs.forEach(id => pending.delete(id));
      try {
        const result = await rpc('cards',{ IDs });
        for (const id of IDs) {
          if (pending.has(id)) continue;
          const value = result[id] || null;
          cache.delete(id);
          cache.set(id,{ value, expires:Date.now() + (value?.Active ? 5000 : 60000) });
          visible.get(id)?.forEach(update => update(value));
        }
      } catch { /* Retry with the next visible refresh. */ }
    }
    for (const id of cache.keys()) {
      if (cache.size <= 500) break;
      if (!visible.has(id)) cache.delete(id);
    }
    loading = false;
    schedule(pending.size ? 50 : 5000);
  }
  document.addEventListener('visibilitychange', () => schedule());
  function Badge({ id }) {
    const t = useText(), [result,set] = React.useState(null);
    React.useEffect(() => {
      if (!visible.has(id)) visible.set(id,new Set());
      visible.get(id).add(set);
      if (cache.has(id)) set(cache.get(id).value);
      schedule();
      return () => {
        visible.get(id)?.delete(set);
        if (!visible.get(id)?.size) { visible.delete(id); pending.delete(id); }
        if (!visible.size) clearTimeout(timer);
      };
    },[id]);
    if (!result?.Tracks.length && !result?.Active) return null;
    const codes = {zh:'中',ja:'日',en:'英',ko:'韩',fr:'法',de:'德',es:'西'};
    const languages = [...new Set(result.Tracks.map(x=>x.Language).filter(x=>x && x!=='00'))];
    const text = languages.slice(0,2).map(x=>t(x.toUpperCase(),codes[x] || x.toUpperCase())).join(' ');
    const details = result.Tracks.map(x=>[x.Language==='00'?t('Unknown','未知'):x.Language.toUpperCase(),
      x.Format.toUpperCase(),w.originLabel(x.Origin,t)].join(' · '));
    if (result.Active) details.push(t('Subtitle task in progress','字幕任务进行中'));
    const title = details.join('\n');
    return h('span',{ className:'wj-badge',title,'aria-label':title },
      'CC',text && ' '+text,languages.length>2 && ' +'+(languages.length-2),
      result.Active && h('span',{className:'spinner-border spinner-border-sm ml-1'}));
  }
  api.patch.after('SceneCard.SceneSpecs',({scene},...args)=>{
    const node = args.at(-1);
    if (!scene?.id || !React.isValidElement(node) || !node.props.children) return node;
    return React.cloneElement(node,null,h(Badge,{id:scene.id,key:scene.id}),node.props.children);
  });
  w.invalidateCards = invalidateCards;
  w.refreshCards = () => { cache.clear(); visible.forEach((_,id)=>pending.add(id)); schedule(); };
})(globalThis.WhisperJAVCompanion);
