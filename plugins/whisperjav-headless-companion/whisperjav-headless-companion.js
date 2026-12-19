(function (w) {
  'use strict';
  if (!w || w.installed) return;
  const { api, React, h, id } = w;
  const { Nav, Tab } = api.libraries.Bootstrap;
  w.installed = true;
  w.installBatch();
  // Coalesce lifecycle events and back off while Stash is restarting.
  let pending = false, next = 0, retry;
  async function resume(attempt = 0) {
    if (pending || Date.now() < next) return;
    clearTimeout(retry);
    pending = true;
    try {
      await w.rpc('resume');
      next = Date.now() + 30000;
    } catch {
      const delay = [2000,10000,30000][attempt];
      next = Date.now() + (delay || 30000);
      if (delay) retry = setTimeout(()=>resume(attempt+1), delay);
    } finally {
      pending = false;
    }
  }
  const visible = () => { if (!document.hidden) void resume(); };
  document.addEventListener('visibilitychange',visible);
  for (const event of ['online','pageshow','focus']) window.addEventListener(event,visible);
  void resume();

  function SyncTask({element}) {
    const t = w.useText(), label = t('Sync progress','同步进度');
    return React.cloneElement(element,{
      heading:label,
      subHeading:t('If subtitle progress stops updating, check unfinished tasks once. This does not create new tasks.',
        '字幕进度长时间未更新时，可手动检查一次未完成的任务。不会创建新任务。'),
      children:React.Children.map(element.props.children,child=>
        React.isValidElement(child) ? React.cloneElement(child,null,label) : child),
    });
  }

  // Stash renders the hook summary beside PluginSettings, outside our tabs.
  function isHookRow(node) {
    if (node.type !== 'div' || node.props.className !== 'setting') return false;
    const [column] = React.Children.toArray(node.props.children);
    const [heading] = React.Children.toArray(column?.props?.children);
    return heading?.props?.children?.props?.id === 'config.plugins.hooks';
  }
  api.patch.after('PluginSettings', (props, ...args) =>
    props.pluginID === id ? h(w.Manager,{hooksRow:props.wjHooksRow}) : args.at(-1));
  api.patch.before('SettingGroup', (props, ...rest) => {
    if (props.settingProps?.heading === 'WhisperJAV Headless Companion') {
      const children = React.Children.map(props.children,child=>
        React.isValidElement(child) && child.props.heading === 'Synchronize subtitles' ?
          h(SyncTask,{element:child}) : child);
      if (React.Children.toArray(children).some(child=>child.type===SyncTask)) return [{...props,children:h(React.Fragment,null,children,h(w.LibraryAction,{native:true}))},...rest];
    }
    const items = React.Children.toArray(props.children);
    const own = items.find(child=>child.props?.pluginID === id);
    if (!own) return [props,...rest];
    const hooksRow = items.find(isHookRow);
    const children = hooksRow ? items.filter(child=>child !== hooksRow).map(child=>
      child === own ? React.cloneElement(child,{wjHooksRow:hooksRow}) : child) : props.children;
    return [{...props,children,collapsible:true,collapsedDefault:true,settingProps:{...props.settingProps,id}},...rest];
  });

  if (!Tab?.Pane || !Nav?.Link) return;
  // Insert after the native external-player slot, before actions anchored to the play counter.
  function toolbar(node) {
    if (Array.isArray(node)) {
      const next = node.map(toolbar);
      return next.some((child,i)=>child !== node[i]) ? next : node;
    }
    if (!React.isValidElement(node) || !node.props.children) return node;
    if (String(node.props.className || '').split(' ').includes('scene-toolbar-group')) {
      const items = React.Children.toArray(node.props.children);
      const counter = items.findIndex(item => React.Children.toArray(item.props?.children).some(
        child => typeof child.props?.onIncrement === 'function' && Object.hasOwn(child.props,'value')));
      if (counter < 0) return node;
      items.splice(Math.min(1,counter),0,h('span',{key:id},h(w.SubtitleAction)));
      return React.cloneElement(node,null,items);
    }
    const children = toolbar(node.props.children);
    return children === node.props.children ? node : React.cloneElement(node,null,children);
  }
  api.patch.after('ScenePage',({scene},...args) =>
    h(w.SceneProvider,{key:scene.id,scene},toolbar(args.at(-1))));
  function SubtitleTab() {
    const t = w.useText();
    return h(Nav.Item, null, h(Nav.Link, { eventKey: id, className: 'wj-tab' }, t('Subtitles', '字幕')));
  }
  api.patch.after('ScenePage.Tabs', (_, ...args) =>
    h(React.Fragment, null, args.at(-1), h(SubtitleTab)));
  api.patch.after('ScenePage.TabContent', ({ scene, setTimestamp }, ...args) =>
    h(React.Fragment, null, args.at(-1), h(w.SceneContent, { key: scene.id, scene, setTimestamp })));
})(globalThis.WhisperJAVCompanion);
