(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createRecovery = factory;
})(globalThis, function createRecovery(rpc, events, environment) {
  'use strict';
  environment = environment || globalThis;
  let users = 0, running = false, pending = false, timer, failures = 0, stopped = true, unsubscribe;
  const waits = [1000, 2000, 5000, 10000, 30000];
  const visible = () => !environment.document?.hidden;
  async function flush() {
    if (stopped || running || !pending || !visible()) return;
    running = true; pending = false;
    try {
      const result = await rpc('resume', { automatic: true });
      if (result.dispatch_error && !result.recovery_paused) throw Object.assign(new Error(result.dispatch_error), { retryable: true });
      failures = 0;
    } catch (error) {
      if (!stopped && error.retryable !== false && failures < waits.length) {
        const delay = waits[failures++];
        timer = environment.setTimeout(() => { timer = null; pending = true; void flush(); }, delay);
      }
    } finally {
      running = false;
      if (pending && !timer) void flush();
    }
  }
  function request() {
    if (stopped) return;
    failures = 0; environment.clearTimeout(timer); timer = environment.setTimeout(() => { timer = null; void flush(); }, 0); pending = true;
  }
  const onVisible = () => { if (visible()) request(); };
  const onEvent = event => {
    if (event?.type === 'RECONNECTED' || ['FINISHED', 'FAILED', 'CANCELLED'].includes(event?.job?.status)) request();
  };
  return {
    request,
    start() {
      if (++users === 1) {
        stopped = false;
        unsubscribe = events.subscribe(onEvent);
        environment.addEventListener?.('online', request); environment.addEventListener?.('focus', onVisible);
        environment.document?.addEventListener('visibilitychange', onVisible);
        request();
      }
      let released = false;
      return () => {
        if (released) return; released = true;
        if (--users === 0) {
          stopped = true; pending = false; environment.clearTimeout(timer); timer = null; unsubscribe?.();
          environment.removeEventListener?.('online', request); environment.removeEventListener?.('focus', onVisible);
          environment.document?.removeEventListener('visibilitychange', onVisible);
        }
      };
    },
  };
});
