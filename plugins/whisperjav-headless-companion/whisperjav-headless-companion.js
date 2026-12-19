(function (w) {
  'use strict';
  if (!w || w.installed) return;
  const { api, React, h, id } = w;
  const { Nav, Tab } = api.libraries.Bootstrap;
  w.installed = true;
  void w.rpc('sync').catch(() => {});

  api.patch.after('PluginSettings', (props, ...args) => props.pluginID === id ? h(w.Manager) : args.at(-1));
  api.patch.before('SettingGroup', (props, ...rest) => {
    const own = React.Children.toArray(props.children).some(c => c.props?.pluginID === id);
    return [own ? { ...props, collapsible: true, collapsedDefault: false, settingProps: { ...props.settingProps, id } } : props, ...rest];
  });

  if (!Tab?.Pane || !Nav?.Link) return;
  function SubtitleTab() {
    const t = w.useText();
    return h(Nav.Item, null, h(Nav.Link, { eventKey: id, className: 'wj-tab' }, t('Subtitles', '字幕')));
  }
  api.patch.after('ScenePage.Tabs', (_, ...args) =>
    h(React.Fragment, null, args.at(-1), h(SubtitleTab)));
  api.patch.after('ScenePage.TabContent', ({ scene }, ...args) =>
    h(React.Fragment, null, args.at(-1), h(w.SceneContent, { key: scene.id, scene })));
})(globalThis.WhisperJAVCompanion);
