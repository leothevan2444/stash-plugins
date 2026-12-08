(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MetadataTranslator.createParameterSetting = factory;
})(globalThis, function createParameterSetting(context) {
  'use strict';
  const { api, React, h, helpers } = context;
  const { Button, Modal } = api.libraries.Bootstrap;
  const { Icon } = api.components, icons = api.libraries.FontAwesomeSolid;
  const container = node => node.type === 'object' || node.type === 'array';
  const typeIcons = { object: icons.faCube, array: icons.faCubes, string: icons.faFont, number: icons.faHashtag, boolean: icons.faToggleOn, null: icons.faBan };
  function InlineText({ value, onChange, readOnly, ...props }) {
    const element = React.useRef(null);
    React.useLayoutEffect(() => { if (element.current && element.current.textContent !== value) element.current.textContent = value; }, [value]);
    return h('span', { ...props, ref: element, role: 'textbox', tabIndex: readOnly ? undefined : 0, 'aria-readonly': !!readOnly,
      contentEditable: !readOnly, suppressContentEditableWarning: true, spellCheck: false, className: 'mt-parameter-inline',
      onInput: event => onChange?.(event.currentTarget.textContent),
      onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } },
      onBeforeInput: event => { if (event.nativeEvent?.inputType === 'insertParagraph' || event.nativeEvent?.inputType === 'insertLineBreak') event.preventDefault(); },
      onDrop: event => event.preventDefault(),
      onPaste: event => {
        event.preventDefault(); if (readOnly) return;
        const selection = window.getSelection();
        if (!selection?.rangeCount || !event.currentTarget.contains(selection.anchorNode) || !event.currentTarget.contains(selection.focusNode)) return;
        const text = document.createTextNode(event.clipboardData.getData('text/plain').replace(/[\r\n]+/g, ' '));
        const range = selection.getRangeAt(0); range.deleteContents(); range.insertNode(text); range.setStartAfter(text); range.collapse(true);
        selection.removeAllRanges(); selection.addRange(range); onChange(event.currentTarget.textContent);
      },
    });
  }
  function replace(root, id, change) {
    if (root.id === id) return change(root);
    return { ...root, children: root.children.map(child => replace(child, id, change)) };
  }
  return function ParameterSetting({ value, disabled, onChange, onEditing }) {
    const intl = api.libraries.Intl.useIntl(), t = (en, zh) => intl.locale.startsWith('zh') ? zh : en;
    const label = t('Additional request parameters', '附加请求参数'), toast = api.hooks.useToast();
    const [open, setOpen] = React.useState(false), [root, setRoot] = React.useState(null), [saving, setSaving] = React.useState(false), [discardOpen, setDiscardOpen] = React.useState(false);
    const trigger = React.useRef(null), sequence = React.useRef(0), focusTarget = React.useRef(null), pending = React.useRef(false), baseline = React.useRef(''), returnFocus = React.useRef(null), continueButton = React.useRef(null);
    React.useLayoutEffect(() => { onEditing?.(open); return () => onEditing?.(false); }, [open, onEditing]);
    React.useEffect(() => { if (focusTarget.current) { document.getElementById(focusTarget.current)?.focus(); focusTarget.current = null; } }, [root]);
    const identify = node => ({ ...node, id: ++sequence.current, expanded: true, children: node.children.map(identify) });
    const dirty = root && helpers.parameterDraftSnapshot(root) !== baseline.current;
    function close() {
      if (pending.current || discardOpen) return;
      if (dirty) { returnFocus.current = document.activeElement; setDiscardOpen(true); }
      else setOpen(false);
    }
    function edit() {
      let next;
      try { next = identify(helpers.parameterTree(value, t)); }
      catch (e) { next = identify(helpers.parameterTree('')); toast.error(e); }
      baseline.current = helpers.parameterDraftSnapshot(next);
      setRoot(next); setDiscardOpen(false); setOpen(true);
    }
    function update(id, patch) { setRoot(current => replace(current, id, node => ({ ...node, ...patch }))); }
    function add(parent) {
      const child = identify({ key: parent.type === 'array' ? String(parent.children.length) : '', type: 'string', value: '', children: [] });
      focusTarget.current = `mt-parameter-${parent.type === 'array' ? 'value' : 'key'}-${child.id}`;
      setRoot(current => replace(current, parent.id, node => ({ ...node, expanded: true, children: [...node.children, child] })));
    }
    function remove(parent, node, index) {
      const neighbor = parent.children[index + 1] || parent.children[index - 1];
      focusTarget.current = neighbor ? `mt-parameter-${parent.type === 'array' ? 'type' : 'key'}-${neighbor.id}` : `mt-parameter-add-${parent.id}`;
      setRoot(current => replace(current, parent.id, item => ({ ...item, children: item.children.filter(child => child.id !== node.id) })));
    }
    function changeType(node, type) {
      let next = node.value;
      if (type === 'boolean' && next !== 'true' && next !== 'false') next = 'false';
      if (type === 'null') next = 'null';
      if (type === 'number' && !next) next = '0';
      update(node.id, { type, value: next, expanded: true });
    }
    async function confirm() {
      if (pending.current) return;
      let raw;
      try { raw = helpers.serializeParameterTree(root, t); }
      catch (e) {
        toast.error(e);
        // Reveal invalid descendants without discarding their draft values.
        const expand = node => ({ ...node, expanded: true, children: node.children.map(expand) });
        setRoot(current => expand(current));
        if (e.nodeID) focusTarget.current = `mt-parameter-${e.field || 'value'}-${e.nodeID}`;
        return;
      }
      pending.current = true; setSaving(true);
      try { const result = await onChange(raw, error => toast.error(error)); if (result?.saved) setOpen(false); }
      catch (e) { toast.error(e); }
      finally { pending.current = false; setSaving(false); }
    }
    const types = [['object', t('Object', '对象')], ['array', t('Array', '数组')], ['string', t('String', '字符串')], ['number', t('Number', '数字')], ['boolean', t('Boolean', '布尔值')], ['null', 'Null']];
    function renderNode(node, parent = null, index = 0, path = [], depth = 0) {
      const isRoot = !parent, nested = container(node), arrayItem = parent?.type === 'array';
      const position = [...path, index + 1], name = isRoot ? t('Root object', '根对象') : t(`Parameter ${position.join('.')}`, `参数 ${position.join('.')}`);
      const actionName = isRoot ? t('root object', '根对象') : t(`parameter ${position.join('.')}`, `参数 ${position.join('.')}`);
      const count = t(`${node.children.length} item${node.children.length === 1 ? '' : 's'}`, `${node.children.length} 项`);
      return h(React.Fragment, { key: node.id },
        h('tr', { className: 'mt-parameter-row', 'aria-label': name, style: { '--mt-parameter-depth': depth } },
          h('td', { className: 'mt-parameter-key' }, h('div', { className: 'mt-parameter-key-content' },
            nested ? h(Button, { type: 'button', variant: 'link', className: 'mt-parameter-toggle', 'aria-expanded': node.expanded, 'aria-label': `${node.expanded ? t('Collapse', '折叠') : t('Expand', '展开')} ${actionName}`, disabled: saving, onClick: () => update(node.id, { expanded: !node.expanded }) }, h(Icon, { icon: node.expanded ? icons.faChevronDown : icons.faChevronRight })) : h('span', { className: 'mt-parameter-toggle-space' }),
            h('span', { className: 'mt-parameter-type-icon', 'data-type': node.type, title: types.find(([type]) => type === node.type)?.[1], 'aria-hidden': true }, h(Icon, { icon: typeIcons[node.type] })),
            h(InlineText, { id: `mt-parameter-key-${node.id}`, 'aria-label': 'Key', value: isRoot ? 'Object' : arrayItem ? `Item[${index}]` : node.key, readOnly: saving || isRoot || arrayItem, onChange: key => update(node.id, { key }) }))),
          h('td', { className: 'mt-parameter-type' }, h('select', { id: `mt-parameter-type-${node.id}`, 'aria-label': 'Type', className: 'input-control mt-parameter-select', value: node.type, disabled: saving || isRoot, onChange: e => changeType(node, e.target.value) }, ...types.map(([type, text]) => h('option', { key: type, value: type }, text)))),
          h('td', { className: 'mt-parameter-value' }, nested || node.type === 'null' ?
            h('span', { id: `mt-parameter-value-${node.id}`, className: 'mt-parameter-static text-muted', 'aria-label': 'Value', 'aria-readonly': true }, nested ? count : 'null') : node.type === 'boolean' ?
              h('select', { id: `mt-parameter-value-${node.id}`, 'aria-label': 'Value', className: 'input-control mt-parameter-select', disabled: saving, value: node.value, onChange: e => update(node.id, { value: e.target.value }) }, h('option', { value: 'true' }, 'true'), h('option', { value: 'false' }, 'false')) :
              h(InlineText, { id: `mt-parameter-value-${node.id}`, 'aria-label': 'Value', value: node.value, readOnly: saving, inputMode: node.type === 'number' ? 'decimal' : undefined, onChange: next => update(node.id, { value: next }) })),
          h('td', null, h('div', { className: 'mt-parameter-actions' },
            !isRoot ? h(Button, { className: 'mt-parameter-remove', type: 'button', variant: 'secondary', disabled: saving, title: t('Remove item', '删除子项'), 'aria-label': t(`Remove ${actionName}`, `删除${actionName}`), onClick: () => remove(parent, node, index) }, h(Icon, { icon: icons.faTrash })) : null,
            nested ? h(Button, { id: `mt-parameter-add-${node.id}`, className: 'mt-parameter-add', type: 'button', variant: 'secondary', disabled: saving, title: t('Add item', '添加子项'), 'aria-label': t(`Add item to ${actionName}`, `向${actionName}添加子项`), onClick: () => add(node) }, h(Icon, { icon: icons.faPlus })) : null))),
        nested && node.expanded ? node.children.map((child, childIndex) => renderNode(child, node, childIndex, isRoot ? [] : position, depth + 1)) : null);
    }
    const preview = React.useMemo(() => root ? helpers.analyzeParameterDraft(root, t) : { text: '{}', diagnostics: [] }, [root, intl.locale]);
    function previewLine(line, start) {
      const end = start + line.length;
      const issues = preview.diagnostics.filter(issue => issue.start === issue.end ? issue.start >= start && issue.start <= end : issue.start < end && issue.end > start);
      const cuts = [...new Set([start, end, ...issues.flatMap(issue => [Math.max(start, issue.start), Math.min(end, issue.end)])])].sort((a, b) => a - b);
      const parts = [];
      for (const [index, offset] of cuts.entries()) {
        const empty = issues.filter(issue => issue.start === offset && issue.end === offset);
        if (empty.length) parts.push(h('span', { key: `empty-${offset}`, className: 'mt-json-error mt-json-error-empty', title: [...new Set(empty.map(issue => issue.message))].join('\n'), 'aria-label': t('Missing value', '缺少值') }));
        if (index === cuts.length - 1) break;
        const next = cuts[index + 1], active = issues.filter(issue => issue.start < next && issue.end > offset);
        const text = line.slice(offset - start, next - start);
        parts.push(active.length ? h('span', { key: offset, className: 'mt-json-error', title: [...new Set(active.map(issue => issue.message))].join('\n'), 'data-error-kind': active[0].kind }, text) : text);
      }
      return parts;
    }
    const previewLines = []; let lineOffset = 0;
    for (const [index, line] of preview.text.split('\n').entries()) {
      previewLines.push(h('span', { key: index, className: 'mt-json-line' }, h('span', { className: 'mt-json-line-number', 'aria-hidden': true, 'data-line-number': index + 1 }), ...previewLine(line, lineOffset), lineOffset + line.length < preview.text.length ? '\n' : ''));
      lineOffset += line.length + 1;
    }
    let summary;
    try { const { topLevel, total } = helpers.parameterCounts(value); summary = topLevel ? t(`Configured: ${topLevel} top-level parameter${topLevel === 1 ? '' : 's'}, ${total} item${total === 1 ? '' : 's'} total`, `已配置：${topLevel} 个顶层参数，共 ${total} 项`) : t('Not configured', '未配置'); }
    catch { summary = t('Invalid configuration — edit to correct', '配置无效，请编辑修正'); }
    return h(React.Fragment, null,
      h('div', { id: 'mt-setting-request_parameters', className: 'setting' },
        h('div', null, h('h3', null, label), h('div', { className: 'value' }, h('span', null, summary)),
          h('div', { className: 'sub-heading' }, t('Optional Chat Completions body parameters, also used by Test connection. Expand objects and arrays to edit their items.', '可选的 Chat Completions 请求体参数，也用于测试连接。展开对象或数组可编辑和添加子项。'))),
        h('div', null, h(Button, { type: 'button', ref: trigger, disabled, onClick: edit }, t('Edit', '编辑')))),
      h(Modal, { show: open, onHide: close, backdrop: saving || discardOpen ? 'static' : true, keyboard: !saving && !discardOpen, centered: true, size: 'xl', dialogClassName: 'mt-parameter-dialog', restoreFocus: false, onExited: () => trigger.current?.focus({ preventScroll: true }), 'aria-labelledby': 'mt-parameters-title' },
        h(Modal.Header, { closeButton: !saving }, h(Modal.Title, { id: 'mt-parameters-title' }, label)),
        h(Modal.Body, null,
          root ? h('div', { className: 'mt-parameter-editor' },
            h('section', { className: 'mt-parameter-preview', 'aria-label': t('JSON preview', 'JSON 预览') },
              h('h6', null, t('JSON preview', 'JSON 预览')),
              h('pre', { tabIndex: 0, 'aria-label': t('Formatted JSON (read only)', '格式化 JSON（只读）') }, ...previewLines)),
            h('div', { className: 'mt-parameter-table-scroll' },
              h('table', { className: 'table table-sm mt-parameter-table', 'aria-label': t('Request parameter tree', '请求参数树') },
                h('colgroup', null, h('col', { className: 'mt-parameter-key-col' }), h('col', { className: 'mt-parameter-type-col' }), h('col', null), h('col', { className: 'mt-parameter-actions-col' })),
                h('thead', null, h('tr', null, ...['Key', 'Type', 'Value'].map(text => h('th', { key: text, scope: 'col' }, text)), h('th', { scope: 'col' }, h('span', { className: 'sr-only' }, t('Actions', '操作'))))),
                h('tbody', null, renderNode(root))))) : null),
        h(Modal.Footer, null,
          h(Button, { type: 'button', variant: 'secondary', disabled: saving, onClick: close }, t('Cancel', '取消')),
          h(Button, { type: 'button', variant: 'primary', disabled: saving, onClick: confirm }, saving ? h('span', { className: 'spinner-border spinner-border-sm mr-2' }) : null, t('Confirm', '确认')))),
      h(Modal, { show: discardOpen, onHide: () => setDiscardOpen(false), centered: true, restoreFocus: false,
        onEntered: () => continueButton.current?.focus({ preventScroll: true }),
        onExited: () => requestAnimationFrame(() => { const target = open ? returnFocus.current : trigger.current; if (target?.isConnected) target.focus({ preventScroll: true }); }),
        'aria-labelledby': 'mt-discard-parameters-title' },
        h(Modal.Header, { closeButton: true }, h(Modal.Title, { id: 'mt-discard-parameters-title' }, t('Discard unsaved changes?', '放弃未保存的更改？'))),
        h(Modal.Body, null, t('Your parameter changes have not been saved. Discard them and close the editor?', '附加请求参数的更改尚未保存。确定放弃更改并关闭编辑器吗？')),
        h(Modal.Footer, null,
          h(Button, { type: 'button', variant: 'secondary', ref: continueButton, onClick: () => setDiscardOpen(false) }, t('Continue editing', '继续编辑')),
          h(Button, { type: 'button', variant: 'primary', onClick: () => { setDiscardOpen(false); setOpen(false); } }, t('Discard changes', '放弃更改')))));
  };
});
