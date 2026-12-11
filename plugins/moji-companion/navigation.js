(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), createNavigation: factory };
})(globalThis, function createNavigation(context) {
  'use strict';

  const { api, React, h, store, helpers, MojiIcon } = context;
  const { Button, OverlayTrigger, Popover } = api.libraries.Bootstrap;
  const { Link, useLocation } = api.libraries.ReactRouterDOM;
  const { Icon } = api.components;
  const icons = api.libraries.FontAwesomeSolid;
  const useRevision = helpers.createRevisionHook(React, store);

  function useText() {
    const intl = api.libraries.Intl.useIntl();
    return (en, zh) => helpers.pickText(intl.locale, en, zh);
  }

  function NavRow({ href, to, icon, label, count, onClick }) {
    const content = h(React.Fragment, null,
      h('span', { className: 'mc-nav-item-main' },
        icon ? h(Icon, { icon, className: 'mc-nav-item-icon fa-fw' }) : null,
        h('span', { className: 'mc-nav-item-label' }, label)),
      typeof count === 'number'
        ? h('span', { className: 'mc-nav-item-count' }, String(count))
        : null);

    if (to) {
      return h(Link, { className: 'mc-nav-item', to, onClick }, content);
    }
    return h('a', {
      className: 'mc-nav-item',
      href,
      target: '_blank',
      rel: 'noopener noreferrer',
      onClick,
    }, content);
  }

  function NavigationMenu() {
    useRevision();
    const t = useText();
    const intl = api.libraries.Intl.useIntl();
    const location = useLocation();
    const [open, setOpen] = React.useState(false);

    React.useEffect(() => {
      void store.ensureConfig().catch(() => null);
    }, []);

    React.useEffect(() => {
      setOpen(false);
      store.enterView(`${location.pathname}${location.search}`);
    }, [location.pathname, location.search]);

    const configured = store.isConfigured();
    const baseUrl = store.state.config.moji_url;
    const connError = store.state.connectionError;
    const summary = store.state.navSummary;
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const errorHint = connError ? helpers.describeError(intl.locale, connError, { origin }) : '';

    function handleToggle(next) {
      const willOpen = Boolean(next);
      setOpen(willOpen);
      if (willOpen && configured) {
        void store.loadNavSummary();
      }
    }

    const title = !configured
      ? t('Moji Companion (Not configured)', 'Moji Companion（未配置）')
      : errorHint
        ? `Moji Companion: ${errorHint}`
        : t('Moji Companion', 'Moji Companion');

    const close = () => setOpen(false);

    const popover = h(Popover, { id: 'mc-nav-popover', className: 'mc-nav-popover' },
      h(Popover.Content, { className: 'mc-nav-popover-body' },
        configured
          ? h(React.Fragment, null,
              h(NavRow, {
                href: helpers.buildMojiUrl(baseUrl, '/tasks'),
                icon: icons.faTasks,
                label: t('Tasks', '任务'),
                count: summary?.tasks,
                onClick: close,
              }),
              h(NavRow, {
                href: helpers.buildMojiUrl(baseUrl, '/tasks'),
                icon: icons.faExclamationCircle,
                label: t('Attention Required', '需要处理'),
                count: summary?.attention,
                onClick: close,
              }),
              h(NavRow, {
                href: helpers.buildMojiUrl(baseUrl, '/?review=1'),
                icon: icons.faClipboardCheck || icons.faCheckCircle,
                label: t('Release Review', '发行复核'),
                count: summary?.reviews,
                onClick: close,
              }),
              h(NavRow, {
                href: helpers.buildMojiUrl(baseUrl, '/?upcoming=1'),
                icon: icons.faCalendarAlt || icons.faClock,
                label: t('Upcoming Releases', '待发行'),
                count: summary?.upcoming,
                onClick: close,
              }),
              h(NavRow, {
                href: helpers.buildMojiUrl(baseUrl, '/performers'),
                icon: icons.faUsers,
                label: t('Subscriptions', '订阅'),
                count: summary?.subscriptions,
                onClick: close,
              }))
          : h('div', { className: 'mc-nav-empty text-muted small' },
              t('Moji URL is not configured yet.', '尚未配置 Moji 地址。')),
        errorHint ? h('div', { className: 'mc-nav-error text-danger small' }, errorHint) : null,
        h('div', { className: 'mc-nav-divider' }),
        configured
          ? h(NavRow, {
              href: helpers.buildMojiUrl(baseUrl, '/'),
              icon: icons.faExternalLinkAlt,
              label: t('Open Moji', '打开 Moji'),
              onClick: close,
            })
          : null,
        h(NavRow, {
          to: '/settings?tab=plugins#moji-companion',
          icon: icons.faCog,
          label: t('Plugin Settings', '插件设置'),
          onClick: close,
        })));

    return h('div', { className: 'nav-utility mc-nav' },
      h(OverlayTrigger, {
        trigger: 'click',
        placement: 'bottom-end',
        rootClose: true,
        show: open,
        onToggle: handleToggle,
        overlay: popover,
      },
      h(Button, {
        type: 'button',
        className: 'minimal d-flex align-items-center h-100 mc-nav-toggle',
        'aria-label': t('Moji Companion', 'Moji Companion'),
        'aria-expanded': open,
        title,
      },
      h('span', { className: 'mc-nav-icon-wrap' },
        h(MojiIcon),
        configured && connError && icons.faExclamationCircle
          ? h('span', { className: 'mc-nav-error-badge', 'aria-hidden': true },
              h(Icon, { icon: icons.faExclamationCircle }))
          : null))));
  }

  return { NavigationMenu };
});
