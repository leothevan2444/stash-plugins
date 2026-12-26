(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createControls = factory;
})(globalThis, function createControls(context) {
  'use strict';
  const { api, React, h, store, rpc } = context;
  const { Link } = api.libraries.ReactRouterDOM;
  const { Button, ButtonGroup, Nav, Tab, Form, Badge, Alert, Modal } = api.libraries.Bootstrap;
  const { labelField } = context.helpers;
  const { Icon } = api.components;
  const icons = api.libraries.FontAwesomeSolid;
  const LibraryActions = context.helpers.createLibraryActions(context);
  const ModelSetting = context.helpers.createModelSetting(context);
  const ParameterSetting = context.helpers.createParameterSetting(context);
  const useAutoSync = context.helpers.createAutoSync(React, context.events);
  const useRevision = context.helpers.createRevisionHook(React, store);
  function useText() { const intl = api.libraries.Intl.useIntl(); return (en, zh) => intl.locale.startsWith('zh') ? zh : en; }
  function Busy({ busy, disabled, children, variant = 'secondary', size = 'sm', buttonRef, ...props }) {
    return h(Button, { type: 'button', ref: buttonRef, variant, size, disabled: busy || disabled, ...props },
      busy ? h('span', { className: 'spinner-border spinner-border-sm mr-2', role: 'status', 'aria-label': 'Loading' }) : null, children);
  }
  function useAction() {
    const [busy, setBusy] = React.useState(false), [message, setMessage] = React.useState(''), [saved, setSaved] = React.useState(false);
    async function run(fn, onError) { setBusy(true); setMessage(''); setSaved(false); try { const result = await fn(); if (result?.dispatch_error) setMessage(result.dispatch_error); else if (result?.saved) setSaved(true); return result; } catch (error) { if (onError) onError(error); else setMessage(error.message); return null; } finally { setBusy(false); } }
    return { busy, message, saved, run, clear: () => { setMessage(''); setSaved(false); } };
  }
  function ErrorNotice({ message, dismiss }) {
    const [hovered, setHovered] = React.useState(false), [focused, setFocused] = React.useState(false);
    const close = React.useRef(dismiss), countdown = React.useRef(null); close.current = dismiss;
    React.useEffect(() => { if (!message) { setHovered(false); setFocused(false); } }, [message]);
    React.useEffect(() => {
      if (countdown.current?.message !== message) countdown.current = { message, remaining: 20000 };
      if (!message || !dismiss || hovered || focused) return;
      const current = countdown.current, started = Date.now();
      const timer = setTimeout(() => close.current?.(), current.remaining);
      return () => { clearTimeout(timer); current.remaining = Math.max(0, current.remaining - (Date.now() - started)); };
    }, [message, !!dismiss, hovered, focused]);
    return message ? h(Alert, { role: 'alert', variant: 'danger', className: 'mt-message', dismissible: !!dismiss, onClose: dismiss,
      onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false), onFocusCapture: () => setFocused(true), onBlurCapture: e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); } }, message) : null;
  }
  const { TaskDialog, CleanupDialog, DeleteTranslationDialog } = context.helpers.createManagementDialogs({ ...context, ErrorNotice, useAutoSync });
  function TaskEventsBridge() {
    const { Apollo } = api.libraries, client = Apollo.useApolloClient();
    React.useEffect(() => {
      const disconnect = context.events.connect(client, Apollo.gql), release = context.recovery.start();
      return () => { release(); disconnect(); };
    }, [client]);
    return null;
  }
  function Toolbar() {
    useRevision(); const t = useText(), intl = api.libraries.Intl.useIntl();
    const location = api.libraries.ReactRouterDOM.useLocation();
    React.useEffect(() => { store.enterView(location.key || `${location.pathname}${location.search}`); context.recovery.request(); }, [location.key, location.pathname, location.search]);
    React.useEffect(() => { store.setUILocale(intl.locale); void store.ensure(); }, [intl.locale]);
    const pending = store.pendingFields();
    const label = t(`Display: ${store.state.show ? 'translation' : 'original'} (${store.target()}). Switch to ${store.state.show ? 'original' : 'translation'}.`, `当前显示：${store.state.show ? '译文' : '原文'}（${store.target()}）。点击切换为${store.state.show ? '原文' : '译文'}。`);
    return h('div', { className: 'mt-nav' },
      h(Button, { type: 'button', className: 'minimal d-flex align-items-center h-100 mt-toggle', 'aria-pressed': store.state.show, 'aria-label': label, title: store.state.error || (pending ? `${label} ${t(`${pending} fields are queued or translating.`, `${pending} 个字段正在排队或翻译。`)}` : label), 'aria-busy': !!pending || store.state.loading, onClick: () => store.setShow(!store.state.show) },
        h(Icon, { icon: icons.faLanguage }),
        h('span', { className: 'ml-1' }, t(store.state.show ? 'Translation' : 'Original', store.state.show ? '译文' : '原文'))));
  }

  const SceneActionContext = React.createContext(null);
  function SceneActionsProvider({ scene, tag = false, children }) {
    useRevision(); const action = useAction(), t = useText(), toast = api.hooks.useToast();
    const [deleteOpen, setDeleteOpen] = React.useState(false);
    React.useEffect(() => { action.clear(); setDeleteOpen(false); }, [scene.id]);
    React.useEffect(() => {
      if (!store.state.config) return;
      return store.watch(Symbol(), scene, tag ? ['name', 'description'] : ['title', 'details'], true);
    }, [tag, scene.id, scene.name, scene.description, scene.title, scene.details, store.state.generation, !!store.state.config]);
    const submit = () => action.run(async () => {
      const result = await rpc('translations.retranslate', { ...(tag ? { entity_type: 'tag' } : {}), ids: [scene.id], fields: tag ? store.tagFields() : [...store.fields(), ...store.tagFields()], target_locale: store.target() });
      store.markWork(result.pending_keys); store.invalidate(); return result;
    });
    const closeDelete = () => { if (!action.busy) { setDeleteOpen(false); action.clear(); } };
    return h(SceneActionContext.Provider, { value: { action, submit, configured: !!store.state.config, status: store.sceneStatus(scene, tag), auto: store.state.config?.auto_translate, deleteOpen, openDelete: () => { action.clear(); setDeleteOpen(true); } } },
      children,
      h(Modal, { show: deleteOpen, onHide: closeDelete, backdrop: action.busy ? 'static' : true, keyboard: !action.busy, centered: true, 'aria-labelledby': 'mt-delete-scene-title' },
        h(Modal.Header, { closeButton: !action.busy }, h(Modal.Title, { id: 'mt-delete-scene-title' }, tag ? t('Delete tag translations', '删除标签译文') : t('Delete scene translations', '删除影片译文'))),
        h(Modal.Body, null,
          h('p', null, tag ? t(`Delete this tag’s translations in ${store.target()} everywhere it appears?`, `删除此标签的 ${store.target()} 译文？所有引用该标签的位置都将恢复原文。`) : t(`Delete the cached title and details used for this scene in ${store.target()}? Original library metadata remains unchanged.`, `删除当前影片在 ${store.target()} 下使用的标题和简介译文？媒体库原始数据保持不变。`)),
          h(ErrorNotice, { message: action.message })),
        h(Modal.Footer, null,
          h(Button, { variant: 'secondary', disabled: action.busy, onClick: closeDelete }, t('Cancel', '取消')),
          h(Busy, { size: null, variant: 'primary', busy: action.busy, onClick: () => action.run(async () => {
            const result = await rpc('translations.delete_scene', { ...(tag ? { entity_type: 'tag' } : {}), id: String(scene.id), target_locale: store.target() });
            store.forgetScene(scene, tag); setDeleteOpen(false);
            toast.success(result.deleted ? (tag ? t('Tag translations deleted.', '标签译文已删除。') : t('Scene translations deleted.', '影片译文已删除。')) : t('No cached translations to delete.', '没有可删除的缓存译文。'));
            return result;
          }) }, t('Delete translations', '删除译文')))));

  }
  function SceneActions() {
    const t = useText(), { action, submit, configured, status, auto } = React.useContext(SceneActionContext);
    const hint = status.pending ? (status.running ? t('Translation is running.', '翻译正在执行。') : t('Translation is queued.', '翻译正在排队。')) : status.failed ? (auto ? t('Translation failed. Reopening this view can retry missing translations automatically, or click Translate to retry now.', '翻译失败。重新进入本页可按需重试缺失译文，也可点击翻译立即重试。') : t('Translation failed; click Translate to retry.', '翻译失败，点击翻译重试。')) : '';
    return h(Button, { type: 'button', variant: 'secondary', className: 'minimal mt-scene-translate', title: `${t('Translate', '翻译')}${hint ? `. ${hint}` : ''}`, 'aria-label': t('Translate', '翻译'), 'aria-busy': action.busy || !!status.pending, disabled: !configured || action.busy || !!status.pending, onClick: submit },
      h('span', { className: 'mt-scene-translate-icon', 'aria-hidden': true },
        h(Icon, { icon: icons.faLanguage }),
        action.busy || status.running ? h('span', { className: 'mt-scene-translate-state spinner-border', role: 'status' }) : status.pending ? h('span', { className: 'mt-scene-translate-state' }, h(Icon, { icon: icons.faClock })) : null));
  }
  function SceneMenuActions() {
    const t = useText(), { action, configured, openDelete } = React.useContext(SceneActionContext), { Dropdown } = api.libraries.Bootstrap;
    return h(React.Fragment, null,
      h(Dropdown.Divider),
      h(Dropdown.Item, { className: 'bg-secondary text-white', disabled: !configured || action.busy, onClick: openDelete }, t('Delete translations', '删除译文')));
  }
  function SceneFeedback() {
    const { action, deleteOpen } = React.useContext(SceneActionContext);
    if (deleteOpen) return null;
    return h(ErrorNotice, { message: action.message, dismiss: action.clear });
  }
  function BatchActions({ selectedIds, filter, tag = false }) {
    useRevision(); const t = useText(), action = useAction();
    const [preview, setPreview] = React.useState(null), [open, setOpen] = React.useState(false), [scope, setScope] = React.useState(false);
    const selecting = selectedIds.size > 0, selection = React.useRef(selectedIds), request = React.useRef(0), trigger = React.useRef(null);
    const close = () => { request.current++; setOpen(false); setPreview(null); };
    React.useEffect(() => { selection.current = selectedIds; close(); }, [selectedIds]);
    async function prepare() {
      const version = ++request.current; setScope(selecting); setOpen(true); setPreview(null);
      const payload = { ...(tag ? { entity_type: 'tag' } : {}), target_locale: store.target(), fields: tag ? store.tagFields() : [...store.fields(), ...store.tagFields()] };
      if (selecting) payload.ids = [...selectedIds];
      else payload.filter = { filter: filter.makeFindFilter(), [tag ? 'tag_filter' : 'scene_filter']: filter.makeFilter() };
      const result = await action.run(() => rpc('jobs.preview', payload));
      if (request.current === version && selection.current === selectedIds) setPreview(result);
    }
    if (tag && !store.tagFields().length) return null;
    const label = tag && selecting ? t('Translate selected tags', '翻译选中标签') : selecting ? t('Translate selected', '翻译选中影片') : t('Batch translate', '批量翻译');
    return h(React.Fragment, null,
      h(ButtonGroup, { className: 'mt-batch', tabIndex: -1 }, h(Button, { ref: trigger, type: 'button', variant: 'secondary', disabled: !store.state.config || action.busy, title: label, onClick: prepare }, h(Icon, { icon: icons.faLanguage, className: 'mr-2' }), label)),
      h(Modal, { show: open, onHide: close, restoreFocus: false, onExited: () => { const target = trigger.current?.disabled ? trigger.current.parentElement : trigger.current; target?.focus({ preventScroll: true }); }, backdrop: preview && action.busy ? 'static' : true, keyboard: !(preview && action.busy), 'aria-labelledby': 'mt-batch-title', centered: true },
        h(Modal.Header, { closeButton: !action.busy }, h(Modal.Title, { id: 'mt-batch-title' }, tag && scope ? t('Translate selected tags', '翻译选中标签') : scope ? t('Translate selected', '翻译选中影片') : t('Batch translate', '批量翻译'))),
        h(Modal.Body, null,
          !preview && action.busy ? h('p', { role: 'status', className: 'mb-0' }, h('span', { className: 'spinner-border spinner-border-sm mr-2' }), t('Preparing translation preview…', '正在准备翻译预览…')) : null,
          preview ? h('div', { className: 'mt-preview' },
            h('dl', { className: 'row mb-0' },
              h('dt', { className: 'col-sm-4' }, t('Scope', '范围')), h('dd', { className: 'col-sm-8' }, tag ? (scope ? t('Selected tags', '选中的标签') : t('All matching tags', '全部符合条件的标签')) : scope ? t('Selected scenes', '选中的影片') : t('All matching scenes, across every page', '当前结果中的全部影片（包含所有分页）')),
              h('dt', { className: 'col-sm-4' }, tag ? t('Tags','标签数量') : t('Scenes', '影片数量')), h('dd', { className: 'col-sm-8' }, tag ? preview.count : t(`${preview.count} scenes`, `${preview.count} 部影片`)),
              h('dt', { className: 'col-sm-4' }, t('Language', '翻译语言')), h('dd', { className: 'col-sm-8' }, preview.target_locale),
              h('dt', { className: 'col-sm-4' }, t('Fields', '翻译字段')), h('dd', { className: 'col-sm-8' }, preview.fields.map(field => labelField(field, t)).join(', '))),
            h('p', { className: 'text-muted small mb-0' }, t('The selected fields will be sent to the configured translation service.', '将向配置的翻译服务发送所选字段。'))) : null,
          h(ErrorNotice, { message: action.message })),
        h(Modal.Footer, null,
          h(Button, { variant: 'secondary', disabled: !!preview && action.busy, onClick: close }, t('Cancel', '取消')),
          h(Busy, { size: null, variant: 'primary', busy: !!preview && action.busy, disabled: !preview || preview.count === 0, onClick: () => action.run(async () => {
            const result = await rpc('jobs.submit', { plan_id: preview.plan_id });
            if (result.dispatch_error) setPreview(null); else close(); store.invalidate(); return result;
          }) }, t('Confirm translation', '确认翻译')))));
  }
  function EditGuard({ onChange, children }) {
    React.useLayoutEffect(() => { onChange(true); return () => onChange(false); }, [onChange]);
    return children;
  }
  function Settings({ active = true, hooksRow }) {
    const t = useText(), action = useAction();
    const [config, setConfig] = React.useState(null), [hasKey, setHasKey] = React.useState(false), [testing, setTesting] = React.useState(false);
    const [editing, setEditing] = React.useState(false), [syncError, setSyncError] = React.useState('');
    const toast = api.hooks.useToast();
    React.useEffect(() => { if (!active) { setSyncError(''); action.clear(); } }, [active]);
    const current = React.useRef(null), focusField = React.useRef(null);
    React.useEffect(() => {
      if (action.busy || !focusField.current) return;
      const field = focusField.current; focusField.current = null;
      if (active && document.activeElement === document.body) document.getElementById(`mt-setting-${field}`)?.querySelector('button')?.focus({ preventScroll: true });
    }, [action.busy, active]);
    useAutoSync({
      active: active || !config, blocked: editing || action.busy, scope: 'settings', listen: false,
      load: () => rpc('settings.get'),
      apply: result => {
        current.current = result.config; setConfig(result.config); setHasKey(result.key_configured); store.configure(result.config); setSyncError('');
      },
      onError: error => setSyncError(error.message),
    });
    async function commit(patch, key) {
      const previous = current.current, next = { ...previous, ...patch };
      current.current = next; setConfig(next);
      try {
        const payload = { config: next }; if (key !== undefined) payload.api_key = key;
        const result = await rpc('settings.update', payload);
        current.current = result.config; setConfig(result.config); setHasKey(result.key_configured); store.configure(result.config);
        return { saved: true };
      } catch (error) { current.current = previous; setConfig(previous); throw error; }
    }
    const update = (field, value, onError) => action.run(() => commit({ [field]: value }), onError);
    function row(field, label, help, options = {}) {
      const id = `mt-setting-${field}`, value = ['translate_on_create', 'translate_tags_on_create'].includes(field) ? !!config[field] : config[field], numeric = typeof value === 'number';
      const multiline = field === 'custom_prompt';
      if (typeof value === 'boolean') {
        return h(api.components.Setting, { key: field, id, heading: label, subHeading: help },
          h(Form.Switch, { id: `${id}-input`, role: 'switch', 'aria-label': label, checked: value, disabled: action.busy, onChange: e => update(field, e.target.checked) }));
      }
      return h(api.components.ModalSetting, {
        key: field, id, heading: label, subHeading: help, value, disabled: action.busy,
        onChange: next => { focusField.current = field; return update(field, next); },
        renderValue: text => field === 'custom_prompt' && text ? h('span', { className: 'mt-prompt-preview' }, text) : h('span', null, text || (numeric ? 0 : t('Not configured', '未配置'))),
        validateChange: next => {
          if (numeric && (!Number.isInteger(next) || next < options.min || next > options.max)) throw new Error(t(`Enter an integer from ${options.min} to ${options.max}.`, `请输入 ${options.min}–${options.max} 之间的整数。`));
        },
        renderField: (draft, setDraft, error) => h(EditGuard, { onChange: setEditing }, h(React.Fragment, null,
          h(Form.Control, { className: 'text-input', 'aria-label': label, as: multiline ? 'textarea' : 'input', rows: multiline ? 6 : undefined,
            type: numeric ? 'number' : 'text', value: draft ?? '', ...options, isInvalid: !!error,
            onWheel: numeric ? event => event.stopPropagation() : undefined,
            onChange: event => setDraft(numeric ? Number(event.target.value) : event.target.value) }),
          error ? h(Form.Control.Feedback, { type: 'invalid' }, error) : null)),
      });
    }
    function group(title, ...children) { return h('fieldset', { className: 'mt-setting-section' }, h('legend', { className: 'content h5 mb-0' }, title), ...children); }
    return h('section', { className: 'mt-settings' },
      config ? h(React.Fragment, null,
        group(t('Display and translation', '显示与翻译'),
          h(api.components.Setting, { id: 'mt-setting-language', heading: t('Translation language', '翻译语言'), subHeading: t('Follow Stash’s interface language or select a translation target.', '跟随 Stash 界面语言，或选择翻译目标语言。') },
            h(Form.Control, { as: 'select', className: 'input-control', 'aria-label': t('Translation language', '翻译语言'), value: config.language, disabled: action.busy, onChange: e => update('language', e.target.value) },
              h('option', { value: 'interface' }, t('Follow interface language', '跟随界面语言')),
              ...context.helpers.languages.map(([value, label]) => h('option', { key: value, value }, label)))),
          h(api.components.Setting, { id: 'mt-setting-scene-label', heading: t('Scene labels in management', '管理页影片显示方式'), subHeading: t('Use scene ID, studio code or original title in task details and translations. Missing labels fall back to scene ID.', '在任务详情和译文中显示影片 ID、工作室代码或原始标题。内容缺失时回退为影片 ID。') },
            h(Form.Control, { as: 'select', className: 'input-control', 'aria-label': t('Scene labels in management', '管理页影片显示方式'), value: config.scene_label || 'id', disabled: action.busy, onChange: e => update('scene_label', e.target.value) },
              ...[['id', t('Scene ID', '影片 ID')], ['code', t('Studio code', '工作室代码')], ['title', t('Title', '标题')]].map(([value, label]) => h('option', { key: value, value }, label)))),
          h(api.components.Setting, { id: 'mt-setting-fields', heading: t('Scene translation fields', '影片翻译字段'), subHeading: t('Used for on-demand, batch and scene translation. Select at least one field.', '用于按需翻译、批量翻译和影片详情翻译，至少选择一项。') },
            h('div', { className: 'mt-field-checks' }, ...[['title', t('Title', '标题')], ['details', t('Details', '简介')]].map(([field, label]) =>
              h(Form.Check, { key: field, id: `mt-field-${field}`, type: 'checkbox', label, checked: config.fields.includes(field), disabled: action.busy || (config.fields.length === 1 && config.fields.includes(field)), onChange: event => update('fields', ['title', 'details'].filter(value => value === field ? event.target.checked : config.fields.includes(value))) })))),
          h(api.components.Setting, { id: 'mt-setting-tag-fields', heading: t('Tag translation fields', '标签翻译字段'), subHeading: t('Translating scenes also fills in missing translations for shared tags. Clear both fields to disable tag translation.', '翻译影片时也会补全关联标签的译文，结果全库共享。取消全部勾选可关闭标签翻译。') },
            h('div', { className: 'mt-field-checks' }, ...[['name', t('Name', '名称')], ['description', t('Description', '简介')]].map(([field, label]) =>
              h(Form.Check, { key: field, id: `mt-field-${field}`, type: 'checkbox', label, checked: !!config.tag_fields?.includes(field), disabled: action.busy,
                onChange: event => update('tag_fields', ['name', 'description'].filter(value => value === field ? event.target.checked : config.tag_fields?.includes(value))) })))),
          row('translate_on_create', t('Translate newly added scenes', '自动翻译新入库影片'), t('Send the selected fields of new scenes to the configured service. Existing scenes are unaffected.', '新影片入库时，将所选字段发送至翻译服务。不会处理已有影片。')),
          row('translate_tags_on_create', t('Translate newly created tags', '自动翻译新建标签'), t('Translate selected tag fields when a tag is created. Select tag fields above to enable processing.', '新建标签时翻译上方勾选的标签字段。未选择字段时不会提交。')),
          hooksRow,
          row('auto_translate', t('Translate visible metadata on demand', '浏览时按需翻译'), t('Translate selected visible fields without a valid translation, including earlier failures, in either display mode.', '为可见内容中没有有效译文的所选字段按需翻译，包含历史失败字段，不受原文／译文显示影响。'))),
        group(t('Translation service', '翻译服务'),
          row('base_url', t('API base URL', 'API 基础地址'), t('OpenAI-compatible endpoint accessible from the Stash server.', '填写 Stash 服务器可以访问的 OpenAI 兼容服务地址。'), { placeholder: 'http://host:port/v1' }),
          h(ModelSetting, { onEditing: setEditing, value: config.model, baseURL: config.base_url, disabled: action.busy, onChange: value => { focusField.current = 'model'; return update('model', value); } }),
          h(api.components.ModalSetting, {
            id: 'mt-setting-api-key', heading: t('API key', 'API Key'), disabled: action.busy, value: '',
            subHeading: t('Enter a replacement key; confirm a blank value to remove it.', '输入新密钥；确认空值会清除密钥。'),
            renderValue: () => h('span', null, t(hasKey ? 'Configured' : 'Not configured', hasKey ? '已配置' : '未配置')),
            onChange: key => { focusField.current = 'api-key'; return action.run(() => commit({}, key)); },
            renderField: (draft, setDraft) => h(EditGuard, { onChange: setEditing }, h(Form.Control, { type: 'password', className: 'text-input', 'aria-label': t('Replace API key (blank removes it)', '替换 API Key（留空可删除）'), value: draft, autoComplete: 'new-password', onChange: event => setDraft(event.target.value) })),
          }),
          h(ParameterSetting, { onEditing: setEditing, value: config.request_parameters, disabled: action.busy, onChange: (value, onError) => { focusField.current = 'request_parameters'; return update('request_parameters', value, onError); } }),
          h(api.components.Setting, { id: 'mt-setting-connection', heading: t('Connection test', '连接测试') },
            h(Busy, { size: null, busy: testing, disabled: action.busy, variant: 'primary', onClick: () => action.run(async () => {
              setTesting(true);
              try { await rpc('settings.test'); toast.success(t('Connection test passed.', '连接测试通过。')); }
              catch (error) { toast.error(error); }
              finally { setTesting(false); }
            }) }, t('Test connection', '测试连接')))),
        group(t('Execution', '执行参数'),
          row('timeout', t('Timeout (seconds)', '超时（秒）'), t('Maximum duration of each model request (5–300 seconds).', '单次模型请求的最长等待时间（5–300 秒）。'), { min: 5, max: 300, step: 1 }),
          row('concurrency', t('Concurrency', '并发数'), t('Simultaneous requests within a Stash task (1–8).', '单个 Stash 任务内同时执行的请求数（1–8）。'), { min: 1, max: 8, step: 1 }),
          row('max_retries', t('Maximum retries', '最大重试次数'), t('Additional attempts after a transient failure (0–5).', '临时错误发生后的额外尝试次数（0–5）。'), { min: 0, max: 5, step: 1 }),
          row('custom_prompt', t('Additional translation requirements', '附加翻译要求'), t('Optional style guidance; fidelity and output rules still apply. Edit to view the full text.', '可选的翻译风格要求；仍遵守内容保真与输出规则。点击编辑可查看完整内容。'))),
        h('p', { className: 'content text-muted small mb-0' }, t('Translation sends selected metadata to the configured service, never media files, paths or fingerprints. Retrying an interrupted request may incur duplicate charges.', '翻译会向配置的服务发送所选字段，不发送媒体文件、路径或指纹。中断后的重试可能重复计费。'))) : null,
      syncError ? h('div', { className: 'mt-feedback' }, h(ErrorNotice, { message: syncError, dismiss: () => setSyncError('') })) : null,
      action.message ? h('div', { className: 'mt-feedback' }, h(ErrorNotice, { message: action.message, dismiss: action.clear })) : null,
      active && ((action.busy && !testing) || action.saved) ? h('div', { className: `loading-indicator${action.busy ? '' : ' success'}`, role: 'status' },
        action.busy ? h('span', { className: 'spinner-border' }) : h(Icon, { icon: icons.faCheckCircle, className: 'fa-fw' }),
        h('span', { className: 'sr-only' }, action.busy ? t('Saving settings', '正在保存设置') : t('Settings saved.', '设置已保存。'))) : null);
  }
  function Manager({hooksRow}) {
    const t = useText(), action = useAction();
    const [jobs, setJobs] = React.useState([]), [translations, setTranslations] = React.useState([]), [pendingJobs, setPendingJobs] = React.useState(0);
    const panel = React.useRef(null);
    const [detailsJob, setDetailsJob] = React.useState(null), [cleanupOpen, setCleanupOpen] = React.useState(false), [deleteEntry, setDeleteEntry] = React.useState(null), [tab, setTab] = React.useState('jobs');
    const [operationError, setOperationError] = React.useState(null), operationVersion = React.useRef(0);
    const [recoveryPaused, setRecoveryPaused] = React.useState(false);
    const [loaded, setLoaded] = React.useState(false), [syncError, setSyncError] = React.useState('');
    React.useLayoutEffect(() => { if (panel.current) panel.current.scrollTop = 0; }, [tab]);
    const [page, setPage] = React.useState(1), [totals, setTotals] = React.useState({ jobs: 0, translations: 0 });
    const [filters, setFilters] = React.useState({ query: '', entity_id: '', entity_type: '', target_locale: '' }), [activeFilters, setActiveFilters] = React.useState({});
    const pendingCount = result => result.pending_jobs ?? result.items.filter(job => job.pending > 0 && job.state !== 'cancelled').length;
    const view = React.useRef(null); view.current = { tab, filters: activeFilters };
    async function refresh(nextPage = page, scope = activeFilters) {
      const requestedTab = tab;
      const [j, tr] = await Promise.all([rpc('jobs.list', { page: nextPage, page_size: 50 }), rpc('translations.list', { ...scope, page: nextPage, page_size: 50 })]);
      if (requestedTab === view.current.tab && JSON.stringify(scope) === JSON.stringify(view.current.filters)) {
        setRecoveryPaused(!!j.recovery_paused); setLoaded(true); setJobs(j.items); setPendingJobs(pendingCount(j)); setTranslations(tr.items); setTotals({ jobs: j.total, translations: tr.total }); setPage(nextPage); setSyncError('');
      }
      return j.items;
    }
    const syncLists = useAutoSync({
      active: tab !== 'settings', blocked: action.busy || cleanupOpen || !!deleteEntry,
      scope: `${tab}:${page}:${JSON.stringify(activeFilters)}`,
      load: () => Promise.all([rpc('jobs.list', { page, page_size: 50 }), rpc('translations.list', { ...activeFilters, page, page_size: 50 })]),
      apply: ([j, tr]) => {
        const finished = pendingCount(j) < pendingJobs || jobs.some(job => job.pending > 0 && j.items.some(next => next.id === job.id && next.pending === 0));
        setRecoveryPaused(!!j.recovery_paused); setLoaded(true); setJobs(j.items); setPendingJobs(pendingCount(j)); setTranslations(tr.items); setTotals({ jobs: j.total, translations: tr.total }); setSyncError('');
        if (finished) store.invalidate();
      },
      onError: error => setSyncError({ tab, message: error.message }),
    });
    const run = (key, fn) => {
      const origin = tab, version = ++operationVersion.current; setOperationError(null);
      return action.run(fn, error => { if (view.current.tab === origin && version === operationVersion.current) setOperationError({ tab: origin, key, message: error.message }); });
    };
    const operate = (key, fn) => run(key, async () => {
      const result = await fn(); store.invalidate(); await refresh();
      if (result?.dispatch_error) throw new Error(result.dispatch_error);
      return result;
    });
    const operationNotice = key => h(ErrorNotice, { message: operationError?.tab === tab && operationError.key === key ? operationError.message : '', dismiss: () => setOperationError(null) });
    const translationKey = entry => JSON.stringify(entry.key);
    const sceneTooltip = (ref, id) => `${t('Scene ID', '影片 ID')}: ${ref?.id || id}\n${t('Studio code', '工作室代码')}: ${ref?.code || t('Not set', '未填写')}\n${t('Title', '标题')}: ${ref?.title || t('Not set', '未填写')}`;
    const identity = (entry, key = entry.key || entry) => key.entity_type === 'tag'
      ? h(Link, { to: `/tags/${key.entity_id}`, title: `ID: ${key.entity_id}`, className: 'mt-scene-link' }, entry.tag_name || `${t('Tag', '标签')} #${key.entity_id}`)
      : h(Link, { to: `/scenes/${key.entity_id}`, className: 'mt-scene-link', title: sceneTooltip(entry.scene_ref, key.entity_id) }, entry.scene_label || key.entity_id);
    const fieldName = field => labelField(field, t);
    function status(value) {
      const states = {
        preparing: [t('Preparing', '准备中'), 'info'],
        queued: [t('Queued', '排队中'), 'secondary'], running: [t('Running', '执行中'), 'info'],
        succeeded: [t('Completed', '已完成'), 'success'], failed: [t('Failed', '失败'), 'danger'],
        cancelled: [t('Cancelled', '已取消'), 'secondary'], stale: [t('Source changed', '原文已变更'), 'warning'],
      };
      const [label, variant] = states[value] || [value, 'secondary'];
      return h(Badge, { variant }, label);
    }
    function empty(message, help) {
      return h('div', { className: 'mt-empty text-muted', role: 'status' }, h('p', { className: 'mb-1' }, message), h('small', null, help));
    }
    function table(headers, rows, className) {
      return h('div', { className: 'table-responsive' }, h('table', { className: `table table-sm mt-table ${className || ''}` },
        h('thead', null, h('tr', null, ...headers.map(label => h('th', { key: label, scope: 'col' }, label)))), h('tbody', null, ...rows)));
    }
    return h(Tab.Container, { id: 'mt-translator-tabs', activeKey: tab }, h('section', { className: 'mt-page', 'aria-label': 'Metadata Translator' },
      h('div', { className: 'mt-manager-nav' },
        h(Nav, { variant: 'tabs', activeKey: tab, role: 'tablist', 'aria-label': t('Metadata Translator sections', 'Metadata Translator 分页'), onSelect: value => {
          operationVersion.current++; setTab(value); setDetailsJob(null); setCleanupOpen(false); setDeleteEntry(null); setOperationError(null); setSyncError(''); setPage(1);
        } }, ...[['jobs', t('Tasks', '任务')], ['translations', t('Translations', '译文')], ['settings', t('Settings', '设置')]].map(([value, label]) =>
          h(Nav.Item, { key: value }, h(Nav.Link, { as: 'button', type: 'button', eventKey: value, id: `mt-tab-${value}`, role: 'tab', 'aria-selected': tab === value, 'aria-controls': 'mt-manager-panel' }, label))))),
      h('div', { ref: panel, id: 'mt-manager-panel', className: 'mt-manager-panel', role: 'tabpanel', 'aria-labelledby': `mt-tab-${tab}`, tabIndex: 0 },
        tab !== 'settings' && (syncError?.tab === tab || (operationError?.tab === tab && operationError.key === 'list')) ? h('div', { className: 'mt-feedback' }, h(ErrorNotice, { message: syncError?.tab === tab ? syncError.message : '', dismiss: () => setSyncError('') }), operationNotice('list')) : null,
        h('div', { hidden: tab !== 'settings' }, h(Settings, { active: tab === 'settings', hooksRow })),
        tab === 'jobs' ? h('div', { className: 'content mt-manager-content' },
          recoveryPaused ? h(Alert, { variant: 'warning', role: 'alert' }, t('Automatic recovery paused after repeated worker interruptions. Check Stash logs, then use Resume translation queue in Settings → Tasks.', '后台任务多次异常中断，自动恢复已暂停。请检查 Stash 日志，然后到设置 → 任务点击“恢复翻译队列”。')) : null,
          jobs.length ? table([t('Task ID', '任务 ID'), t('Status', '状态'), t('Language', '语言'), t('Fields', '字段'), t('Created', '创建时间'), t('Actions', '操作')], jobs.map(job => h('tr', { key: job.id, className: 'mt-job' },
            h('td', null, job.library ? h('div', { className: 'small' }, t('Complete library translations', '补全媒体库译文')) : null, h('code', { className: 'mt-task-id', title: job.id }, job.id)),
            h('td', null, status(job.state)), h('td', null, job.target_locale),
            h('td', null, job.state === 'preparing' && job.library ? h('div', { className: 'small text-muted' }, t(`Queueing items: ${job.library.enqueued_scenes}/${job.library.total_scenes}`, `入队项目：${job.library.enqueued_scenes}/${job.library.total_scenes}`)) : null, job.library?.error ? h('div', { className: 'small text-danger' }, job.library.error) : null, h('span', null, `${job.done}/${job.total}`), job.failed > 0 ? h('div', { className: 'text-danger small' }, t(`${job.failed} failed`, `${job.failed} 项失败`)) : null),
            h('td', { className: 'small' }, new Date(job.created).toLocaleString()),
            h('td', null, h('div', { className: 'mt-actions' },
              h(Busy, { busy: action.busy, onClick: () => setDetailsJob(job) }, t('Details', '详情')),
              (job.pending > 0 || job.state === 'preparing') && job.state !== 'cancelled' ? h(Busy, { busy: action.busy, onClick: () => operate(job.id, () => rpc('jobs.cancel', { id: job.id })) }, t('Cancel task', '取消任务')) : null,
              job.failed > 0 || (job.state === 'cancelled' && job.total > 0) ? h(Busy, { busy: action.busy, onClick: () => operate(job.id, () => rpc('jobs.retry', { id: job.id })) }, t('Retry failed fields', '重试失败字段')) : null), operationNotice(job.id)))))
            : loaded ? empty(t('No translation tasks yet.', '暂无翻译任务。'), t('Translate from scene details or select scenes to create a batch.', '可在影片详情中翻译，或选择影片进行批量翻译。')) : null,
        ) : null,
        tab === 'translations' ? h('div', { className: 'content mt-manager-content' },
          h(Form, { className: 'mt-search', onSubmit: event => { event.preventDefault(); setActiveFilters(filters); void run('list', () => refresh(1, filters)); } },
            h(Form.Group, { controlId: 'mt-filter-type' }, h(Form.Label, null, t('Type','类型')),
              h(Form.Control, { as: 'select', size: 'sm', value: filters.entity_type, onChange: e => setFilters({ ...filters, entity_type: e.target.value }) },
                h('option', { value: '' }, t('All','全部')), h('option', { value: 'scene' }, t('Scenes','影片')), h('option', { value: 'tag' }, t('Tags','标签')))),
            ...[['query', t('Search text', '搜索原文或译文')], ['entity_id', t('Object ID', '对象 ID')], ['target_locale', t('Language', '语言')]].map(([field, label]) =>
              h(Form.Group, { key: field, controlId: `mt-filter-${field}` }, h(Form.Label, null, label), h(Form.Control, { size: 'sm', value: filters[field], onChange: event => setFilters(current => ({ ...current, [field]: event.target.value })) }))),
            h(Busy, { type: 'submit', variant: 'primary', busy: action.busy }, h(Icon, { icon: icons.faSearch }), t('Search translations', '搜索译文'))),
          h('p', { className: 'text-muted small' }, t('Translations are cached separately from your library. Deletion clears the cache; on-demand mode may generate it again on a later visit.', '译文缓存独立于媒体库保存。删除会清理缓存；后续浏览时按需翻译可能重新生成。')),
          translations.length ? h('div', { className: 'mt-translations' }, ...translations.map(entry => h('article', { className: 'mt-translation', key: `${entry.key.entity_id}:${entry.key.field}:${entry.key.source_hash}:${entry.key.target_locale}` },
            h('div', { className: 'mt-section-heading' },
              h('div', { className: 'mt-entry-heading' }, identity(entry), h('span', { className: 'text-muted' }, fieldName(entry.key.field)), h(Badge, { variant: 'secondary' }, entry.key.target_locale)),
              entry.updated ? h('small', { className: 'text-muted' }, new Date(entry.updated).toLocaleString()) : null),
            h('details', { className: 'mt-original' }, h('summary', { className: 'text-muted small' }, t('Original', '原文')), h('p', { className: 'mt-pre mt-2' }, entry.original)),
            h('p', { className: 'mt-pre mb-2' }, entry.unchanged ? entry.original : entry.text),
            h('div', { className: 'mt-actions' },
              h(Busy, { busy: action.busy, onClick: () => operate(translationKey(entry), () => rpc('translations.retranslate', { entity_type: entry.key.entity_type, ids: [entry.key.entity_id], fields: [entry.key.field], target_locale: entry.key.target_locale })) }, t('Retranslate', '重新翻译')),
              h(Busy, { variant: 'secondary', busy: action.busy, onClick: () => setDeleteEntry(entry) }, t('Delete translation', '删除译文'))), operationNotice(translationKey(entry)))))
            : loaded ? empty(t('No matching translations.', '暂无匹配的译文。'), t('Create translations or adjust the search filters.', '可先翻译影片，或调整搜索条件。')) : null,
          ) : null),
      h(TaskDialog, { key: detailsJob?.id || 'closed', job: detailsJob ? jobs.find(job => job.id === detailsJob.id) || detailsJob : null, onHide: () => setDetailsJob(null),
        renderFields: items => table([t('Object', '对象'), t('Field', '字段'), t('Status', '状态'), t('Attempts', '尝试次数'), t('Error', '错误')], items.map((item, index) => h('tr', { key: index },
          h('td', null, identity(item)), h('td', null, fieldName(item.field)), h('td', null, status(item.state)),
          h('td', null, item.attempts), h('td', { className: 'small mt-error' }, item.error || '—')))),
      }),
      h(CleanupDialog, { open: cleanupOpen, onHide: () => setCleanupOpen(false), onComplete: () => { store.invalidate(); syncLists(); } }),
      h(DeleteTranslationDialog, { entry: deleteEntry, onHide: () => setDeleteEntry(null),
        renderIdentity: entry => h('p', null, identity(entry), ` · ${fieldName(entry.key.field)} · ${entry.key.target_locale}`),
        onDeleted: entry => { setTranslations(current => current.filter(item => translationKey(item) !== translationKey(entry))); setTotals(current => ({ ...current, translations: Math.max(0, current.translations - 1) })); store.invalidate(); syncLists(); },
        onExited: () => { if (document.activeElement === document.body) document.getElementById('mt-filter-query')?.focus({ preventScroll: true }); },
      }),
      h('nav', { className: 'content mt-pagination', style: { visibility: tab === 'settings' ? 'hidden' : undefined }, 'aria-hidden': tab === 'settings', 'aria-label': t('Translation pagination', '译文分页') },
        h('span', { className: 'text-muted small' }, t(`Page ${page} · ${totals[tab] ?? 0} entries`, `第 ${page} 页 · 共 ${totals[tab] ?? 0} 项`)),
        h('div', { className: 'mt-actions' },
          tab === 'jobs' ? h(LibraryActions, { onSubmitted: () => syncLists() }) : null,
          tab === 'translations' ? h(Busy, { busy: action.busy, onClick: () => setCleanupOpen(true) }, t('Preview stale/orphan cleanup', '预览失效／孤立译文清理')) : null,
          h(Busy, { busy: action.busy, disabled: tab === 'settings' || page <= 1, onClick: () => run('list', () => refresh(page - 1)) }, t('Previous page', '上一页')),
          h(Busy, { busy: action.busy, disabled: tab === 'settings' || page * 50 >= (totals[tab] ?? 0), onClick: () => run('list', () => refresh(page + 1)) }, t('Next page', '下一页'))))));
  }
  function RecoveryTaskSetting({ element }) {
    const t = useText(), label = t('Resume translation queue', '恢复翻译队列');
    return React.cloneElement(element, {
      heading: label,
      subHeading: t('Submitted translations normally continue automatically. If progress stops, resume unfinished work here. After repeated interruptions, check Stash logs first. Completed translations are kept; failed fields can be retried from task history.', '已提交的翻译通常会自动继续。若进度停止，可在此恢复未完成的工作；多次中断时，请先检查 Stash 日志。已完成的译文会保留，失败项可在任务历史中重试。'),
      children: React.Children.map(element.props.children, child => React.isValidElement(child) ? React.cloneElement(child, null, label) : child),
    });
  }
  return { SceneActionContext, Toolbar, TaskEventsBridge, LibraryActions, RecoveryTaskSetting, Settings, Manager, SceneActions, SceneActionsProvider, SceneMenuActions, SceneFeedback, BatchActions };
});
