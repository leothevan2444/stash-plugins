(function (root) {
  'use strict';
  root.MetadataTranslator.createLibraryActions = function createLibraryActions(context) {
    const { api, React, h, store, rpc, events, helpers } = context;
    const { Button, Modal, Alert } = api.libraries.Bootstrap;
    const useAutoSync = helpers.createAutoSync(React, events);
    const useRevision = helpers.createRevisionHook(React, store);
    return function LibraryActions({ native = false, onSubmitted }) {
      useRevision(); const intl = api.libraries.Intl.useIntl(), t = (en, zh) => intl.locale.startsWith('zh') ? zh : en;
      const [open, setOpen] = React.useState(false), [plan, setPlan] = React.useState(null), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
      const generation = React.useRef(0), trigger = React.useRef(null), current = React.useRef(null); current.current = plan;
      const abandon = value => { if (value?.plan_id && !value.confirmed) void rpc('library.cancel', { plan_id: value.plan_id }).catch(() => {}); };
      React.useEffect(() => () => { generation.current++; abandon(current.current); }, []);
      const close = () => { if (busy && plan) return; generation.current++; abandon(plan); setOpen(false); setPlan(null); setBusy(false); setError(''); };
      const sync = useAutoSync({ active: open && !!plan?.plan_id, blocked: busy, scope: plan?.plan_id || '',
        load: () => rpc('library.get', { plan_id: plan.plan_id }), apply: value => setPlan(value), onError: e => setError(e.message),
      });
      async function begin() {
        const version = ++generation.current; setOpen(true); setBusy(true); setPlan(null); setError('');
        try {
          await store.ensure();
          const result = await rpc('library.begin', { target_locale: store.target(), fields: [...store.fields(), ...store.tagFields()] });
          if (version !== generation.current) { abandon(result.plan); return; }
          setPlan(result.plan); if (result.dispatch_error) setError(result.dispatch_error);
        } catch (e) { if (version === generation.current) setError(e.message); }
        finally { if (version === generation.current) setBusy(false); }
      }
      async function confirm() {
        setBusy(true); setError('');
        try {
          const result = await rpc('library.confirm', { plan_id: plan.plan_id });
          current.current = { ...plan, confirmed: true }; generation.current++; setPlan(null); setOpen(false);
          store.invalidate(); onSubmitted?.();
          if (result.dispatch_error) context.recovery.request();
        } catch (e) { setError(e.message); } finally { setBusy(false); }
      }
      const label = t('Complete library translations…', '补全媒体库译文…');
      const ready = plan?.phase === 'ready';
      let language = plan?.target_locale;
      if (language && globalThis.Intl?.DisplayNames) {
        try { language = new globalThis.Intl.DisplayNames([intl.locale], { type: 'language' }).of(language); } catch (_) { /* Keep the configured language as a fallback. */ }
      }
      const rows = ready ? [
        [t('Language', '目标语言'), language],
        [t('Fields', '翻译字段'), plan.fields.map(field => helpers.labelField(field, t)).join(', ')],
        [t('Library scenes', '媒体库影片'), plan.total_scenes - (plan.total_tags || 0)],
        [t('Scenes needing translation', '待翻译影片'), plan.missing_scenes],
        ...(plan.fields.some(f => ['name','description'].includes(f)) ? [[t('Library tags','媒体库标签'),plan.total_tags], [t('Tags needing translation','待翻译标签'),plan.missing_tags]] : []),
      ] : [];
      const body = h(React.Fragment, null,
        h(Button, { ref: trigger, type: 'button', variant: 'secondary', disabled: busy || !store.state.config, onClick: begin }, label),
        h(Modal, { show: open, onHide: close, centered: true, restoreFocus: false, onExited: () => trigger.current?.focus({ preventScroll: true }), backdrop: busy && plan ? 'static' : true, keyboard: !(busy && plan), 'aria-labelledby': 'mt-library-title' },
          h(Modal.Header, { closeButton: !busy || !plan }, h(Modal.Title, { id: 'mt-library-title' }, t('Complete library translations', '补全媒体库译文'))),
          h(Modal.Body, null,
            h('p', null, t('Fill in missing translations across your library. Existing translations are kept.', '为整个媒体库补全缺失译文，已有译文会保留。')),
            ((busy && !plan) || ['enumerating', 'checking'].includes(plan?.phase)) ? h('p', { role: 'status', className: 'text-muted' }, t(plan?.phase === 'checking' ? `Checking your library… ${plan.checked_scenes} items checked. Translation starts only after confirmation.` : 'Checking your library… Translation starts only after confirmation.', plan?.phase === 'checking' ? `正在检查媒体库… 已检查 ${plan.checked_scenes} 项，确认后才开始翻译。` : '正在检查媒体库… 确认后才开始翻译。')) : null,
            ready ? h('dl', { className: 'row mb-0' }, ...rows.flatMap(([name, value]) => [h('dt', { key: `${name}-label`, className: 'col-sm-7' }, name), h('dd', { key: name, className: 'col-sm-5' }, value)])) : null,
            ready && plan.missing_fields + plan.active_fields === 0 ? h('p', { className: 'text-muted' }, t('No missing translations to complete.', '没有需要补充的译文。')) : null,
            error || plan?.error || ['expired', 'cancelled'].includes(plan?.phase) ? h(Alert, { variant: 'danger', role: 'alert' }, error || plan.error || t('This preview expired or was cancelled. Close it and prepare a new preview.', '预览已过期或取消，请关闭后重新准备。')) : null,
            error && plan && !ready ? h(Button, { variant: 'secondary', onClick: () => { setError(''); context.recovery.request(); sync(); } }, t('Retry preview status', '重试预览状态')) : null),
          h(Modal.Footer, null,
            h(Button, { variant: 'secondary', disabled: busy && !!plan, onClick: close }, t('Cancel', '取消')),
            h(Button, { variant: 'primary', disabled: busy || !ready || plan.missing_fields + plan.active_fields === 0, onClick: confirm }, busy && plan ? t('Submitting…', '正在提交…') : t('Start translation', '开始翻译')))));
      return native ? h(api.components.Setting, { heading: t('Complete library translations', '补全媒体库译文'), subHeading: t('Fill in missing translations across your library. Review the scope before starting.', '为整个媒体库补全缺失译文，预览并确认后开始。') }, body) : body;
    };
  };
})(globalThis);
