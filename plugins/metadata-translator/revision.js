(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createRevisionHook = factory;
})(globalThis, function createRevisionHook(React, store) {
  'use strict';
  if (typeof React.useSyncExternalStore === 'function') {
    return () => React.useSyncExternalStore(store.subscribe, store.snapshot);
  }
  // Older Stash releases expose React 17. Subscribe before paint and recheck
  // the snapshot to catch changes between render and subscription.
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
});
