(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.JavEnhancer.registerList = factory;
})(globalThis, function (context) {
  "use strict";
  const { api, React, h, valid, classNames, sceneMetadata, heading, wrap } = context;
  function tableAdapter(_props, result) {
    if (!valid(result) || typeof result.props.renderCell !== "function") return result;
    const originalCell = result.props.renderCell;
    return React.cloneElement(result, {
      renderCell(column, scene, index) {
        const metadata = sceneMetadata(scene);
        if (!metadata) return originalCell(column, scene, index);
        if (column.value === "title") {
          const original = originalCell(column, scene, index);
          if (!valid(original)) return original;
          return React.cloneElement(original, {
            className: classNames(original.props.className, "jav-list-heading"),
            title: [metadata.code, metadata.title].filter(Boolean).join(" — "),
            "data-jav-scene-id": scene.id,
          }, heading(metadata));
        }
        if (column.value === "performers" && metadata.fullNames) {
          const original = originalCell(column, { ...scene, performers: metadata.performers }, index);
          return h("div", { className: "jav-list-performers", title: metadata.fullNames },
            original,
            metadata.remaining ? h("span", { className: "jav-performer-more" }, `+${metadata.remaining}`) : null);
        }
        return originalCell(column, scene, index);
      },
    });
  }

  api.patch.after("SceneList", (props, ...rest) => {
    const result = rest[rest.length - 1];
    if (!valid(result) || props.filter?.displayMode !== 1) return result;
    return wrap(result, tableAdapter);
  });
});
