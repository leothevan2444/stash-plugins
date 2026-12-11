(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), createSettings: factory };
})(globalThis, function createSettings(context) {
  'use strict';

  const { api, React, h, store, helpers } = context;
  const { Button, Form, Alert } = api.libraries.Bootstrap;
  const { Icon } = api.components;
  const icons = api.libraries.FontAwesomeSolid;
  const useRevision = helpers.createRevisionHook(React, store);

  function useText() {
    const intl = api.libraries.Intl.useIntl();
    return (en, zh) => helpers.pickText(intl.locale, en, zh);
  }

  function ConnectionNotice({ result, onDismiss, t, hovered, focused, onHoverChange }) {
    const closeRef = React.useRef(onDismiss);
    const countdownRef = React.useRef(null);
    closeRef.current = onDismiss;

    React.useEffect(() => {
      if (countdownRef.current?.result !== result) {
        countdownRef.current = {
          result,
          remaining: result?.state === 'passed' ? 5000 : 20000,
        };
      }
      if (!result || result.state === 'testing' || hovered || focused) return;
      const current = countdownRef.current;
      const started = Date.now();
      const timer = setTimeout(() => closeRef.current?.(), current.remaining);
      return () => {
        clearTimeout(timer);
        current.remaining = Math.max(0, current.remaining - (Date.now() - started));
      };
    }, [result, hovered, focused]);

    if (!result) return null;
    const cls = result.state === 'failed' ? 'text-danger' : result.state === 'passed' ? 'text-success' : 'text-muted';
    return h('span', {
      role: 'status',
      'aria-live': 'polite',
      className: `mc-connection-status ${cls}`,
      onMouseEnter: () => onHoverChange(true),
      onMouseLeave: () => onHoverChange(false),
    }, result.message);
  }

  function SettingsPanel() {
    useRevision();
    const t = useText();
    const intl = api.libraries.Intl.useIntl();
    const settingsHook = api.hooks?.useSettings ? api.hooks.useSettings() : null;
    const [busy, setBusy] = React.useState(false);
    const [saved, setSaved] = React.useState(false);
    const [errorMessage, setErrorMessage] = React.useState('');
    const [connection, setConnection] = React.useState(null);
    const [hovered, setHovered] = React.useState(false);
    const [testFocused, setTestFocused] = React.useState(false);
    const testButtonRef = React.useRef(null);
    const currentOrigin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';

    React.useEffect(() => {
      if (settingsHook?.plugins?.['moji-companion']) {
        store.applyConfig(settingsHook.plugins['moji-companion']);
      } else {
        void store.ensureConfig().catch(err => setErrorMessage(err.message));
      }
    }, [settingsHook?.plugins?.['moji-companion']]);

    React.useLayoutEffect(() => {
      setTestFocused(testButtonRef.current === document.activeElement);
    }, [busy, connection]);

    const config = store.state.config;
    const hasKey = Boolean(config.api_key);
    const testing = connection?.state === 'testing';
    const isMixedContent = typeof window !== 'undefined'
      && window.location?.protocol === 'https:'
      && config.moji_url.startsWith('http://');

    async function commit(patch) {
      setBusy(true);
      setErrorMessage('');
      setSaved(false);
      setConnection(null);
      try {
        await store.saveConfig(patch);
        await settingsHook?.refetch?.();
        setSaved(true);
      } catch (error) {
        setErrorMessage(helpers.describeError(intl.locale, error, { origin: currentOrigin }));
      } finally {
        setBusy(false);
      }
    }

    async function handleTestConnection() {
      setBusy(true);
      setErrorMessage('');
      setConnection({ state: 'testing', message: t('Testing Moji connection…', '正在测试 Moji 连接…') });
      try {
        const result = await store.testConnection();
        const version = result?.version ? ` (${result.version})` : '';
        setConnection({
          state: 'passed',
          message: t(`Connection test passed${version}.`, `连接测试通过${version}。`),
        });
      } catch (error) {
        setConnection({
          state: 'failed',
          message: helpers.describeError(intl.locale, error, { origin: currentOrigin }),
        });
      } finally {
        setBusy(false);
      }
    }

    const mojiHomeUrl = config.moji_url ? helpers.buildMojiUrl(config.moji_url, '/') : '';
    const mojiAccessUrl = config.moji_url ? helpers.buildMojiUrl(config.moji_url, '/settings') : '';

    return h('div', { className: 'mc-settings' },
      h(api.components.ModalSetting, {
        id: 'mc-setting-moji-url',
        heading: t('Moji URL', 'Moji 地址'),
        subHeading: t(
          'Address your browser uses to open Moji, such as http://192.168.1.10:8080 or https://moji.example.com.',
          '浏览器访问 Moji 的地址，例如 http://192.168.1.10:8080 或 https://moji.example.com。'
        ),
        value: config.moji_url,
        disabled: busy,
        renderValue: text => h('span', null, text || t('Not configured', '未配置')),
        validateChange: next => {
          const trimmed = String(next || '').trim();
          if (!trimmed) return;
          try {
            helpers.normalizeBaseUrl(trimmed);
          } catch (err) {
            throw new Error(helpers.describeError(intl.locale, err));
          }
        },
        onChange: next => commit({ moji_url: String(next || '').trim() }),
        renderField: (draft, setDraft, error) => h(React.Fragment, null,
          h(Form.Control, {
            type: 'text',
            className: 'text-input',
            placeholder: 'http://192.168.1.10:8080',
            'aria-label': t('Moji URL', 'Moji 地址'),
            value: draft ?? '',
            isInvalid: Boolean(error),
            onChange: event => setDraft(event.target.value),
          }),
          error ? h(Form.Control.Feedback, { type: 'invalid' }, error) : null),
      }),
      isMixedContent ? h(Alert, { variant: 'warning', className: 'mt-2 mb-2' },
        t(
          'Stash is using HTTPS, so the Moji URL must also use HTTPS.',
          '当前通过 HTTPS 访问 Stash，Moji 地址也需使用 HTTPS。'
        )) : null,
      h(api.components.ModalSetting, {
        id: 'mc-setting-api-key',
        heading: t('API key', 'API Key'),
        subHeading: t(
          'Required only if Moji login is enabled. Confirm a blank value to remove it.',
          '仅在 Moji 开启登录认证时填写；确认空值可清除。'
        ),
        value: '',
        disabled: busy,
        renderValue: () => h('span', null, t(hasKey ? 'Configured' : 'Not configured', hasKey ? '已配置' : '未配置')),
        onChange: next => commit({ api_key: String(next || '').trim() }),
        renderField: (draft, setDraft) => h(Form.Control, {
          type: 'password',
          className: 'text-input',
          autoComplete: 'new-password',
          'aria-label': t('Replace API key (blank clears it)', '替换 API Key（留空可清除）'),
          value: draft ?? '',
          onChange: event => setDraft(event.target.value),
        }),
      }),
      h(api.components.Setting, {
        id: 'mc-setting-connection',
        heading: t('Connection test', '连接测试'),
        subHeading: h(ConnectionNotice, {
          result: connection,
          onDismiss: () => setConnection(null),
          t,
          hovered,
          focused: testFocused,
          onHoverChange: setHovered,
        }),
      },
      h(Button, {
        ref: testButtonRef,
        type: 'button',
        variant: 'primary',
        disabled: busy || !config.moji_url,
        onFocus: () => setTestFocused(true),
        onBlur: () => setTestFocused(false),
        onClick: () => { void handleTestConnection(); },
      },
      testing ? h('span', { className: 'spinner-border spinner-border-sm mr-2', role: 'status', 'aria-label': 'Loading' }) : null,
      t('Test connection', '测试连接'))),
      currentOrigin ? h('div', { className: 'setting mc-origin-hint' },
        h('div', null,
          h('div', { className: 'setting-title' }, t('Cross-origin access', '跨域访问')),
          h('div', { className: 'sub-heading' },
            t(
              'If Stash and Moji use different addresses, add this origin in Moji Settings → System → Access & Auth:',
              '若 Stash 与 Moji 地址不同源，请在 Moji「设置 → 系统 → 访问与认证」中添加：'
            ),
            h('code', { className: 'ml-1 mc-origin-code' }, currentOrigin))),
        mojiHomeUrl ? h('div', { className: 'mc-settings-links' },
          h(Button, {
            as: 'a',
            variant: 'secondary',
            size: 'sm',
            href: mojiAccessUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          }, h(Icon, { icon: icons.faExternalLinkAlt, className: 'mr-1' }), t('Open Moji Settings', '打开 Moji 设置'))) : null) : null,
      errorMessage ? h(Alert, {
        role: 'alert',
        variant: 'danger',
        className: 'mt-2 mb-0',
        dismissible: true,
        onClose: () => setErrorMessage(''),
      }, errorMessage) : null,
      (busy && !testing) || saved ? h('div', {
        className: `loading-indicator${busy ? '' : ' success'}`,
        role: 'status',
      },
      busy ? h('span', { className: 'spinner-border' }) : h(Icon, { icon: icons.faCheckCircle, className: 'fa-fw' }),
      h('span', { className: 'sr-only' }, busy ? t('Saving settings', '正在保存设置') : t('Settings saved.', '设置已保存。'))) : null);
  }

  return { SettingsPanel };
});
