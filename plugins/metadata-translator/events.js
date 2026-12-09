(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createTaskEvents = factory;
})(globalThis, function createTaskEvents() {
  'use strict';
  const listeners = new Set();
  let timer, latest;
  function publish(event) {
    if (!/^(?:Running plugin task: )?Metadata Translator /.test(event?.job?.description || '')) return false;
    latest = event; clearTimeout(timer);
    timer = setTimeout(() => { timer = null; for (const listener of listeners) listener(latest); }, 50);
    return true;
  }
  function connect(client, gql) {
    const query = gql`subscription MetadataTranslatorJobs { jobsSubscribe { type job { id status description progress } } }`;
    let stopped = false, subscription, retry, delay = 1000, reconnecting = false;
    function start() {
      if (stopped) return;
      subscription = client.subscribe({ query, fetchPolicy: 'no-cache' }).subscribe({
        next: result => { if (reconnecting) { reconnecting = false; for (const listener of listeners) listener({ type: 'RECONNECTED' }); } delay = 1000; publish(result.data?.jobsSubscribe); },
        error: () => { if (!stopped) { reconnecting = true; retry = setTimeout(start, delay); delay = Math.min(delay * 2, 30000); } },
      });
    }
    const online = () => { subscription?.unsubscribe(); clearTimeout(retry); start(); for (const listener of listeners) listener({ type: 'RECONNECTED' }); };
    start(); globalThis.addEventListener?.('online', online);
    return () => { stopped = true; clearTimeout(retry); subscription?.unsubscribe(); globalThis.removeEventListener?.('online', online); };
  }
  return { publish, connect, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, dispose() { clearTimeout(timer); listeners.clear(); } };
});
