(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.installPresentation = factory;
})(globalThis, function installPresentation(context) {
  'use strict';
  const { api, store, h, React, helpers, SceneActions, SceneActionsProvider, SceneMenuActions, SceneFeedback } = context;
  const useRevision = () => React.useSyncExternalStore(store.subscribe, store.snapshot);
  function useVisible(selector, dependency) {
    const [visible, setVisible] = React.useState(false);
    React.useEffect(() => {
      setVisible(false);
      const elements = [...document.querySelectorAll(selector)];
      const visibleElements = new Set();
      const observer = new IntersectionObserver(entries => {
        entries.forEach(entry => { if (entry.isIntersecting) visibleElements.add(entry.target); else visibleElements.delete(entry.target); });
        setVisible(visibleElements.size > 0);
      });
      elements.forEach(el => observer.observe(el)); return () => observer.disconnect();
    }, [selector, dependency]);
    return visible;
  }
  function useScene(scene, visible, route) {
    useRevision();
    const hashes = React.useMemo(() => `${helpers.hash(scene.title || '')}:${helpers.hash(scene.details || '')}`, [scene.title, scene.details]);
    const tracking = store.sceneStatus(scene).pending > 0;
    React.useEffect(() => {
      void store.ensure();
      if (!visible || !store.state.config || (!store.state.show && !store.state.config.auto_translate && !tracking)) return;
      return store.watch(Symbol(), scene, ['title', 'details']);
    }, [scene.id, hashes, visible, store.state.show, store.state.generation, !!store.state.config, tracking, route]);
    return { title: store.text(scene, 'title'), details: store.text(scene, 'details') };
  }
  // Only SceneCard's read-only props are cloned. The list's original objects,
  // callbacks, Apollo records, and editing dialogs retain the original scene.
  api.patch.before('SceneCard', (props, ...rest) => {
    const raw = props.scene;
    const className = `mt-card-${String(raw.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const route = api.libraries.ReactRouterDOM.useLocation();
    const visible = useVisible(`.scene-card.${className}`, route.key || route.pathname);
    const view = useScene(raw, visible, `${route.pathname}${route.search}`);
    const scene = view.title === raw.title && view.details === raw.details ? raw : { ...raw, ...view };
    return [{ ...props, scene, __slClass: className }, ...rest];
  });
  api.patch.after('SceneCard', (props, ...rest) => {
    const result = rest.at(-1);
    if (!React.isValidElement(result)) return result;
    return React.cloneElement(result, { className: [result.props.className, props.__slClass].filter(Boolean).join(' ') });
  });

  function DetailView({ scene, children }) {
    const route = api.libraries.ReactRouterDOM.useLocation();
    const visible = useVisible('.scene-tabs', scene.id);
    const view = useScene(scene, visible, `${route.pathname}${route.search}`);
    function transform(node) {
      if (!React.isValidElement(node)) return node;
      const classes = String(node.props.className || '').split(' ');
      if (classes.includes('jav-detail-title')) return React.cloneElement(node, null, view.title);
      if (classes.includes('jav-detail-code')) return node;
      if (classes.includes('scene-header') && !classes.includes('jav-detail-header')) {
        return React.cloneElement(node, null, React.Children.map(node.props.children, child =>
          React.isValidElement(child) && Object.hasOwn(child.props, 'text') ? React.cloneElement(child, { text: view.title || child.props.text }) : child));
      }
      if (node.props.eventKey === 'scene-edit-panel') return node;
      if (node.props.eventKey === 'scene-details-panel') {
        return React.cloneElement(node, null, React.Children.map(node.props.children, child => {
          if (!React.isValidElement(child) || child.props.scene?.id !== scene.id) return child;
          return React.cloneElement(child, { scene: { ...scene, details: view.details } });
        }));
      }
      const mapped = node.props.children ? React.Children.map(node.props.children, transform) : node.props.children;
      if (classes.includes('scene-toolbar')) {
        const groups = React.Children.map(mapped, group => {
          if (!React.isValidElement(group) || !String(group.props.className || '').split(' ').includes('scene-toolbar-group')) return group;
          const hasOperations = React.Children.toArray(group.props.children).some(child => React.isValidElement(child) && React.Children.toArray(child.props.children).some(inner => React.isValidElement(inner) && inner.type === api.libraries.Bootstrap.Dropdown));
          if (!hasOperations) return group;
          const actions = React.Children.toArray(group.props.children);
          const counter = actions.findIndex(child => React.isValidElement(child) && React.Children.toArray(child.props.children).some(inner => React.isValidElement(inner) && typeof inner.props.onIncrement === 'function' && Object.hasOwn(inner.props, 'value')));
          actions.splice(counter < 0 ? 0 : counter, 0, h('span', { key: 'metadata-translator' }, h(SceneActions)));
          return React.cloneElement(group, null, actions);
        });
        return h(React.Fragment, { key: node.key }, React.cloneElement(node, null, groups), h(SceneFeedback));
      }
      if (node.type === api.libraries.Bootstrap.Dropdown && React.Children.toArray(node.props.children).some(child => React.isValidElement(child) && child.props.id === 'operation-menu')) {
        return React.cloneElement(node, null, React.Children.map(mapped, child => React.isValidElement(child) && child.type === api.libraries.Bootstrap.Dropdown.Menu ? React.cloneElement(child, null, child.props.children, h(SceneMenuActions)) : child));
      }
      return node.props.children ? React.cloneElement(node, null, mapped) : node;
    }
    return h(SceneActionsProvider, { scene }, React.Children.map(children, transform));
  }
  // A stable render boundary sees the final tree even when JAV Enhancer's after
  // patch runs later. It adapts only display nodes, never ScenePage's raw props.
  api.patch.after('ScenePage', (props, ...rest) => h(DetailView, { scene: props.scene, stashScenePresentation: 1 }, rest.at(-1)));
});
