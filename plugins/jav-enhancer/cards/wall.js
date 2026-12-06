(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.JavEnhancer.registerWall = factory;
})(globalThis, function (context) {
  "use strict";
  const { api, React, h, valid, classNames, sceneMetadata, heading, wrap } = context;
  function wallPerformers(metadata) {
    if (!metadata.fullNames) return null;
    const names = metadata.allPerformers.map(performer => performer.name).join(", ");
    return h("span", { className: "jav-performers", title: names },
      h("span", { className: "jav-performer-names" }, names));
  }

  function wallItemAdapter(props, result) {
    const scene = props.photo?.scene;
    const metadata = sceneMetadata(scene);
    if (!metadata || !valid(result)) return result;
    let replaced = false;
    // Only inspect the stock footer's element tree, never render other components
    // or inspect the DOM. Its link, selection handler, and date remain intact.
    function enhanceFooter(node) {
      if (!valid(node)) return node;
      if (node.props.className === "wall-item-footer") {
        const children = React.Children.map(node.props.children, (link) => {
          if (!valid(link) || link.props.to !== props.photo.link) return link;
          replaced = true;
          const originalChildren = React.Children.toArray(link.props.children);
          const date = originalChildren[originalChildren.length - 1];
          return React.cloneElement(link, { className: "jav-wall-heading" },
            heading(metadata),
            h("div", { className: "jav-wall-meta" }, wallPerformers(metadata),
              scene.date && valid(date) ? React.cloneElement(date, { className: "jav-wall-date" }) : null));
        });
        return React.cloneElement(node, null, children);
      }
      if (!node.props.children) return node;
      return React.cloneElement(node, null, React.Children.map(node.props.children, enhanceFooter));
    }
    const enhanced = enhanceFooter(result);
    if (!replaced) return result;
    return React.cloneElement(enhanced, {
      className: classNames(result.props.className, "jav-wall-item"),
      "data-jav-scene-id": scene.id,
    });
  }

  function renderWallImage(render, props) {
    return wrap(render(props), wallItemAdapter);
  }

  function wallAdapter(_props, result) {
    if (!valid(result)) return result;
    return React.cloneElement(result, null, React.Children.map(result.props.children, (gallery) => {
      if (!valid(gallery) || typeof gallery.props.renderImage !== "function") return gallery;
      const render = gallery.props.renderImage;
      return React.cloneElement(gallery, { renderImage: (props) => renderWallImage(render, props) });
    }));
  }

  function wallPanelAdapter(_props, result) {
    return wrap(result, wallAdapter);
  }

  api.patch.after("SceneList", (props, ...rest) => {
    const result = rest[rest.length - 1];
    if (!valid(result) || props.filter?.displayMode !== 2) return result;
    return wrap(result, wallPanelAdapter);
  });
});
