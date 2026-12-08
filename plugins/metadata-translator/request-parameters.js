(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else Object.assign(root.MetadataTranslator, factory());
})(globalThis, function () {
  'use strict';
  const reservedParameters = ['model', 'messages', 'stream', 'stream_options', 'n', 'tools', 'tool_choice', 'parallel_tool_calls', 'functions', 'function_call', 'extra_body', 'base_url', 'api_key', 'headers', 'extra_headers'];
  const protectedMessage = (key, t) => t(`Additional request parameters cannot include "${key}". Supply body parameters directly; connection settings, core fields and tool calls are managed separately or unsupported.`, `附加请求参数不能包含“${key}”。请直接填写请求体参数；连接配置、核心字段和工具调用由插件管理或不受支持。`);
  function requestParameters(raw, t = en => en) {
    if (!raw?.trim()) return {};
    let parameters;
    try { parameters = JSON.parse(raw); }
    catch { throw new Error(t('Additional request parameters must be a JSON object.', '附加请求参数必须是有效的 JSON 对象。')); }
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(t('Additional request parameters must be a JSON object.', '附加请求参数必须是有效的 JSON 对象。'));
    for (const key of reservedParameters) {
      if (Object.hasOwn(parameters, key)) throw new Error(protectedMessage(key, t));
    }
    return parameters;
  }
  // Parse recursively while keeping JSON number literals out of JavaScript Number.
  function parameterTree(raw, t) {
    requestParameters(raw, t);
    const source = raw?.trim() || '{}'; let position = 0;
    const skip = () => { while (/\s/.test(source[position] || '')) position++; };
    function readString() {
      const start = position++;
      while (position < source.length) { if (source[position] === '\\') position += 2; else if (source[position++] === '"') break; }
      return JSON.parse(source.slice(start, position));
    }
    function read(key = '') {
      skip(); const char = source[position];
      if (char === '{' || char === '[') {
        const type = char === '{' ? 'object' : 'array', end = char === '{' ? '}' : ']';
        const children = []; position++; skip();
        while (source[position] !== end) {
          const childKey = type === 'object' ? readString() : String(children.length);
          if (type === 'object') { skip(); position++; }
          children.push(read(childKey)); skip();
          if (source[position] !== ',') break;
          position++; skip();
        }
        position++; return { key, type, value: '', children };
      }
      if (char === '"') return { key, type: 'string', value: readString(), children: [] };
      const start = position;
      while (position < source.length && !/[\s,}\]]/.test(source[position])) position++;
      const value = source.slice(start, position), type = value === 'null' ? 'null' : value === 'true' || value === 'false' ? 'boolean' : 'number';
      return { key, type, value, children: [] };
    }
    return read();
  }
  function parameterText(root, t, indent, validate, annotate = false) {
    const chunks = [], ranges = [], issues = []; let offset = 0;
    const append = text => { chunks.push(text); offset += text.length; };
    function mark(node, field, write) {
      const start = offset; write();
      if (annotate) ranges.push({ node, field, start, end: offset });
    }
    function report(node, field, path, message, kind = 'validation') {
      const detail = `${path}: ${message}`;
      if (validate) { const error = new Error(detail); error.nodeID = node.id; error.field = field; throw error; }
      if (annotate) issues.push({ node, field, path, message: detail, kind });
    }
    if (root.type !== 'object') report(root, 'value', '$', t('The root must be an object.', '根节点必须是对象。'));
    function write(node, path, depth = 0) {
      if (node.type === 'object' || node.type === 'array') {
        const object = node.type === 'object', seen = new Map();
        append(object ? '{' : '[');
        node.children.forEach((child, index) => {
          if (index) append(',');
          if (indent) append('\n' + ' '.repeat(indent * (depth + 1)));
          const childPath = object ? `${path}[${JSON.stringify(child.key)}]` : `${path}[${index}]`;
          if (object) {
            if (validate || annotate) {
              if (!child.key.trim()) report(child, 'key', childPath, t('Enter a key for every object item.', '请为对象的每个子项填写 Key。'));
              if (seen.has(child.key)) {
                const message = t('Keys within the same object must be unique.', '同一个对象内的 Key 不能重复。');
                report(child, 'key', childPath, message);
                if (annotate) report(seen.get(child.key), 'key', childPath, message);
              }
              if (depth === 0 && reservedParameters.includes(child.key)) report(child, 'key', childPath, protectedMessage(child.key, t));
              seen.set(child.key, child);
            }
            mark(child, 'key', () => append(JSON.stringify(child.key))); append(indent ? ': ' : ':');
          }
          mark(child, 'value', () => write(child, childPath, depth + 1));
        });
        if (indent && node.children.length) append('\n' + ' '.repeat(indent * depth));
        append(object ? '}' : ']'); return;
      }
      if (node.type === 'string') { append(JSON.stringify(node.value)); return; }
      if (node.type === 'null') { append('null'); return; }
      const value = node.value.trim();
      if (validate || annotate) {
        let parsed, valid = true;
        try { parsed = JSON.parse(value); }
        catch { valid = false; report(node, 'value', path, t('Enter a valid value for the selected type.', '请输入符合所选类型的有效值。'), 'syntax'); }
        if (valid && (!['number', 'boolean'].includes(node.type) || typeof parsed !== node.type)) report(node, 'value', path, t('Value does not match the selected type.', 'Value 与所选类型不匹配。'), 'type');
      }
      append(validate ? value : node.value);
    }
    mark(root, 'value', () => write(root, '$'));
    const text = chunks.join('');
    if (validate) requestParameters(text, t);
    if (!annotate) return text;
    const diagnostics = issues.flatMap(issue => ranges.filter(range => range.node === issue.node && range.field === issue.field).map(range => ({ start: range.start, end: range.end, nodeID: issue.node.id, field: issue.field, message: issue.message, kind: issue.kind, path: issue.path })));
    return { text, diagnostics };
  }
  function serializeParameterTree(root, t = en => en, indent = 0) { return parameterText(root, t, indent, true); }
  // Draft rendering never discards invalid or unfinished values.
  function formatParameterDraft(root, indent = 2) { return parameterText(root, en => en, indent, false); }
  function analyzeParameterDraft(root, t = en => en) { return parameterText(root, t, 2, false, true); }
  function parameterDraftSnapshot(root) {
    function content(node, parentType) {
      const nested = node.type === 'object' || node.type === 'array';
      return { type: node.type, key: parentType === 'object' ? node.key : undefined,
        content: nested ? node.children.map(child => content(child, node.type)) : node.type === 'null' ? null : node.value };
    }
    return JSON.stringify(content(root));
  }
  function parameterCounts(raw) {
    const root = parameterTree(raw);
    const count = node => 1 + node.children.reduce((total, child) => total + count(child), 0);
    return { topLevel: root.children.length, total: count(root) - 1 };
  }
  return { requestParameters, parameterTree, serializeParameterTree, formatParameterDraft, analyzeParameterDraft, parameterDraftSnapshot, parameterCounts };
});
