(function (root, factory) {
  "use strict";
  const feature = factory();
  if (typeof module === "object" && module.exports) module.exports = feature;
  else Object.assign(root.JavEnhancer, feature);
})(globalThis, function () {
  "use strict";

  function titleTemplate(code, title, site, section = "Scenes") {
    const value = Array.isArray(title) ? title.join("") : String(title || "");
    const alreadyPrefixed = value === code || value.startsWith(code) && /^[\s·:：-]/.test(value.slice(code.length));
    return `${alreadyPrefixed ? "" : `${code} · `}%s | ${section} | ${site || "Stash"}`;
  }

  function registerDocumentTitle({ api, React, valid, sceneMetadata, tabCodeEnabled }) {
    const useIntl = api.libraries?.Intl?.useIntl;
    const getClient = api.utils?.StashService?.getClient;
    const configuration = api.GQL?.ConfigurationDocument;
    const useLocation = api.libraries?.ReactRouterDOM?.useLocation;
    if (typeof getClient !== "function" || !configuration || typeof useIntl !== "function" || typeof useLocation !== "function") return;

    // Helmet registers before commit. Delay its mount and reset after Suspense
    // hides the page so abandoned renders cannot retain a scene title.
    function CommittedTitle({ children, routeKey, code, site, section }) {
      const [mounted, setMounted] = React.useState(false);
      React.useLayoutEffect(() => {
        setMounted(true);
        return () => setMounted(false);
      }, [routeKey]);
      if (!mounted) return null;
      function applyTemplate(node) {
        if (!valid(node)) return node;
        const title = React.Children.toArray(node.props.children).find(child => valid(child) && child.type === "title");
        if (typeof node.type !== "string" && title) {
          return React.cloneElement(node, { defer: false, titleTemplate: titleTemplate(code, title.props.children, site, section) });
        }
        return node.props.children ? React.cloneElement(node, null, React.Children.map(node.props.children, applyTemplate)) : node;
      }
      return React.Children.map(children, applyTemplate);
    }

    api.patch.after("ScenePage", (props, ...rest) => {
      const intl = useIntl();
      const route = useLocation();
      const result = rest[rest.length - 1], metadata = sceneMetadata(props.scene);
      if (!metadata || metadata.code.includes("%s") || !valid(result)) return result;
      // Read Stash's already-loaded configuration without a query or observer.
      let config;
      try { config = getClient().readQuery({ query: configuration })?.configuration; }
      catch { return result; }
      if (!config?.ui || !tabCodeEnabled(config.plugins?.["jav-enhancer"])) return result;
      const ui = config.ui;
      function enhance(node) {
        if (!valid(node)) return node;
        const title = React.Children.toArray(node.props.children).find(child => valid(child) && child.type === "title");
        if (typeof node.type !== "string" && title) {
          return React.createElement(CommittedTitle, {
            key: `${node.key || "title"}:${route.key || route.pathname}`,
            routeKey: route.key || route.pathname,
            code: metadata.code, site: ui.title, section: intl.formatMessage({ id: "scenes" }),
          }, node);
        }
        return node.props.children ? React.cloneElement(node, null, React.Children.map(node.props.children, enhance)) : node;
      }
      return enhance(result);
    });
  }
  return { registerDocumentTitle, titleTemplate };
});
