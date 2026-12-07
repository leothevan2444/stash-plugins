(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createAutoSync = factory;
})(globalThis, function createAutoSync(React, events) {
  'use strict';
  // Serialize reads, discard stale replies and defer refreshes during edits/writes.
  return function useAutoSync(options) {
    const latest = React.useRef(options), state = React.useRef({ mounted: false, pending: false, running: false, version: 0 });
    latest.current = options;
    const flush = React.useCallback(async () => {
      const s = state.current;
      if (s.running) return;
      const allowed = () => s.mounted && latest.current.active && !latest.current.blocked && !document.hidden;
      s.running = true;
      try {
        while (s.pending && allowed()) {
          s.pending = false;
          const version = s.version, snapshot = latest.current;
          try {
            const result = await snapshot.load();
            if (version === s.version && allowed()) snapshot.apply(result);
            else s.pending = true;
          } catch (error) {
            if (version === s.version && allowed()) snapshot.onError(error);
            else s.pending = true;
          }
        }
      } finally { s.running = false; }
    }, []);
    const request = React.useCallback(() => {
      state.current.pending = true; void flush();
    }, [flush]);
    React.useEffect(() => {
      state.current.mounted = true;
      const visible = () => { if (!document.hidden) request(); };
      window.addEventListener('focus', visible); document.addEventListener('visibilitychange', visible);
      return () => {
        state.current.mounted = false; state.current.version++;
        window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible);
      };
    }, [request]);
    React.useLayoutEffect(() => {
      state.current.version++;
      if (options.active) state.current.pending = true;
    }, [options.active, options.blocked, options.scope]);
    React.useEffect(() => { void flush(); }, [options.active, options.blocked, options.scope, flush]);
    React.useEffect(() => options.listen === false ? undefined : events?.subscribe(request), [request, options.listen]);
    return request;
  };
});
