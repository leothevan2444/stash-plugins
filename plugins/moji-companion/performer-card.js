(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), createPerformerCard: factory };
})(globalThis, function createPerformerCard(context) {
  'use strict';

  const { api, React, h, store, helpers, MojiIcon } = context;
  const { Button } = api.libraries.Bootstrap;
  const { Icon } = api.components;
  const icons = api.libraries.FontAwesomeSolid;
  const regularIcons = api.libraries.FontAwesomeRegular || {};
  const useRevision = helpers.createRevisionHook(React, store);

  function useText() {
    const intl = api.libraries.Intl.useIntl();
    return (en, zh) => helpers.pickText(intl.locale, en, zh);
  }

  function stopEvent(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function usePerformerCardState(performerId) {
    useRevision();
    const cleanId = String(performerId || '').trim();
    React.useEffect(() => {
      if (!cleanId) return;
      let cancelled = false;
      void store.ensureConfig().then(() => {
        if (!cancelled && store.isConfigured()) {
          store.queuePerformerState(cleanId);
        }
      }).catch(() => null);
      return () => { cancelled = true; };
    }, [cleanId, store.state.config.moji_url, store.state.config.api_key, store.state.lastViewKey]);
    return {
      cleanId,
      configured: store.isConfigured(),
      entry: cleanId ? store.state.statesById[cleanId] : null,
      mutating: cleanId ? Boolean(store.state.mutatingById[cleanId]) : false,
    };
  }

  function PerformerCardMojiLink({ performerId }) {
    const t = useText();
    const { cleanId, configured, entry } = usePerformerCardState(performerId);
    if (!cleanId || !configured) return null;
    if (entry?.data && !entry.data.exists) return null;
    const url = helpers.buildMojiUrl(store.state.config.moji_url, `/performers/${encodeURIComponent(cleanId)}`);
    if (!url) return null;

    return h('a', {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      className: 'mc-card-moji-link',
      title: t('Open in Moji', '在 Moji 中打开'),
      'aria-label': t('Open in Moji', '在 Moji 中打开'),
      onClick: event => event.stopPropagation(),
    }, h(MojiIcon));
  }

  function PerformerCardReviewButton({ performerId }) {
    const t = useText();
    const { cleanId, configured, entry } = usePerformerCardState(performerId);
    const data = entry?.data;
    const reviewCount = typeof data?.pendingReviewCount === 'number' ? data.pendingReviewCount : null;
    if (!cleanId || !configured || !data?.exists || reviewCount === null || reviewCount <= 0) return null;

    const url = helpers.buildMojiUrl(store.state.config.moji_url, '/', {
      review: '1',
      'review.performer': cleanId,
    });
    const reviewIcon = icons.faClipboardQuestion || icons.faClipboardCheck || icons.faExclamationCircle;

    return h('a', {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      className: 'mc-card-review-link',
      title: t(`${reviewCount} pending release review(s)`, `${reviewCount} 项待复核发行`),
      'aria-label': t(`${reviewCount} pending release review(s)`, `${reviewCount} 项待复核发行`),
      onClick: event => event.stopPropagation(),
    },
    h(Button, { type: 'button', className: 'minimal mc-card-review-btn', tabIndex: -1 },
      reviewIcon ? h(Icon, { icon: reviewIcon }) : null,
      h('span', null, String(reviewCount))));
  }

  function PerformerCardSubscribeBar({ performerId }) {
    const t = useText();
    const intl = api.libraries.Intl.useIntl();
    const toast = api.hooks?.useToast ? api.hooks.useToast() : null;
    const { cleanId, configured, entry, mutating } = usePerformerCardState(performerId);

    if (!cleanId || !configured) return null;

    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const data = entry?.data;

    if (entry?.error && !data) {
      const errorText = helpers.describeError(intl.locale, entry.error, { origin });
      return h('div', {
        className: 'mc-card-sub-wrap mc-card-status-error',
        'data-mc-performer-id': cleanId,
        onClick: stopEvent,
        title: errorText,
      },
      h(Button, {
        type: 'button',
        disabled: true,
        className: 'mc-card-sub-bar mc-card-sub-unavailable',
      }, t('Moji unavailable', 'Moji 不可用')));
    }

    if (!data && entry?.loading) {
      return h('div', {
        className: 'mc-card-sub-wrap',
        'data-mc-performer-id': cleanId,
        onClick: stopEvent,
      },
      h(Button, {
        type: 'button',
        disabled: true,
        className: 'mc-card-sub-bar mc-card-sub-unsubscribed',
      }, t('Checking…', '加载中…')));
    }

    if (!data) return null;

    if (!data.exists) {
      return h('div', {
        className: 'mc-card-sub-wrap',
        'data-mc-performer-id': cleanId,
        onClick: stopEvent,
        title: t('This performer is not present in Moji.', '该演员未匹配到 Moji。'),
      },
      h(Button, {
        type: 'button',
        disabled: true,
        className: 'mc-card-sub-bar mc-card-sub-missing',
      }, t('Not in Moji', '未在 Moji')));
    }

    const subscribed = Boolean(data.subscribed);
    const bellIcon = subscribed ? icons.faBell : (regularIcons.faBell || icons.faBell);
    const statusTitleParts = [
      subscribed ? t('Subscribed in Moji', '已在 Moji 订阅') : t('Not subscribed in Moji', '未在 Moji 订阅'),
      data.activity?.evaluationStatus
        ? `${t('Activity', '活跃度')}: ${helpers.describeActivityStatus(intl.locale, data.activity.evaluationStatus)}`
        : '',
      data.lastCheckedAt ? `${t('Last checked', '上次检查')}: ${new Date(data.lastCheckedAt).toLocaleString()}` : '',
      data.nextCheckAt ? `${t('Next check', '下次检查')}: ${new Date(data.nextCheckAt).toLocaleString()}` : '',
    ].filter(Boolean);

    async function handleToggle(event) {
      stopEvent(event);
      try {
        const reconciled = await store.toggleSubscription(cleanId, !subscribed);
        if (toast?.success && reconciled) {
          toast.success(
            reconciled.subscribed
              ? t('Performer subscribed in Moji.', '已在 Moji 订阅该演员。')
              : t('Performer unsubscribed in Moji.', '已取消 Moji 订阅。')
          );
        }
      } catch (error) {
        const message = helpers.describeError(intl.locale, error, { origin });
        if (toast?.error) toast.error(message);
      }
    }

    return h('div', {
      className: 'mc-card-sub-wrap',
      'data-mc-performer-id': cleanId,
      onClick: stopEvent,
      title: statusTitleParts.join('\n'),
    },
    h(Button, {
      type: 'button',
      disabled: mutating,
      'aria-pressed': subscribed,
      className: `mc-card-sub-bar ${subscribed ? 'mc-card-sub-subscribed' : 'mc-card-sub-unsubscribed'}`,
      onClick: handleToggle,
    },
    mutating
      ? h('span', { className: 'spinner-border spinner-border-sm mr-1', role: 'status', 'aria-hidden': true })
      : (bellIcon ? h(Icon, { icon: bellIcon, className: 'mr-1' }) : null),
    subscribed ? t('Subscribed', '已订阅') : t('Subscribe', '订阅')));
  }

  return { PerformerCardMojiLink, PerformerCardReviewButton, PerformerCardSubscribeBar };
});
