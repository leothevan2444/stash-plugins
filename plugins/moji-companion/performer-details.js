(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.MojiCompanion = { ...(root.MojiCompanion || {}), createPerformerDetails: factory };
})(globalThis, function createPerformerDetails(context) {
  'use strict';

  const { api, React, h, store, helpers, MojiIcon } = context;
  const { Button, Badge } = api.libraries.Bootstrap;
  const { Icon } = api.components;
  const icons = api.libraries.FontAwesomeSolid;
  const useRevision = helpers.createRevisionHook(React, store);

  const TERMINAL_CHECK_STATUSES = new Set(['SUCCEEDED', 'SKIPPED', 'PARTIAL', 'FAILED', 'INTERRUPTED']);
  const POLL_INTERVAL_MS = 2000;

  function useText() {
    const intl = api.libraries.Intl.useIntl();
    return (en, zh) => helpers.pickText(intl.locale, en, zh);
  }

  function formatTimestamp(value, fallback) {
    if (!value) return fallback;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function usePerformerDetailController(performerId) {
    useRevision();
    const cleanId = String(performerId || '').trim();
    const detail = store.state.detailById[cleanId] || {};
    const stateEntry = store.state.statesById[cleanId];
    const stateData = stateEntry?.data || null;
    const activeRun = store.state.activeChecksById[cleanId] || null;
    const activityRunId = detail.activity?.allRunId
      || detail.activity?.performers?.find(item => String(item.performerId) === cleanId)?.runId
      || '';
    const trackedRunId = activeRun?.id || activityRunId || '';
    const isTrackedActive = activeRun
      ? !TERMINAL_CHECK_STATUSES.has(activeRun.status)
      : Boolean(activityRunId);

    return { cleanId, detail, stateData, activeRun, trackedRunId, isTrackedActive };
  }

  // Headless controller mounted once per PerformerPage to manage initial fetch and check polling.
  function PerformerDetailSync({ performerId }) {
    const { cleanId, activeRun, trackedRunId, isTrackedActive } = usePerformerDetailController(performerId);

    React.useEffect(() => {
      if (!cleanId) return;
      let cancelled = false;
      void store.ensureConfig().then(() => {
        if (!cancelled && store.isConfigured()) {
          return store.loadPerformerDetail(cleanId).then(detailResult => {
            if (!cancelled && detailResult) {
              void store.loadPerformerStats(cleanId).catch(() => null);
            }
            return detailResult;
          });
        }
        return null;
      }).catch(() => null);
      return () => { cancelled = true; };
    }, [cleanId, store.state.config.moji_url, store.state.config.api_key]);

    React.useEffect(() => {
      if (!cleanId || !trackedRunId || !isTrackedActive || !store.isConfigured()) return;
      let cancelled = false;
      let timer = null;

      async function poll() {
        try {
          const run = await store.refreshCheck(cleanId, trackedRunId);
          if (cancelled) return;
          if (run && TERMINAL_CHECK_STATUSES.has(run.status)) {
            void store.loadPerformerDetail(cleanId, { force: true }).catch(() => null);
            return;
          }
        } catch {
          if (cancelled) return;
        }
        timer = setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
      }

      if (!activeRun || activeRun.id !== trackedRunId) {
        void poll();
      } else {
        timer = setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
      }

      return () => {
        cancelled = true;
        if (timer) clearTimeout(timer);
      };
    }, [cleanId, trackedRunId, isTrackedActive, activeRun?.id, activeRun?.status]);

    return null;
  }

  function PerformerDetailSubscribeIcon({ performerId }) {
    const t = useText();
    const intl = api.libraries.Intl.useIntl();
    const toast = api.hooks?.useToast ? api.hooks.useToast() : null;
    const { cleanId, stateData } = usePerformerDetailController(performerId);

    if (!cleanId || !store.isConfigured() || !stateData?.exists) return null;

    const subscribed = Boolean(stateData.subscribed);
    const mutating = Boolean(store.state.mutatingById[cleanId]);
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const bookmarkIcon = icons.faBookmark;

    async function handleToggle() {
      try {
        const reconciled = await store.toggleSubscription(cleanId, !subscribed);
        await store.loadPerformerDetail(cleanId, { force: true }).catch(() => null);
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

    return h(Button, {
      type: 'button',
      className: `minimal mousetrap favorite-button mc-detail-sub-icon ${subscribed ? 'is-subscribed' : 'not-favorite'}`,
      disabled: mutating,
      'aria-pressed': subscribed,
      'aria-label': subscribed ? t('Unsubscribe in Moji', '取消 Moji 订阅') : t('Subscribe in Moji', '在 Moji 中订阅'),
      title: subscribed ? t('Subscribed in Moji (click to unsubscribe)', '已在 Moji 订阅（点击取消）') : t('Subscribe in Moji', '在 Moji 中订阅'),
      onClick: () => { void handleToggle(); },
    },
    mutating
      ? h('span', { className: 'spinner-border spinner-border-sm', role: 'status', 'aria-hidden': true })
      : h(Icon, { icon: bookmarkIcon }));
  }

  function PerformerDetailMojiIcon({ performerId }) {
    const t = useText();
    const { cleanId, stateData } = usePerformerDetailController(performerId);
    if (!cleanId || !store.isConfigured()) return null;
    if (stateData && !stateData.exists) return null;
    const url = helpers.buildMojiUrl(store.state.config.moji_url, `/performers/${encodeURIComponent(cleanId)}`);
    if (!url) return null;

    return h('a', {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      className: 'external-links-button-link minimal btn link mc-detail-moji-link',
      title: t('Open in Moji', '在 Moji 中打开'),
      'aria-label': t('Open in Moji', '在 Moji 中打开'),
    }, h(MojiIcon));
  }

  function ActivityDisplay({ activity, intl, t }) {
    if (!activity) return h('span', null, t('Unknown', '未知'));
    const hasRating = activity.value !== null && activity.value !== undefined
      && Number.isInteger(activity.rank) && activity.rank >= 1 && activity.rank <= 5;
    const flameIcon = icons.faFireFlameCurved || icons.faFire;

    if (!hasRating) {
      const statusKey = activity.evaluationStatus === 'READY' ? 'INCOMPLETE_CATALOG' : activity.evaluationStatus;
      const statusText = helpers.describeActivityStatus(intl.locale, statusKey);
      return flameIcon
        ? h('span', {
            className: 'mc-activity-icons is-unknown',
            role: 'img',
            'aria-label': statusText,
            title: statusText,
          },
          ...[1, 2, 3, 4, 5].map(level => h(Icon, { key: level, icon: flameIcon, className: 'mc-activity-flame' })))
        : h('span', null, statusText);
    }

    const formattedValue = `${activity.lowerBound ? '≥ ' : ''}${Number(activity.value).toFixed(2)}`;
    const label = t(`Activity ${activity.rank}/5 (${formattedValue})`, `活跃度 ${activity.rank}/5（${formattedValue}）`);
    return flameIcon
      ? h('span', {
          className: 'mc-activity-icons',
          role: 'img',
          'aria-label': label,
          title: label,
        },
        ...[1, 2, 3, 4, 5].map(level => h(Icon, {
          key: level,
          icon: flameIcon,
          className: level <= activity.rank ? 'mc-activity-flame is-active' : 'mc-activity-flame',
        })))
      : h('span', null, label);
  }

  function NativeDetailRow({ id, label, value, title, fullWidth }) {
    if (value === null || value === undefined || value === '') return null;
    return h('div', { className: `detail-item ${id} mc-detail-item` },
      h('span', { className: `detail-item-title ${id}`, title }, label, fullWidth ? ':' : ''),
      h('span', { className: `detail-item-value ${id}`, title }, value));
  }

  function PerformerDetailRows({ performerId, fullWidth }) {
    const t = useText();
    const intl = api.libraries.Intl.useIntl();
    const { cleanId, detail, stateData } = usePerformerDetailController(performerId);

    if (!cleanId || !store.state.configLoaded || !store.isConfigured()) return null;

    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const baseUrl = store.state.config.moji_url;
    const detailError = detail.error ? helpers.describeError(intl.locale, detail.error, { origin }) : '';
    const exists = stateData ? Boolean(stateData.exists) : null;
    const subscribed = Boolean(stateData?.subscribed);
    const reviewCount = typeof stateData?.pendingReviewCount === 'number' ? stateData.pendingReviewCount : null;
    const activity = stateData?.activity || null;
    const stats = detail.stats || null;
    const mojiReviewUrl = helpers.buildMojiUrl(baseUrl, '/', { review: '1', 'review.performer': cleanId });

    let unmatchedOrErrorValue = null;
    if (detail.loading && !stateData) {
      unmatchedOrErrorValue = t('Loading…', '加载中…');
    } else if (detailError && !stateData) {
      unmatchedOrErrorValue = h('span', { className: 'text-warning', title: detailError }, t('Unavailable', '不可用'));
    } else if (exists === false) {
      unmatchedOrErrorValue = t('Not in Moji', '未在 Moji 中');
    }

    return h('div', { className: 'mc-detail-rows', 'data-mc-performer-id': cleanId },
      unmatchedOrErrorValue
        ? h(NativeDetailRow, { id: 'mc-moji-status', label: 'Moji', value: unmatchedOrErrorValue, fullWidth })
        : null,
      detailError && stateData ? h(NativeDetailRow, {
        id: 'mc-moji-error',
        label: t('Moji error', 'Moji 错误'),
        value: h('span', { className: 'text-danger' }, detailError),
        fullWidth,
      }) : null,
      stateData && exists ? h(React.Fragment, null,
        h(NativeDetailRow, {
          id: 'mc-last-checked',
          label: t('Last checked', '最近检查'),
          value: formatTimestamp(stateData.lastCheckedAt, t('Never', '从未')),
          fullWidth,
        }),
        subscribed ? h(NativeDetailRow, {
          id: 'mc-next-check',
          label: t('Next check', '下次检查'),
          value: formatTimestamp(stateData.nextCheckAt, t('Not scheduled', '待安排')),
          fullWidth,
        }) : null,
        h(NativeDetailRow, {
          id: 'mc-pending-reviews',
          label: t('Pending reviews', '待复核'),
          value: reviewCount === null
            ? t('Unavailable', '不可用')
            : reviewCount > 0
              ? h('a', { href: mojiReviewUrl, target: '_blank', rel: 'noopener noreferrer' }, String(reviewCount))
              : '0',
          fullWidth,
        }),
        h(NativeDetailRow, {
          id: 'mc-activity',
          label: t('Activity', '活跃度'),
          value: h(ActivityDisplay, { activity, intl, t }),
          fullWidth,
        })) : null,
      detail.statsError ? h(NativeDetailRow, {
        id: 'mc-stats-error',
        label: t('Ongoing tasks', '进行中任务'),
        value: h('span', { className: 'text-danger' }, helpers.describeError(intl.locale, detail.statsError, { origin })),
        fullWidth,
      }) : null,
      stats ? h(NativeDetailRow, {
        id: 'mc-active-tasks',
        label: t('Ongoing tasks', '进行中任务'),
        title: stats.sceneStatsComplete
          ? t(
              'Unfinished associated tasks, including waiting and blocked tasks. Each task is counted once.',
              '未完成的关联任务，包含等待和受阻任务；按任务去重统计。'
            )
          : t(
              'The source catalog is not fully loaded. Task counts cover loaded scenes only.',
              '数据源尚未加载完整，任务数仅统计已加载作品的关联任务。'
            ),
        value: stats.sceneStatsComplete ? String(stats.activeTaskCount) : `≥ ${stats.activeTaskCount}`,
        fullWidth,
      }) : null);
  }

  function PerformerDetailActions({ performerId }) {
    const t = useText();
    const intl = api.libraries.Intl.useIntl();
    const toast = api.hooks?.useToast ? api.hooks.useToast() : null;
    const { cleanId, stateData, isTrackedActive } = usePerformerDetailController(performerId);
    const [startingCheck, setStartingCheck] = React.useState(false);

    if (!cleanId || !store.state.configLoaded) return null;

    if (!store.isConfigured()) {
      return h('a', { className: 'btn btn-secondary mc-action-btn', href: '/settings?tab=plugins#moji-companion' },
        h(MojiIcon), ' ', t('Configure Moji', '配置 Moji'));
    }

    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const exists = Boolean(stateData?.exists);

    async function handleStartCheck() {
      setStartingCheck(true);
      try {
        const run = await store.startCheck(cleanId);
        if (toast?.success && run?.id) {
          toast.success(t('Update check started in Moji.', '已在 Moji 发起更新检查。'));
        }
      } catch (error) {
        const message = helpers.describeError(intl.locale, error, { origin });
        if (toast?.error) toast.error(message);
      } finally {
        setStartingCheck(false);
      }
    }

    if (!exists) return null;

    return h('div', { className: 'mc-detail-actions', 'data-mc-performer-id': cleanId },
      h(Button, {
        type: 'button',
        variant: 'secondary',
        disabled: startingCheck || isTrackedActive,
        onClick: () => { void handleStartCheck(); },
      },
      startingCheck || isTrackedActive ? h('span', { className: 'spinner-border spinner-border-sm mr-1', role: 'status' }) : null,
      isTrackedActive ? t('Checking via Moji…', '正在通过 Moji 检查…') : t('Check via Moji', '通过 Moji 检查更新')));
  }

  return {
    PerformerDetailSync,
    PerformerDetailSubscribeIcon,
    PerformerDetailMojiIcon,
    PerformerDetailRows,
    PerformerDetailActions,
  };
});
