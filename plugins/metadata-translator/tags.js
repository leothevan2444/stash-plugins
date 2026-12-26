(function (root) {
  'use strict';
  root.MetadataTranslator.installTags = function installTags(context) {
    const { api, React, h, helpers, store, SceneActionsProvider, SceneActions, SceneFeedback } = context;
    const useRevision = helpers.createRevisionHook(React, store);
    const { Button } = api.libraries.Bootstrap;

    // Keep native links, hierarchy icons and popovers. Never change the tag
    // passed to URL builders, editors, filters, selection or merge dialogs.
    function useTags(tags, detail = false) {
      useRevision();
      const route = api.libraries.ReactRouterDOM.useLocation();
      const signature = JSON.stringify(tags.map(tag => [tag.id, tag.name, detail && tag.description]));
      React.useEffect(() => {
        if (!store.state.config || !store.tagFields().length) return;
        const releases = tags.map(tag => store.watch(Symbol(), tag, detail ? ['name', 'description'] : ['name']));
        return () => releases.forEach(release => release());
      }, [signature, route.key, route.pathname, store.state.generation, !!store.state.config, detail]);
    }

    function name(tag) {
      return store.tagFields().includes('name') ? store.text(tag, 'name') : tag.name;
    }
    context.tagPresentation = { useTags, name };
    function TagName({ tag, children }) {
      useTags([tag]);
      const text = name(tag);
      return text === tag.name ? children : h('span', { title: tag.name }, text);
    }
    api.patch.before('TagCard.Details', (props, ...rest) => {
      const tag = props.tag;
      useTags(tag?.description ? [tag] : [], true);
      if (!tag || !store.tagFields().includes('description')) return [props, ...rest];
      const description = store.text(tag, 'description');
      return [description === tag.description ? props : { ...props, tag: { ...tag, description } }, ...rest];
    });
    api.patch.after('TagCard.Title', ({ tag }, ...rest) =>
      tag?.id ? h(TagName, { tag }, rest.at(-1)) : rest.at(-1));
    api.patch.after('TagLink', ({ tag }, ...rest) => {
      function visit(node) {
        if (node === tag.name) return h(TagName, { tag }, node);
        if (!React.isValidElement(node) || !node.props.children) return node;
        return React.cloneElement(node, null, React.Children.map(node.props.children, visit));
      }
      return tag?.id && tag.name ? visit(rest.at(-1)) : rest.at(-1);
    });

    function Table({ table }) {
      const { tags } = table.props;
      useTags(tags);
      const rows = tags.map(tag => {
        const text = name(tag);
        return text === tag.name ? tag : { ...tag, name: text };
      });
      return React.cloneElement(table, { tags: rows });
    }
    api.patch.after('TagList', (_props, ...rest) => {
      const table = rest.at(-1);
      // The read-only table has selection props and no grid zoom index.
      return Array.isArray(table?.props?.tags) && table.props.onSelectChange && !('zoomIndex' in table.props)
        ? h(Table, { table }) : table;
    });

    function DeleteTag() {
      const { openDelete, action } = React.useContext(context.SceneActionContext);
      const intl = api.libraries.Intl.useIntl();
      const label = intl.locale.startsWith('zh') ? '删除标签译文' : 'Delete tag translations';
      return h(Button, { variant: 'secondary', className: 'minimal', disabled: action.busy, title: label, 'aria-label': label, onClick: openDelete },
        h(api.components.Icon, { icon: api.libraries.FontAwesomeSolid.faTrash }));
    }

    function Page({ tag, children }) {
      useRevision();
      if (!store.tagFields().length) return children;
      const text = name(tag);
      const description = store.tagFields().includes('description') ? store.text(tag, 'description') : tag.description;
      function visit(node) {
        if (!React.isValidElement(node)) return node;
        const p = node.props;
        if (p.classNamePrefix === 'tag' && p.name === tag.name) {
          return React.cloneElement(node, { name: text });
        }
        if (p.tag?.id === tag.id && !p.onSubmit && !p.onSave && (Object.hasOwn(p, 'fullWidth') || Object.keys(p).length === 1)) {
          return React.cloneElement(node, { tag: { ...p.tag, name: text, description } });
        }
        if (p.onToggleEdit && p.isEditing === false && p.objectName === tag.name) {
          return h(React.Fragment, null, React.cloneElement(node, { customButtons: h(React.Fragment, null, h(SceneActions), h(DeleteTag), p.customButtons) }), h(SceneFeedback));
        }
        return p.children && typeof p.children !== 'function' ? React.cloneElement(node, null, React.Children.map(p.children, visit)) : node;
      }
      return h(SceneActionsProvider, { scene: tag, tag: true }, visit(children));
    }
    let nativePage = false;
    api.patch.after('TagPage', ({ tag }, ...rest) => {
      nativePage = true;
      return tag?.id ? h(Page, { tag }, rest.at(-1)) : rest.at(-1);
    });

    // Stash v0.31.1 has no TagPage patch point. Read its existing Apollo
    // record and mount siblings only while the matching read-only header exists.
    const { Apollo } = api.libraries;
    const query = Apollo.gql`query TranslatorTagHeader($id: ID!) { findTag(id: $id) { id name description } }`;
    function LegacyHeader({ id }) {
      useRevision();
      const { data } = Apollo.useQuery(query, { variables: { id }, fetchPolicy: 'cache-only' });
      const tag = data?.findTag;
      const [slots, setSlots] = React.useState(null);
      React.useLayoutEffect(() => {
        if (!tag?.name || nativePage) return;
        let active;
        function release() {
          if (!active) return;
          active.title.remove(); active.description.remove(); active.actions.remove();
          active = null;
        }
        function scan() {
          const head = document.querySelector('#tag-page .detail-header:not(.edit) .tag-head');
          const title = head?.querySelector('h2 .tag-name');
          const description = head?.querySelector('.detail-item-value.description');
          const toolbar = head?.querySelector('.details-edit');
          if (active && active.title.isConnected && active.actions.isConnected && title === active.original &&
              description === active.originalDescription && title.textContent === tag.name) return;
          if (active) { release(); setSlots(null); }
          if (!toolbar || !title || title.textContent !== tag.name || toolbar.querySelector('.mt-tag-actions') || nativePage) return;
          active = { original: title, originalDescription: description, title: document.createElement('span'),
            description: document.createElement('span'), actions: document.createElement('span') };
          active.actions.className = 'mt-tag-actions';
          title.after(active.title); description?.after(active.description); toolbar.prepend(active.actions);
          setSlots(active);
        }
        const observer = new MutationObserver(scan);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        scan();
        return () => { observer.disconnect(); release(); };
      }, [id, tag?.name, tag?.description]);
      const translated = tag && name(tag);
      const description = tag && store.tagFields().includes('description') ? store.text(tag, 'description') : tag?.description;
      React.useLayoutEffect(() => {
        if (!slots || !tag) return;
        slots.original.classList.toggle('mt-tag-original', translated !== tag.name);
        slots.originalDescription?.classList.toggle('mt-tag-original', description !== tag.description);
        return () => {
          slots.original.classList.remove('mt-tag-original');
          slots.originalDescription?.classList.remove('mt-tag-original');
        };
      }, [slots, tag, translated, description]);
      if (!slots || !tag) return null;
      const portal = api.ReactDOM.createPortal;
      return h(SceneActionsProvider, { scene: tag, tag: true },
        portal(translated !== tag.name ? h('span', { title: tag.name }, translated) : null, slots.title),
        portal(description !== tag.description ? description : null, slots.description),
        portal(h(React.Fragment, null, h(SceneActions), h(DeleteTag), h(SceneFeedback)), slots.actions));
    }
    context.TagHeader = function TagHeader() {
      useRevision();
      const id = /^\/tags\/(\d+)(?:\/|$)/.exec(api.libraries.ReactRouterDOM.useLocation().pathname)?.[1];
      return id && !nativePage && store.tagFields().length ? h(LegacyHeader, { key: id, id }) : null;
    };
  };
})(globalThis);
