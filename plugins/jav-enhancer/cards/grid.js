(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.JavEnhancer.registerGrid = factory;
})(globalThis, function (context) {
  "use strict";
  const { api, React, h, valid, classNames, sceneMetadata, isSelectedCard } = context;
  function gridPerformers(metadata, selecting) {
    if (!metadata.fullNames) return null;
    const Link = api.libraries?.ReactRouterDOM?.Link;
    return h("span", { className: "jav-grid-performers", title: metadata.allPerformers.map(performer => performer.name).join(", ") },
      metadata.allPerformers.map((performer, index) => h(React.Fragment, { key: performer.id ?? index },
        index ? ", " : null,
        Link && performer.id ? h(Link, {
          to: `/performers/${encodeURIComponent(performer.id)}`,
          title: performer.name,
          onClick(event) {
            if (selecting) event.preventDefault();
            else event.stopPropagation();
          },
        }, performer.name) : performer.name)));
  }

  // React may pass a legacy context argument; Stash appends the render result
  // after all original arguments, so it is always the last argument.
  api.patch.after("SceneCard.Image", (props, ...rest) => {
    const result = rest[rest.length - 1];
    const metadata = sceneMetadata(props.scene);
    if (!metadata) return result;
    return h(React.Fragment, null, result,
      h("div", {
        className: classNames("jav-grid-overlay", props.scene.rating100 && "jav-grid-overlay-rated"),
        "data-jav-scene-id": props.scene.id,
      }, h("span", {
        className: classNames("jav-grid-code jav-code", isSelectedCard(props) && "jav-grid-code-selected"),
        title: metadata.code,
      }, metadata.code),
      props.scene.date ? h("span", { className: "jav-grid-date", title: props.scene.date }, props.scene.date) : null));
  });

  api.patch.after("SceneCard.Details", (props, ...rest) => {
    const result = rest[rest.length - 1];
    const metadata = sceneMetadata(props.scene);
    if (!metadata || !valid(result)) return result;
    return React.cloneElement(result, null, React.Children.map(result.props.children, (child) => {
      if (valid(child) && child.props.className === "scene-card__date") {
        return gridPerformers(metadata, props.selecting);
      }
      return child;
    }));
  });

  api.patch.after("SceneCard", (props, ...rest) => {
    const result = rest[rest.length - 1];
    const metadata = sceneMetadata(props.scene);
    if (!metadata || !valid(result)) return result;
    const selected = isSelectedCard(props);
    if (metadata.title && !selected) return result;
    return React.cloneElement(result, {
      ...(metadata.title ? {} : { title: "" }),
      className: classNames(result.props.className, !metadata.title && "jav-grid-no-title", selected && "jav-grid-card-selected"),
    });
  });


});
