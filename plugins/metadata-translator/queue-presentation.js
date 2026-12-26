(function (root) {
  'use strict';
  root.MetadataTranslator.createQueuePresentation = function createQueuePresentation(context) {
    const { api, React, h, rpc, events, helpers } = context;
    const { Link } = api.libraries.ReactRouterDOM;
    const useAutoSync = helpers.createAutoSync(React, events);
    const pattern = /^(?:Running plugin task: )?Metadata Translator ([0-9a-f]{32})$/;
    return function QueuePresentation() {
      const intl = api.libraries.Intl.useIntl(), t = (en, zh) => intl.locale.startsWith('zh') ? zh : en;
      const [rows, setRows] = React.useState([]), [snapshot, setSnapshot] = React.useState({});
      React.useEffect(() => {
        // JobTable has no native patch point. Keep React-owned text intact and
        // mount portals beside it, scoped strictly to this plugin's queue rows.
        const tracked = new Map(); let stopped = false, pending = false;
        const release = record => {
          record.original.classList.remove('mt-queue-original');
          record.label.remove(); record.details.remove();
        };
        const scan = () => {
          pending = false; if (stopped) return;
          let changed = false;
          for (const [row, record] of tracked) {
            if (!row.isConnected || !row.contains(record.original) || !row.contains(record.label) || !row.contains(record.details) || !pattern.test(record.original.textContent)) {
              release(record); tracked.delete(row); changed = true;
            }
          }
          for (const row of document.querySelectorAll('#tasks-panel .job-table .job')) {
            const status = row.querySelector('.job-status'), original = row.querySelector('.job-description > div > span');
            const token = pattern.exec(original?.textContent || '')?.[1];
            if (!token || !status) continue;
            // The responsive navbar can mount utility items twice. Exactly one
            // bridge owns each row, with ownership released on unmount.
            if (original.classList.contains('mt-queue-original') && !tracked.has(row)) continue;
            const state = ['ready', 'running', 'stopping', 'finished', 'cancelled', 'failed'].find(value => status.classList.contains(value)) || 'finished';
            let record = tracked.get(row);
            if (record && record.token !== token) { release(record); tracked.delete(row); record = null; }
            if (!record) {
              const label = document.createElement('span'), details = document.createElement('div');
              label.className = 'mt-queue-label'; details.className = 'mt-queue-details';
              original.classList.add('mt-queue-original'); original.after(label); status.append(details);
              record = { token, state, original, label, details }; tracked.set(row, record); changed = true;
            } else if (record.state !== state) { record.state = state; changed = true; }
          }
          if (changed) setRows([...tracked.values()].map(record => ({ ...record })));
        };
        const observer = new MutationObserver(() => { if (!pending) { pending = true; queueMicrotask(scan); } });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
        scan();
        return () => { stopped = true; observer.disconnect(); for (const record of tracked.values()) release(record); };
      }, []);
      const active = rows.filter(row => ['ready', 'running', 'stopping'].includes(row.state));
      const tokens = [...new Set(active.map(row => row.token))].slice(0, 32);
      const scope = active.map(row => `${row.token}:${row.state}`).join('|');
      useAutoSync({ active: !!tokens.length, scope,
        load: () => rpc('runtime.status', { tokens }),
        apply: result => setSnapshot(Object.fromEntries(result.map(entry => [entry.token, entry]))),
        onError: () => setSnapshot(Object.fromEntries(tokens.map(token => [token, { error: true }]))),
      });
      return h(React.Fragment, null, ...rows.flatMap(row => {
        const data = snapshot[row.token], running = row.state === 'running' || row.state === 'stopping';
        const scenes = running && data?.state === 'running' ? data.scenes || [] : [];
        const prep = running && data?.state === 'running' ? data?.preparation : null;
        const detail = scenes.length ? scenes.map(scene => {
          if (scene.entity_type === 'tag') return h('div', { className: 'job-subtask', key: `tag:${scene.entity_id}:${scene.target_locale}` },
            h(Link, { to: `/tags/${scene.entity_id}` }, scene.tag_name || `#${scene.entity_id}`), h('span', { className: 'text-muted ml-2' }, scene.target_locale));
          const ref = scene.scene_ref || { id: scene.entity_id }, title = [ref.code, ref.title].filter(Boolean).join(' · ') || ref.id;
          const hint = `ID: ${ref.id}\n${t('Studio code', '工作室代码')}: ${ref.code || '—'}\n${t('Title', '标题')}: ${ref.title || '—'}`;
          return h('div', { className: 'job-subtask', key: `${scene.entity_id}:${scene.target_locale}` },
            h(Link, { to: `/scenes/${encodeURIComponent(ref.id)}`, title: hint }, title),
            h('span', { className: 'text-muted ml-2' }, scene.target_locale));
        }) : running ? h('div', { className: 'job-subtask text-muted' }, prep ? t(`Whole-library ${prep.phase === 'enqueuing' ? 'queue preparation' : 'preview preparation'}: ${prep.phase === 'enqueuing' ? prep.enqueued_scenes : prep.checked_scenes}/${prep.total_scenes}`, `全库${prep.phase === 'enqueuing' ? '入队' : '预览'}准备：${prep.phase === 'enqueuing' ? prep.enqueued_scenes : prep.checked_scenes}/${prep.total_scenes}`) : data?.error ? t('Could not read translation progress.', '无法读取翻译进度。') : t('Preparing or waiting to retry…', '正在准备或等待重试…')) : null;
        return [api.ReactDOM.createPortal('Metadata Translator', row.label, `${row.token}-label`), api.ReactDOM.createPortal(detail, row.details, `${row.token}-details`)];
      }));
    };
  };
})(globalThis);
