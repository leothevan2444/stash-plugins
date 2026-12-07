(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createModelSetting = factory;
})(globalThis, function createModelSetting(context) {
  'use strict';
  const { api, React, h, rpc } = context;
  const { Button, Modal, Form, Alert } = api.libraries.Bootstrap;
  return function ModelSetting({ value, baseURL, disabled, onChange, onEditing }) {
    const intl = api.libraries.Intl.useIntl(), t = (en, zh) => intl.locale.startsWith('zh') ? zh : en;
    const [editing, setEditing] = React.useState(false), [open, setOpen] = React.useState(false);
    React.useLayoutEffect(() => { onEditing?.(editing || open); return () => onEditing?.(false); }, [editing, open, onEditing]);
    const [models, setModels] = React.useState(null), [selected, setSelected] = React.useState('');
    const [loading, setLoading] = React.useState(false), [error, setError] = React.useState('');
    const request = React.useRef(0), trigger = React.useRef(null);
    const close = () => { request.current++; setOpen(false); setLoading(false); };
    React.useEffect(() => { close(); setModels(null); }, [baseURL]);
    React.useEffect(() => () => { request.current++; }, []);
    async function fetchModels() {
      const version = ++request.current;
      setOpen(true); setLoading(true); setError(''); setModels(null); setSelected('');
      try {
        const result = await rpc('models.list');
        if (version !== request.current) return;
        setModels(result.models); setSelected(result.models.includes(value) ? value : '');
      } catch (e) { if (version === request.current) setError(e.message); }
      finally { if (version === request.current) setLoading(false); }
    }
    return h(React.Fragment, null,
      // Match the native ChangeButtonSetting layout with an additional list action.
      h('div', { id: 'mt-setting-model', className: 'setting' },
        h('div', null, h('h3', null, t('Model', '模型')),
          h('div', { className: 'value' }, h('span', null, value || t('Not configured', '未配置'))),
          h('div', { className: 'sub-heading' }, t('Choose a model from the service or enter its identifier manually.', '从服务获取模型列表选择，或手动输入模型名称。'))),
        h('div', null,
          h(Button, { type: 'button', disabled, onClick: () => setEditing(true) }, t('Edit', '编辑')),
          h(Button, { type: 'button', ref: trigger, disabled: disabled || !baseURL, title: !baseURL ? t('Configure the API base URL first.', '请先配置 API 基础地址。') : undefined, onClick: fetchModels }, t('Fetch models', '获取模型列表')))),
      editing ? h(api.components.SettingModal, {
        heading: t('Model', '模型'), value, close: draft => { setEditing(false); if (draft !== undefined) onChange(draft); },
        renderField: (draft, setDraft) => h(Form.Control, { className: 'text-input', 'aria-label': t('Model', '模型'), value: draft || '', onChange: e => setDraft(e.target.value) }),
      }) : null,
      h(Modal, { show: open, onHide: close, restoreFocus: false, onExited: () => trigger.current?.focus({ preventScroll: true }), centered: true, 'aria-labelledby': 'mt-model-picker-title' },
        h(Modal.Header, { closeButton: true }, h(Modal.Title, { id: 'mt-model-picker-title' }, t('Choose model', '选择模型'))),
        h(Modal.Body, null,
          loading ? h('p', { role: 'status', className: 'mb-0' }, h('span', { className: 'spinner-border spinner-border-sm mr-2' }), t('Fetching models…', '正在获取模型列表…')) : null,
          error ? h(Alert, { variant: 'danger', role: 'status' }, error) : null,
          models?.length === 0 ? h('p', { role: 'status', className: 'mb-0' }, t('The service returned no models. You can still enter a model manually.', '服务未返回可用模型，仍可手动输入。')) : null,
          models?.length > 0 ? h(React.Fragment, null,
            h(Form.Group, { controlId: 'mt-model-choice' }, h(Form.Label, null, t('Available models', '可用模型')),
              h(Form.Control, { as: 'select', className: 'input-control', value: selected, onChange: e => setSelected(e.target.value) },
                h('option', { value: '', disabled: true }, t('Select a model', '请选择模型')),
                ...models.map(model => h('option', { key: model, value: model }, model)))),
            h('p', { className: 'text-muted small mb-0' }, t('Models are supplied by the service. Use Test connection after selecting one to verify translation support.', '模型列表由服务提供，选定后可用“测试连接”确认能否翻译。'))) : null),
        h(Modal.Footer, null,
          h(Button, { type: 'button', variant: 'secondary', disabled: loading || disabled, onClick: fetchModels }, t('Refresh models', '重新获取')),
          h(Button, { type: 'button', variant: 'secondary', onClick: close }, t('Cancel', '取消')),
          h(Button, { type: 'button', variant: 'primary', disabled: loading || disabled || !selected, onClick: () => { close(); onChange(selected); } }, t('Confirm', '确认')))));
  };
});
