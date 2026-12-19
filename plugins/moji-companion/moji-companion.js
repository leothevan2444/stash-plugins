(function (root) {
  'use strict';

  const api = root.PluginApi;
  const modules = root.MojiCompanion;
  if (!api?.React || !api.patch?.after || !api.patch?.before || !modules) return;

  const installed = Symbol.for('stash.moji-companion.installed');
  if (api[installed]) return;
  api[installed] = true;

  const React = api.React;
  const h = React.createElement;

  const MOJI_ICON_PATH = 'M444.8 480C486.3 439.3 512 382.7 512 320C512 196.3 411.7 96 288 96C164.3 96 64 196.3 64 320C64 443.7 164.3 544 288 544L576 544C593.7 544 608 529.7 608 512C608 494.3 593.7 480 576 480L444.8 480zM288 224C341 224 384 267 384 320C384 373 341 416 288 416C235 416 192 373 192 320C192 267 235 224 288 224zM336 320C336 293.5 314.5 272 288 272C261.5 272 240 293.5 240 320C240 346.5 261.5 368 288 368C314.5 368 336 346.5 336 320z';

  function MojiIcon({ className = '' } = {}) {
    return h('svg', {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: '0 0 640 640',
      width: '1em',
      height: '1em',
      fill: 'currentColor',
      'aria-hidden': true,
      className: `svg-inline--fa fa-fw mc-moji-icon ${className}`.trim(),
    }, h('path', { d: MOJI_ICON_PATH }));
  }

  class PluginErrorBoundary extends React.Component {
    constructor(props) {
      super(props);
      this.state = { hasError: false };
    }

    static getDerivedStateFromError() {
      return { hasError: true };
    }

    componentDidCatch() {
      // Isolate plugin failures so native Stash UI keeps working.
    }

    render() {
      if (this.state.hasError) {
        return this.props.fallback ?? null;
      }
      return this.props.children;
    }
  }

  function isolate(element, fallback = null) {
    return h(PluginErrorBoundary, { fallback }, element);
  }

  function extractPerformerIdFromUrl(url) {
    const match = typeof url === 'string' ? url.match(/\/performers\/([^/?#]+)/) : null;
    return match ? decodeURIComponent(match[1]) : '';
  }

  const client = modules.createClient();
  const store = modules.createStore(modules, { client });
  const context = { api, React, h, store, client, helpers: modules, MojiIcon };

  const { SettingsPanel } = modules.createSettings(context);
  const { NavigationMenu } = modules.createNavigation(context);
  const { PerformerCardMojiLink, PerformerCardReviewButton, PerformerCardSubscribeBar } = modules.createPerformerCard(context);
  const { PerformerDetailSync, PerformerDetailSubscribeIcon, PerformerDetailMojiIcon, PerformerDetailRows, PerformerDetailActions } = modules.createPerformerDetails(context);

  api.patch.after('MainNavBar.UtilityItems', (_props, ...rest) => {
    const original = rest.at(-1);
    return h(React.Fragment, null, original, isolate(h(NavigationMenu)));
  });

  api.patch.after('PluginSettings', (props, ...rest) => {
    const original = rest.at(-1);
    if (props?.pluginID !== 'moji-companion') return original;
    return isolate(h(SettingsPanel), original);
  });

  api.patch.before('SettingGroup', (props, ...rest) => {
    const isMojiGroup = React.Children.toArray(props?.children).some(
      child => React.isValidElement(child) && child.props?.pluginID === 'moji-companion'
    );
    if (!isMojiGroup) return [props, ...rest];
    return [{
      ...props,
      collapsible: true,
      collapsedDefault: root.location?.hash !== '#moji-companion',
      settingProps: { ...props.settingProps, id: 'moji-companion' },
    }, ...rest];
  });

  api.patch.after('GridCard', (props, ...rest) => {
    const original = rest.at(-1);
    if (!React.isValidElement(original) || !String(props?.className || '').includes('performer-card')) {
      return original;
    }
    const performerId = extractPerformerIdFromUrl(props?.url);
    if (!performerId) return original;

    const children = React.Children.toArray(original.props.children).map(child => {
      if (!React.isValidElement(child) || !String(child.props?.className || '').includes('card-section')) {
        return child;
      }
      const sectionChildren = React.Children.toArray(child.props.children);
      if (sectionChildren.length === 0) return child;
      const [titleLink, ...otherDetails] = sectionChildren;
      const titleRow = h('div', { key: 'mc-title-row', className: 'mc-card-title-row' },
        titleLink,
        isolate(h(PerformerCardMojiLink, { performerId })));
      return React.cloneElement(child, null, titleRow, ...otherDetails);
    });

    return React.cloneElement(
      original,
      null,
      ...children,
      isolate(h(PerformerCardSubscribeBar, { key: 'mc-sub-bar', performerId }))
    );
  });

  api.patch.after('PerformerCard.Popovers', (props, ...rest) => {
    const original = rest.at(-1);
    const performerId = props?.performer?.id;
    if (!performerId) return original;
    const reviewBtn = isolate(h(PerformerCardReviewButton, { key: 'mc-review-btn', performerId }));

    if (!original) {
      return h(React.Fragment, null,
        h('hr', { className: 'mc-empty-popovers-hr' }),
        h(api.libraries.Bootstrap.ButtonGroup, { className: 'card-popovers mc-card-popovers-only' }, reviewBtn));
    }

    function prependToPopovers(node) {
      if (!React.isValidElement(node)) return node;
      if (String(node.props?.className || '').includes('card-popovers')) {
        return React.cloneElement(node, null, reviewBtn, ...React.Children.toArray(node.props.children));
      }
      if (!node.props?.children) return node;
      return React.cloneElement(node, null, React.Children.map(node.props.children, prependToPopovers));
    }

    return prependToPopovers(original);
  });

  api.patch.after('PerformerDetailsPanel', (props, ...rest) => {
    const original = rest.at(-1);
    const performerId = props?.performer?.id;
    if (!performerId || !React.isValidElement(original)) return original;
    return React.cloneElement(
      original,
      null,
      ...React.Children.toArray(original.props.children),
      isolate(h(PerformerDetailRows, { key: 'mc-detail-rows', performerId, fullWidth: Boolean(props.fullWidth) }))
    );
  });

  api.patch.after('PerformerPage', (props, ...rest) => {
    const original = rest.at(-1);
    const performerId = props?.performer?.id;
    if (!performerId || !React.isValidElement(original)) return original;

    function hasDetailButtons(node) {
      if (!React.isValidElement(node)) return false;
      if (node.props && Object.hasOwn(node.props, 'customButtons') && Object.hasOwn(node.props, 'onToggleEdit')) {
        return true;
      }
      return React.Children.toArray(node.props?.children).some(hasDetailButtons);
    }

    function enhancePerformerPage(node) {
      if (!React.isValidElement(node)) return node;
      const cls = String(node.props?.className || '');
      if (cls === 'name-icons') {
        const iconChildren = React.Children.toArray(node.props.children);
        const subIcon = isolate(h(PerformerDetailSubscribeIcon, { key: 'mc-sub-icon', performerId }));
        const mojiIcon = isolate(h(PerformerDetailMojiIcon, { key: 'mc-moji-icon', performerId }));
        // Order: Favorite heart -> Moji subscribe -> Open in Moji -> External links.
        return React.cloneElement(node, null, iconChildren[0], subIcon, mojiIcon, ...iconChildren.slice(1));
      }
      // Append Moji action button at the right end of the Row (xs={8}), on the same line after .details-edit.
      if (node.props?.xs === 8 && hasDetailButtons(node)) {
        return React.cloneElement(
          node,
          null,
          ...React.Children.toArray(node.props.children),
          isolate(h(PerformerDetailActions, { key: 'mc-detail-actions', performerId }))
        );
      }
      if (!node.props?.children) return node;
      return React.cloneElement(node, null, React.Children.map(node.props.children, enhancePerformerPage));
    }

    const updated = enhancePerformerPage(original);
    return React.cloneElement(
      updated,
      null,
      ...React.Children.toArray(updated.props.children),
      isolate(h(PerformerDetailSync, { key: 'mc-detail-sync', performerId }))
    );
  });
})(globalThis);
