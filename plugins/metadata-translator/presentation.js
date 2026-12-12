(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.installPresentation = factory;
})(globalThis, function installPresentation(context) {
  'use strict';
  const { api, store, h, React, helpers, SceneActions, SceneActionsProvider, SceneMenuActions, SceneFeedback } = context;
  const useRevision = helpers.createRevisionHook(React, store);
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

  // Preserve the native title owner, but mount it only after the page commits.
  // Layout cleanup also runs when React 18 hides a suspended page.
  function CommittedTitle({ children, routeKey }) {
    const [mounted, setMounted] = React.useState(false);
    React.useLayoutEffect(() => {
      setMounted(true);
      return () => setMounted(false);
    }, [routeKey]);
    return mounted ? children : null;
  }

  function DetailView({ scene, children }) {
    const route = api.libraries.ReactRouterDOM.useLocation();
    const intl = api.libraries.Intl.useIntl();
    let titleTemplate;
    try {
      const query = api.GQL?.ConfigurationDocument;
      const ui = query && api.utils?.StashService?.getClient?.().readQuery({ query })?.configuration?.ui;
      if (ui) titleTemplate = `%s | ${intl.formatMessage({ id: 'scenes' })} | ${ui.title || 'Stash'}`;
    } catch { /* Missing native configuration leaves the inherited template intact. */ }
    const visible = useVisible('.scene-tabs', scene.id);
    const view = useScene(scene, visible, `${route.pathname}${route.search}`);
    function transform(node, inHeader = false) {
      if (!React.isValidElement(node)) return node;
      if (typeof node.type !== 'string' && React.Children.toArray(node.props.children).some(child => React.isValidElement(child) && child.type === 'title')) {
        // Keep explicit native templates; capture the native scene suffix locally
        // when absent so ancestor registration order cannot change it on return.
        const props = { defer: false };
        if (!node.props.titleTemplate && titleTemplate) props.titleTemplate = titleTemplate;
        return h(CommittedTitle, {
          key: `${node.key || 'title'}:${route.key || route.pathname}`, routeKey: route.key || route.pathname,
        }, React.cloneElement(node, props, React.Children.map(node.props.children, child =>
          React.isValidElement(child) && child.type === 'title' ? React.cloneElement(child, null, view.title || child.props.children) : child)));
      }
      const classes = String(node.props.className || '').split(' ');
      if (inHeader && node.type === api.components.TruncatedText) return React.cloneElement(node, { text: view.title || node.props.text });
      if (node.props.eventKey === 'scene-edit-panel') return node;
      if (node.props.eventKey === 'scene-details-panel') {
        return React.cloneElement(node, null, React.Children.map(node.props.children, child => {
          if (!React.isValidElement(child) || child.props.scene?.id !== scene.id) return child;
          return React.cloneElement(child, { scene: { ...scene, details: view.details } });
        }));
      }
      const mapped = node.props.children ? React.Children.map(node.props.children, child => transform(child, inHeader || classes.includes('scene-header'))) : node.props.children;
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
    return h(SceneActionsProvider, { scene }, React.Children.map(children, child => transform(child)));
  }
  // Keep native display nodes in public React children. Their identity remains
  // available to independent scene adapters without a shared plugin protocol.
  api.patch.after('ScenePage', (props, ...rest) => h(DetailView, { scene: props.scene }, rest.at(-1)));
});
