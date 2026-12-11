(function (root, factory) {
  'use strict';
  const createHook = factory();
  if (typeof module === 'object' && module.exports) module.exports = createHook;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), createRevisionHook: createHook };
})(globalThis, function () {
  'use strict';
  return function createRevisionHook(React, store) {
    if (typeof React.useSyncExternalStore === 'function') {
      return () => React.useSyncExternalStore(store.subscribe, store.snapshot);
    }
    // Stash v0.31.1 exposes React 17 without useSyncExternalStore.
    return function useRevision() {
      const [revision, setRevision] = React.useState(store.snapshot);
      React.useLayoutEffect(() => {
        const update = () => setRevision(store.snapshot());
        const unsubscribe = store.subscribe(update);
        update();
        return unsubscribe;
      }, []);
      return revision;
    };
  };
});
