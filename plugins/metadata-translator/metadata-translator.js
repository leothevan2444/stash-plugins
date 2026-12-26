(function (root) {
  'use strict';
  const api = root.PluginApi, modules = root.MetadataTranslator;
  if (!api?.React || !api.patch?.before || !modules) return;
  const installed = Symbol.for('metadata.translator.installed'); if (api[installed]) return;
  api[installed] = true;
  const React = api.React, h = React.createElement;
  async function rpc(operation, payload = {}) {
    const response = await fetch('/graphql', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      query: 'mutation($args:Map!){runPluginOperation(plugin_id:"metadata-translator",args:$args)}', variables: { args: { version: 1, operation, payload } },
    }) });
    if (!response.ok) throw Object.assign(new Error('Metadata Translator is unavailable.'), { retryable: response.status >= 500 || response.status === 429 });
    const result = await response.json();
    if (result.errors?.length) throw new Error('Metadata Translator failed. Check plugin status and backend installation.');
    const output = result.data?.runPluginOperation;
    if (!output?.ok) throw Object.assign(new Error(output?.error?.message || 'Invalid Metadata Translator response.'), { retryable: output?.error?.retryable === true });
    if (operation !== 'resume' && output.data?.dispatch_error) recovery.request();
    return output.data;
  }
  const events = modules.createTaskEvents();
  const store = modules.createStore(modules, rpc, root.localStorage, events);
  const recovery = modules.createRecovery(rpc, events);
  const context = { api, React, h, store, rpc, events, recovery, helpers: modules };
  const QueuePresentation = modules.createQueuePresentation(context);
  const controls = modules.createControls(context); Object.assign(context, controls);
  modules.installPresentation(context);
  modules.installTags?.(context);
  api.patch.after('MainNavBar.UtilityItems', (_props, ...rest) => h(React.Fragment, null, h(controls.TaskEventsBridge), h(context.TagHeader), h(QueuePresentation), h(controls.Toolbar), rest.at(-1)));
  api.patch.after('PluginSettings', (props, ...rest) => props.pluginID === 'metadata-translator' ? h(controls.Manager,{hooksRow:props.mtHooksRow}) : rest.at(-1));
  for (const component of ['FilteredSceneList', 'FilteredTagList']) api.patch.after(component, (props, ...rest) => {
    function visit(node) {
      if (!React.isValidElement(node)) return node;
      if (node.props.listSelect?.selectedIds && node.props.filter && node.props.operationComponent) {
        const filter = props.filterHook ? props.filterHook(node.props.filter.clone()) : node.props.filter;
        return React.cloneElement(node, { operationComponent: h(React.Fragment, null, node.props.operationComponent, h(controls.BatchActions, { selectedIds: node.props.listSelect.selectedIds, filter, tag: component === 'FilteredTagList' })) });
      }
      return node.props.children ? React.cloneElement(node, null, React.Children.map(node.props.children, visit)) : node;
    }
    return visit(rest.at(-1));
  });
  // Keep the native group collapsed unless a management link targets it.
  api.patch.before('SettingGroup', (props, ...rest) => {
    const taskGroup = props.settingProps?.heading === 'Metadata Translator' && React.Children.toArray(props.children).some(child => React.isValidElement(child) && child.props.heading === 'Resume translation queue');
    if (taskGroup) return [{ ...props, children: h(React.Fragment, null, React.Children.map(props.children, child => React.isValidElement(child) && child.props.heading === 'Resume translation queue' ? h(controls.RecoveryTaskSetting, { element: child, key: child.key }) : child), h(controls.LibraryActions, { native: true })) }, ...rest];
    const items = React.Children.toArray(props.children);
    const own = items.find(child => React.isValidElement(child) && child.props.pluginID === 'metadata-translator');
    if (!own) return [props, ...rest];
    // Stash supplies the hook summary as a sibling of the plugin panel.
    const hooksRow = items.find(node => {
      if (node.type !== 'div' || node.props.className !== 'setting') return false;
      const [column] = React.Children.toArray(node.props.children);
      const [heading] = React.Children.toArray(column?.props?.children);
      return heading?.props?.children?.props?.id === 'config.plugins.hooks';
    });
    const children = hooksRow ? items.filter(node => node !== hooksRow).map(node =>
      node === own ? React.cloneElement(node, { mtHooksRow: hooksRow }) : node) : props.children;
    return [{ ...props, children, collapsible: true, collapsedDefault: root.location?.hash !== '#metadata-translator', settingProps: { ...props.settingProps, id: 'metadata-translator' } }, ...rest];
  });
})(globalThis);
