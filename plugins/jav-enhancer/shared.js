(function (root, factory) {
  "use strict";
  const core = factory();
  if (typeof module === "object" && module.exports) module.exports = core;
  else root.JavEnhancer = core;
})(globalThis, function () {
  "use strict";
  const tabCodeEnabled = settings => settings?.show_code_in_tab !== false;

  function sceneMetadata(scene) {
    const code = typeof scene?.code === "string" ? scene.code.trim() : "";
    if (!code) return null;
    const performers = (Array.isArray(scene.performers) ? scene.performers : [])
      .filter((performer) => typeof performer?.name === "string" && performer.name.trim())
      .map((performer) => ({ ...performer, name: performer.name.trim() }));
    return {
      code,
      title: typeof scene.title === "string" ? scene.title.trim() : "",
      allPerformers: performers,
      performers: performers.slice(0, 2),
      fullNames: performers.map((performer) => performer.name).join(" · "),
      remaining: Math.max(0, performers.length - 2),
    };
  }

  function createContext(api) {
    const React = api.React;
    const h = React.createElement;
    const valid = React.isValidElement;
    const classNames = (...names) => names.filter(Boolean).join(" ");
    const isSelectedCard = props => Boolean(props.selected && typeof props.onSelectedChanged === "function");
    function heading(metadata) {
      return h(React.Fragment, null,
        h("span", { className: "jav-code", title: metadata.code }, metadata.code),
        metadata.title ? h("span", { className: "jav-original-title", title: metadata.title }, metadata.title) : null);
    }

    // Proxies preserve the original render's hook context. Cache by render function
    // and adapter so parent updates never change component identity or remount media.
    const wrappers = new WeakMap();
    function wrap(element, adapter) {
      if (!valid(element) || typeof element.type !== "function") return element;
      let adapters = wrappers.get(element.type);
      if (!adapters) wrappers.set(element.type, adapters = new Map());
      if (!adapters.has(adapter)) {
        adapters.set(adapter, new Proxy(element.type, {
          apply(target, context, args) {
            return adapter(args[0], Reflect.apply(target, context, args));
          },
        }));
      }
      return h(adapters.get(adapter), { ...element.props, key: element.key, ref: element.ref });
    }

    return { api, React, h, valid, classNames, sceneMetadata, heading, wrap, isSelectedCard, tabCodeEnabled };
  }
  return { sceneMetadata, createContext, tabCodeEnabled };
});
