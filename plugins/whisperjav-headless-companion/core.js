(function (root) {
  'use strict';
  const api = root.PluginApi;
  if (!api?.React || !api.patch?.before || !api.patch?.after || !api.libraries?.Intl?.useIntl || !api.hooks?.useToast || !api.libraries?.Bootstrap || root.WhisperJAVCompanion) return;
  const React = api.React, h = React.createElement;
  const { Button, Modal, Alert, Form } = api.libraries.Bootstrap;
  const id = 'whisperjav-headless-companion';
  const errors = {
    draft: ['The preview expired. Reopen the dialog.', '预览已过期，请重新打开窗口。'],
    nothing: ['No eligible scenes to process.', '没有可处理的影片。'],
    batch_languages: ['Choose a source language and a different target for translation.', '请选择源语言，翻译时请选择不同的目标语言。'],
    covered: ['Already subtitled', '已有字幕'],
    unknown_language: ['Unknown subtitle language', '字幕语言未知'],
    multiple_sources: ['Multiple matching originals', '存在多个匹配的原文字幕'],
    no_source: ['No matching original subtitle', '缺少匹配的原文字幕'],
    no_track: ['No matching audio track', '没有匹配的音轨'],
    space: ['Not enough temporary storage.', '临时存储空间不足。'],
    http_507: ['Headless storage is full.', 'Headless 存储空间不足。'],
    batch_retry: ['Retry from the batch details.', '请在批量任务详情中重试。'],
    edit_scan: ['Saved to disk. Stash could not start a scan. Rescan the media file.', '字幕已保存，但未能启动扫描。请重新扫描媒体文件。'],
    timer: ['Could not start background sync.', '无法启动后台同步服务。'],
    cue_text: ['Remove empty lines and timing arrows from the subtitle text.', '字幕正文中不能有空行或时间轴箭头。'],
    subtitle_order: ['Check the subtitle timing and cue order.', '请检查字幕时间及排列顺序。'],
    address: ['Configure a valid HTTP or HTTPS service address.', '请配置有效的 HTTP 或 HTTPS 服务地址。'],
    network: ['Cannot reach Headless from Stash. Check the address and network.', 'Stash 无法连接 Headless，请检查地址及网络。'],
    http_401: ['Check the Headless API key.', '请检查 Headless API Key。'],
    http_403: ['Access denied.', '访问被拒绝。'],
    remote_missing: ['The remote task is unavailable. Saved subtitles were kept.', '远端任务已不可用，已保存的字幕不受影响。'],
    http_404: ['Endpoint, task or artifact unavailable. Check the address and retention.', '接口、任务或字幕产物不存在，请检查地址和保留期限。'],
    http_409: ['The task state or submission has changed.', '任务状态或提交内容已变化。'],
    http_410: ['The remote artifact has expired.', '远端字幕已过期。'],
    http_413: ['The upload is too large for the server or proxy.', '上传文件超过服务或代理的大小限制。'],
    http_429: ['Too many requests. Trying again later.', '请求过于频繁，将稍后重试。'],
    input_missing: ['The prepared upload is missing. Submit a new task.', '临时上传文件不存在，请重新提交任务。'],
    http_422: ['Check the media, languages and model settings.', '请检查媒体、语言和模型设置。'],
    response: ['Unexpected Headless response.', 'Headless 返回了异常数据。'],
    not_ready: ['Headless is not ready.', 'Headless 尚未就绪。'],
    audio: ['Check the audio track, FFmpeg and FFprobe.', '请检查音轨、FFmpeg 和 FFprobe。'],
    subtitle: ['Expected a valid UTF-8 SRT or VTT up to 16 MiB.', '需要不超过 16 MiB 的有效 UTF-8 SRT 或 VTT。'],
    ambiguous: ['Multiple videos share a subtitle path.', '多个视频共用同一字幕路径。'],
    directory_check_failed: ['The video directory failed the write permission check. No task was submitted. Check that Stash can write to the directory and that the mount is writable.', '视频目录写入权限检查未通过，任务未提交。请检查目录权限和挂载是否为只读。'],
    readonly: ['Cannot write next to the video. Check mount permissions.', '无法写入视频目录，请检查挂载权限。'],
    translation: ['Enable a translation provider in Headless.', '请先在 Headless 启用翻译服务。'],
    limit: ['File exceeds the service limit.', '文件超过服务限制。'],
    language: ['Select the subtitle source language.', '请选择字幕源语言。'],
    busy: ['Work is already in progress. Check Tasks.', '已有任务正在处理，请查看任务。'],
    changed: ['File changed. Review it before continuing.', '文件已变化，请重新核对。'],
    media: ['File unavailable or unsafe path.', '文件不可用或路径不安全。'],
    storage: ['Check the plugin data directory.', '请检查插件数据目录。'],
    stash: ['Stash could not complete the operation.', 'Stash 未能完成操作。'],
    empty: ['No subtitle was produced.', '未生成字幕。'],
    scan: ['Stash has not recognized the subtitle. Retry sync.', 'Stash 尚未识别字幕，请重新同步。'],
    server_changed: ['Restore the original Headless address to resume.', '请恢复原 Headless 地址后继续。'],
  };
  const useText = () => {
    const zh = api.libraries.Intl.useIntl().locale.startsWith('zh');
    return (en, cn) => zh ? cn : en;
  };
  const message = (code, t) => errors[code] ? t(...errors[code]) : t('Operation failed', '操作失败') + ' (' + code + ')';
  async function rpc(operation, payload = {}) {
    const res = await fetch('/graphql', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'mutation($args:Map!){runPluginOperation(plugin_id:"' + id + '",args:$args)}',
        variables: { args: { version: 1, operation, payload } } }),
    });
    const out = (await res.json()).data?.runPluginOperation;
    if (!out?.ok) throw new Error(out?.error || 'stash');
    return out.data;
  }
  function useAction() {
    const t = useText(), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
    async function run(fn) {
      if (busy) return;
      setBusy(true); setError('');
      try { await fn(); } catch (e) { setError(message(e.message, t)); } finally { setBusy(false); }
    }
    return { run, busy, reset: () => setError(''), alert: error && h(Alert, { variant: 'danger', dismissible: true, onClose: () => setError('') }, error) };
  }
  function Loading() {
    const { LoadingIndicator } = api.components;
    return h('div',{className:'wj-loading'},
      LoadingIndicator ? h(LoadingIndicator, { message: '' }) :
        h(api.libraries.Bootstrap.Spinner, { animation: 'border', role: 'status' }));
  }
  function dialog(title, body, footer, close, size = 'lg') {
    return h(Modal, { show: true, onHide: close, centered: true, scrollable: true, size, 'aria-label': title, className: 'wj-modal' },
      h(Modal.Header, { closeButton: true }, h(Modal.Title, null, title)),
      h(Modal.Body, null, body), footer && h(Modal.Footer, null, footer));
  }
  function iconButton(icon, title, onClick, disabled, {pressed, danger} = {}) {
    return h(Button, {type:'button',size:'sm',className:danger ? 'minimal text-danger' : pressed ? 'active' : 'minimal',
      variant:pressed ? 'primary' : 'secondary', title, 'aria-label':title, 'aria-pressed':pressed,
      disabled, onClick}, h(api.components.Icon,{icon}));
  }
  function button(text, fn, disabled = false, variant = 'secondary') {
    return h(Button, { type: 'button', size: 'sm', variant, disabled, onClick: fn }, text);
  }
  function select(label, value, items, change, placeholder, setting, disabled) {
    const namedOption = ['Pipeline', 'Model', 'Provider', 'TranslationModel'].includes(setting);
    const control = h(Form.Control, { as: 'select', disabled, title: namedOption && value ? value : undefined, className: 'input-control', 'aria-label': label, value: value ?? '', onChange: e => change(e.target.value) },
        placeholder && h('option', { value: '' }, placeholder),
        items.map(item => {
          const [key, name] = Array.isArray(item) ? item : [item, item];
          return h('option', { key, value: key }, name);
        }));
    return setting
      ? h(api.components.Setting, { id: 'wj-setting-' + setting, heading: label }, control)
      : h(Form.Group, null, h(Form.Label, null, label), control);
  }
  function originLabel(origin,t) {
    if (!origin) return t('External subtitle','外部字幕');
    const role = origin.startsWith('original') ? t('Transcription','转写') : t('Translation','翻译');
    return 'WhisperJAV · ' + role + (origin.endsWith('_edited') ? t(' (edited)','（已编辑）') : '');
  }
  const listeners = new Set();
  function notify() { listeners.forEach(fn => fn()); }
  function useRead(operation, payload = {}, poll = 0, revision = 0) {
    const [data, set] = React.useState(null), [error, setError] = React.useState('');
    const key = JSON.stringify(payload);
    React.useEffect(() => {
      let generation = 0, timer;
      setError('');
      async function load() {
        clearTimeout(timer);
        const ticket = ++generation;
        if (poll && document.hidden) return;
        try {
          const result = await rpc(operation, JSON.parse(key));
          if (ticket !== generation) return;
          set(result); setError('');
          if (poll && result.Active) {
            // Read the local snapshot only. The background service owns Headless traffic.
            const extracting = result.Items?.some(j =>
              j.Active && !j.Cancel && j.Status === 'preparing' && j.ExtractPercent !== 100 && j.Mode !== 'translate');
            timer = setTimeout(load, extracting ? 1000 : poll);
          }
        } catch (e) {
          if (ticket === generation) {
            setError(e.message);
            if (poll) timer = setTimeout(load, 15000);
          }
        }
      }
      if (poll) document.addEventListener('visibilitychange',load);
      listeners.add(load); void load();
      return () => {
        generation++;
        listeners.delete(load);
        clearTimeout(timer);
        if (poll) document.removeEventListener('visibilitychange',load);
      };
    }, [key, operation, poll, revision]);
    return [data, error];
  }
  root.WhisperJAVCompanion = { api, React, h, id, useText, message, rpc, useAction, Loading, dialog, iconButton, button, select, useRead, notify, originLabel };
})(globalThis);
