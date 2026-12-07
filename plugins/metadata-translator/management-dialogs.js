(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createManagementDialogs = factory;
})(globalThis, function createManagementDialogs(context) {
  'use strict';
  const { api, React, h, rpc, ErrorNotice, useAutoSync } = context;
  const { Modal, Button } = api.libraries.Bootstrap;
  const useText = () => { const intl = api.libraries.Intl.useIntl(); return (en, zh) => intl.locale.startsWith('zh') ? zh : en; };
  function TaskDialog({ job, onHide, renderFields }) {
    const t = useText(), [items, setItems] = React.useState(null), [error, setError] = React.useState('');
    React.useLayoutEffect(() => { setItems(null); setError(''); }, [job?.id]);
    const reload = useAutoSync({
      active: !!job, blocked: false, scope: job?.id,
      load: () => rpc('jobs.get', { id: job.id }),
      apply: result => { setItems(result); setError(''); }, onError: e => setError(e.message),
    });
    return h(Modal, { show: !!job, onHide, size: 'xl', centered: true, 'aria-labelledby': 'mt-task-dialog-title' },
      h(Modal.Header, { closeButton: true }, h(Modal.Title, { id: 'mt-task-dialog-title' }, t('Task details', '任务详情'))),
      h(Modal.Body, null,
        job ? h('p', { className: 'text-muted small' }, `${t('Task', '任务')}: ${job.id} · ${job.target_locale} · ${job.done}/${job.total}`) : null,
        !items && !error ? h('p', { role: 'status' }, t('Loading task fields…', '正在读取任务字段…')) : null,
        error ? h(ErrorNotice, { message: error }) : null,
        items ? h('div', { className: 'mt-job-items' }, items.length ? renderFields(items) : h('p', null, t('This task has no fields.', '此任务没有字段。'))) : null),
      h(Modal.Footer, null,
        error ? h(Button, { variant: 'secondary', onClick: reload }, t('Try again', '重试')) : null,
        h(Button, { variant: 'secondary', onClick: onHide }, t('Close', '关闭'))));
  }
  function CleanupDialog({ open, onHide, onComplete }) {
    const t = useText(), toast = api.hooks.useToast(), [preview, setPreview] = React.useState(null), [loading, setLoading] = React.useState(false);
    const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
    const generation = React.useRef(0);
    async function prepare() {
      const version = ++generation.current; setLoading(true); setError(''); setPreview(null);
      try { const result = await rpc('translations.cleanup_preview'); if (version === generation.current) setPreview(result); }
      catch (e) { if (version === generation.current) setError(e.message); }
      finally { if (version === generation.current) setLoading(false); }
    }
    React.useLayoutEffect(() => { if (open) void prepare(); return () => { generation.current++; }; }, [open]);
    async function confirm() {
      setBusy(true); setError('');
      try { const result = await rpc('translations.cleanup', { plan_id: preview.plan_id }); onComplete(); onHide(); const count = result.deleted ?? preview.count; toast.success(t(count === 1 ? 'Removed 1 cached translation field.' : `Removed ${count} cached translation fields.`, `已清理 ${count} 个字段的缓存译文。`)); }
      catch (e) { setError(e.message); }
      finally { setBusy(false); }
    }
    return h(Modal, { show: open, onHide: () => { if (!busy) onHide(); }, backdrop: busy ? 'static' : true, keyboard: !busy, centered: true, 'aria-labelledby': 'mt-cleanup-dialog-title' },
      h(Modal.Header, { closeButton: !busy }, h(Modal.Title, { id: 'mt-cleanup-dialog-title' }, t('Clean up cached translations', '清理缓存译文'))),
      h(Modal.Body, null,
        loading ? h('p', { role: 'status', className: 'mb-0' }, t('Preparing cleanup preview…', '正在准备清理预览…')) : null,
        preview ? h('p', null, t(`${preview.count} stale or orphaned fields will be removed. Original library metadata remains unchanged.`, `将清理 ${preview.count} 个失效或孤立字段的译文，媒体库原始数据保持不变。`)) : null,
        error ? h(ErrorNotice, { message: error }) : null),
      h(Modal.Footer, null,
        error ? h(Button, { variant: 'secondary', disabled: busy || loading, onClick: prepare }, t('Preview again', '重新预览')) : null,
        h(Button, { variant: 'secondary', disabled: busy, onClick: onHide }, t('Cancel', '取消')),
        h(Button, { variant: 'danger', disabled: busy || loading || !preview || preview.count === 0, onClick: confirm }, busy ? h('span', { className: 'spinner-border spinner-border-sm mr-2' }) : null, t('Confirm cleanup', '确认清理'))));
  }
  function DeleteTranslationDialog({ entry, onHide, onDeleted, renderIdentity, onExited }) {
    const t = useText(), toast = api.hooks.useToast();
    const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
    const pending = React.useRef(false), selected = React.useRef(null);
    if (entry) selected.current = entry;
    React.useLayoutEffect(() => { if (entry) setError(''); }, [entry]);
    const close = () => { if (!pending.current) onHide(); };
    async function confirm() {
      if (!entry || pending.current) return;
      pending.current = true; setBusy(true); setError('');
      try {
        await rpc('translations.delete', { keys: [entry.key] });
        onDeleted(entry); onHide(); toast.success(t('Cached translation deleted.', '缓存译文已删除。'));
      } catch (e) { setError(e.message); }
      finally { pending.current = false; setBusy(false); }
    }
    return h(Modal, { show: !!entry, onHide: close, onExited, backdrop: busy ? 'static' : true, keyboard: !busy, centered: true, 'aria-labelledby': 'mt-delete-translation-title' },
      h(Modal.Header, { closeButton: !busy }, h(Modal.Title, { id: 'mt-delete-translation-title' }, t('Delete cached translation', '删除缓存译文'))),
      h(Modal.Body, null,
        selected.current ? renderIdentity(selected.current) : null,
        h('p', { className: 'mb-0' }, t('Delete this cached field? Original library metadata remains unchanged. On-demand translation can recreate it on a later visit.', '删除此字段的缓存译文？媒体库原始数据保持不变，后续浏览时按需翻译可能重新生成。')),
        h(ErrorNotice, { message: error })),
      h(Modal.Footer, null,
        h(Button, { variant: 'secondary', disabled: busy, onClick: close }, t('Cancel', '取消')),
        h(Button, { variant: 'primary', disabled: busy, onClick: confirm }, busy ? h('span', { className: 'spinner-border spinner-border-sm mr-2', role: 'status' }) : null, t('Delete translation', '删除译文'))));
  }
  return { TaskDialog, CleanupDialog, DeleteTranslationDialog };
});
