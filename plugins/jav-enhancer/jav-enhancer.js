(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./shared.js"), [
      require("./cards/grid.js"), require("./cards/list.js"),
      require("./cards/wall.js"), require("./scene-details.js"),
      require("./document-title.js").registerDocumentTitle, require("./settings.js"),
    ]);
  } else {
    const modules = root.JavEnhancer;
    factory(modules, [modules.registerGrid, modules.registerList, modules.registerWall, modules.registerSceneDetails, modules.registerDocumentTitle, modules.registerSettings]).install(root.PluginApi);
  }
})(globalThis, function (shared, features) {
  "use strict";
  function install(api) {
    if (!api?.React || typeof api.patch?.after !== "function") {
      console.warn("JAV Enhancer: the required Stash UI plugin API is unavailable.");
      return false;
    }
    const installed = Symbol.for("stash.jav-enhancer.installed");
    if (api[installed]) return false;
    const context = shared.createContext(api);
    for (const register of features) register(context);
    api[installed] = true;
    return true;
  }
  return { sceneMetadata: shared.sceneMetadata, install };
});
