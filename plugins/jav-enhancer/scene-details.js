(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.JavEnhancer.registerSceneDetails = factory;
})(globalThis, function registerSceneDetails(context) {
  "use strict";
  const { api, React, h, valid, classNames, sceneMetadata } = context;

  api.patch.after("ScenePage", (props, ...rest) => {
    const result = rest[rest.length - 1];
    const metadata = sceneMetadata(props.scene);
    if (!metadata || !valid(result)) return result;
    // Adapt only the returned element tree. Never render or replace the player,
    // toolbar, tabs, or another component's internal implementation.
    function enhance(node) {
      if (!valid(node)) return node;
      const classes = (node.props.className || "").split(" ");
      if (classes.includes("scene-header")) {
        return h("div", { ...node.props, className: classNames(node.props.className, "jav-detail-header"), key: node.key },
          h("div", { className: "jav-detail-identity", "data-jav-scene-id": props.scene.id },
            h("h3", { className: "jav-detail-code", dir: "auto" }, metadata.code),
            metadata.title ? h("p", { className: "jav-detail-title", dir: "auto" }, metadata.title) : null));
      }
      if (!node.props.children || typeof node.type !== "string" && node.type !== React.Fragment && node.props.stashScenePresentation !== 1) return node;
      return React.cloneElement(node, null, React.Children.map(node.props.children, enhance));
    }
    return enhance(result);
  });
});
