(function (root, factory) {
  'use strict';
  const helpers = factory();
  if (typeof module === 'object' && module.exports) module.exports = helpers;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), ...helpers };
})(globalThis, function () {
  'use strict';

  function isChinese(locale) {
    return String(locale || '').toLowerCase().startsWith('zh');
  }

  function pickText(locale, en, zh) {
    return isChinese(locale) ? zh : en;
  }

  function formatTemplate(template, params) {
    if (!params || typeof params !== 'object') return template;
    return String(template).replace(/\{\{(\w+)\}\}/g, (_match, key) => (
      params[key] !== undefined && params[key] !== null ? String(params[key]) : ''
    ));
  }

  const BACKEND_ERRORS = {
    PERFORMER_BATCH_EMPTY: [
      'Select at least one performer.',
      '请至少选择一位演员。',
    ],
    PERFORMER_BATCH_TOO_LARGE: [
      'A batch can contain at most 100 performers.',
      '单次批量操作最多支持 100 位演员。',
    ],
    PERFORMER_NOT_FOUND: [
      'The performer was not found in Stash.',
      'Stash 中不存在该演员。',
    ],
    NOT_SUBSCRIBED: [
      'The performer is not subscribed.',
      '该演员尚未订阅。',
    ],
    ALREADY_SUBSCRIBED: [
      'The performer is already subscribed.',
      '该演员已处于订阅状态。',
    ],
    STASH_UPDATE_FAILED: [
      'Moji could not update the Stash subscription marker.',
      'Moji 无法更新 Stash 订阅标记。',
    ],
    REFRESH_FAILED: [
      'The subscription check failed. Inspect Moji logs for details.',
      '订阅检查失败，请查看 Moji 日志了解详情。',
    ],
    CHECK_CANCELLED: [
      'The check was cancelled.',
      '检查已取消。',
    ],
    CHECK_TIMED_OUT: [
      'The check exceeded its time limit and was interrupted.',
      '检查超时并已中断。',
    ],
    SERVICE_RESTARTED: [
      'Moji restarted and interrupted this check.',
      'Moji 重启导致本次检查中断。',
    ],
    PERFORMER_MAPPING_MISSING: [
      'No StashBox performer mapping is available.',
      '该演员缺少已配置的 StashBox 映射。',
    ],
    INTERNAL_ERROR: [
      'Moji encountered an internal error while processing the request.',
      'Moji 处理请求时发生内部错误。',
    ],
  };

  const ACTIVITY_STATUS_LABELS = {
    READY: ['Active', '已评估'],
    NOT_CHECKED: ['Not checked yet', '尚未检查'],
    CHECK_FAILED: ['Last check failed', '上次检查失败'],
    INCOMPLETE_CATALOG: ['Incomplete catalog', '目录不完整'],
    INVALID_DATES: ['Invalid release dates', '发行日期无效'],
    INVALID_MEMBERSHIP: ['Invalid cast data', '参演信息无效'],
  };

  const CHECK_STATUS_LABELS = {
    PENDING: ['Queued', '排队中'],
    RUNNING: ['Checking', '检查中'],
    SUCCEEDED: ['Completed', '已完成'],
    SKIPPED: ['Skipped', '已跳过'],
    PARTIAL: ['Partially failed', '部分失败'],
    FAILED: ['Failed', '失败'],
    INTERRUPTED: ['Interrupted', '已中断'],
  };

  function describeActivityStatus(locale, status) {
    const pair = ACTIVITY_STATUS_LABELS[status];
    if (pair) return pickText(locale, pair[0], pair[1]);
    return status || pickText(locale, 'Unknown', '未知');
  }

  function describeCheckStatus(locale, status) {
    const pair = CHECK_STATUS_LABELS[status];
    if (pair) return pickText(locale, pair[0], pair[1]);
    return status || pickText(locale, 'Unknown', '未知');
  }

  function describeError(locale, error, options = {}) {
    if (!error) return '';
    const origin = options.origin || '';
    const kind = error.kind || '';

    if (kind === 'UNCONFIGURED') {
      return pickText(locale, 'Moji URL is not configured.', '尚未配置 Moji 地址。');
    }
    if (kind === 'INVALID_URL') {
      return pickText(locale, 'Enter a valid http:// or https:// Moji URL.', '请输入有效的 http:// 或 https:// Moji 地址。');
    }
    if (kind === 'MIXED_CONTENT') {
      return pickText(
        locale,
        'This Stash page is served over HTTPS and cannot directly call an HTTP Moji URL. Use an HTTPS Moji URL or reverse proxy.',
        '当前 Stash 通过 HTTPS 访问，浏览器不允许直接请求 HTTP 的 Moji 地址。请改用 HTTPS 地址或反向代理。'
      );
    }
    if (kind === 'UNAUTHORIZED') {
      return pickText(
        locale,
        'Moji rejected authentication (HTTP 401). Check the configured Moji API key.',
        'Moji 认证失败（HTTP 401），请检查配置的 Moji API Key。'
      );
    }
    if (kind === 'FORBIDDEN') {
      return origin
        ? pickText(
            locale,
            `Moji denied this origin (HTTP 403). Add "${origin}" to Moji Settings → System → Access & Auth.`,
            `Moji 拒绝了当前来源访问（HTTP 403）。请在 Moji「设置 → 系统 → 访问与认证」中添加来源 "${origin}"。`
          )
        : pickText(
            locale,
            'Moji denied access (HTTP 403). Check allowed origins in Moji Access & Auth settings.',
            'Moji 拒绝访问（HTTP 403），请检查 Moji「访问与认证」中的来源白名单。'
          );
    }
    if (kind === 'VERSION_INCOMPATIBLE') {
      return pickText(
        locale,
        'The connected Moji version does not support the required Companion GraphQL API. Upgrade Moji.',
        '当前连接的 Moji 版本不支持 Companion 所需的 GraphQL 接口，请升级 Moji。'
      );
    }
    if (kind === 'TIMEOUT') {
      return pickText(
        locale,
        'The request to Moji timed out. Check reachability and retry.',
        '请求 Moji 超时，请检查网络可达性后重试。'
      );
    }
    if (kind === 'NETWORK_ERROR') {
      return origin
        ? pickText(
            locale,
            `Unable to reach Moji. Confirm the browser-accessible URL, service status, and that "${origin}" is allowed in Moji Access & Auth.`,
            `无法连接 Moji。请确认浏览器可达地址、服务状态，以及 Moji「访问与认证」已允许来源 "${origin}"。`
          )
        : pickText(
            locale,
            'Unable to reach Moji. Check the browser-accessible URL and service status.',
            '无法连接 Moji，请检查浏览器可达地址与服务状态。'
          );
    }
    if (kind === 'GRAPHQL_ERROR') {
      const code = error.code || '';
      const pair = BACKEND_ERRORS[code];
      const base = pair
        ? formatTemplate(pickText(locale, pair[0], pair[1]), error.params)
        : (error.message || pickText(locale, 'Moji returned an error.', 'Moji 返回错误。'));
      return error.correlationId
        ? `${base} (${pickText(locale, 'Correlation ID', '追踪 ID')}: ${error.correlationId})`
        : base;
    }
    if (kind === 'HTTP_ERROR') {
      return pickText(
        locale,
        `Moji returned HTTP ${error.status || 'error'}.`,
        `Moji 返回 HTTP ${error.status || '异常'}。`
      );
    }
    return error.message || pickText(locale, 'Request failed.', '请求失败。');
  }

  return {
    isChinese,
    pickText,
    describeActivityStatus,
    describeCheckStatus,
    describeError,
    BACKEND_ERRORS,
  };
});
