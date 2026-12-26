(function (root) {
  'use strict';
  root.MetadataTranslator.installTagFilters = function ({ api, React, h, store, tagPresentation }) {
    if (!tagPresentation || !root.MutationObserver) return;
    const { useTags, name } = tagPresentation;
    const { Apollo, Intl } = api.libraries;
    const editor = ['tags', 'scene_tags', 'performer_tags', 'parents', 'children']
      .map(type => `.edit-filter-dialog .card[data-type="${type}"] .criterion-editor`).join(',');
    const labels = '.unselected-object-label, .selected-object-label, .excluded-object-label';

    // Stash's sidebar and criterion editor render plain strings without a row
    // patch point. Resolve visible names only from active queries and criteria.
    function usePickerRows(applied) {
      const client = Apollo.useApolloClient();
      const heading = Intl.useIntl().formatMessage({ id: 'tags' });
      const [rows, setRows] = React.useState([]);
      const enabled = store.tagFields().includes('name');
      const signature = JSON.stringify(applied);
      React.useEffect(() => {
        if (!enabled || !client.getObservableQueries) { setRows([]); return; }
        let timer;
        let previous = new Map();
        function scan() {
          const sections = [...document.querySelectorAll('.sidebar-list-filter')].filter(section =>
            section.querySelector('.collapse-header .collapse-button')?.textContent.trim() === heading);
          sections.push(...document.querySelectorAll(editor));
          const nodes = sections.flatMap(section => [...section.querySelectorAll(labels)])
            .filter(node => node.parentElement.getClientRects().length && !node.closest('.modifier-object'));
          const next = [];
          if (nodes.length) {
            const matches = new Map();
            function add(tag) {
              if (!tag?.id || !tag.name) return;
              const old = matches.get(tag.name);
              matches.set(tag.name, old === undefined || old?.id === tag.id ? tag : null);
            }
            applied.forEach(add);
            for (const query of client.getObservableQueries().values()) {
              if (query.queryName !== 'FindTagsForSelect') continue;
              query.getLastResult?.()?.data?.findTags?.tags?.forEach(add);
            }
            for (const node of nodes) {
              // A selected item can outlive the query that supplied it.
              const label = node.textContent;
              const tag = matches.has(label) ? matches.get(label)
                : !node.classList.contains('unselected-object-label') && previous.get(label);
              if (tag) next.push({ node, tag });
            }
          }
          previous = new Map(next.map(({ tag }) => [tag.name, tag]));
          setRows(old => old.length === next.length && next.every(({ node, tag }, i) =>
            old[i].node === node && old[i].tag.id === tag.id && old[i].tag.name === tag.name) ? old : next);
        }
        function schedule() {
          clearTimeout(timer);
          timer = setTimeout(scan, 180);
        }
        // Bootstrap mounts dialogs under body. Observe only direct mounts
        // there, and watch picker contents inside sidebars and filter dialogs.
        const scope = '.sidebar, .edit-filter-dialog';
        const contents = new MutationObserver(records => {
          if (records.some(r => r.type === 'characterData' ||
            [...r.addedNodes, ...r.removedNodes].some(n => !n.classList?.contains('mt-filter-name')))) schedule();
        });
        function observe() {
          contents.disconnect();
          document.querySelectorAll(scope).forEach(node =>
            contents.observe(node, { childList: true, characterData: true, subtree: true }));
          schedule();
        }
        const mounts = new MutationObserver(observe);
        mounts.observe(document.body, { childList: true });
        observe();
        return () => { clearTimeout(timer); contents.disconnect(); mounts.disconnect(); };
      }, [client, heading, enabled, signature]);
      return rows;
    }

    function Filters({ element }) {
      const props = element.props;
      const applied = [];
      for (const c of props.criteria) {
        if (c.criterionOption?.inputType !== 'tags') continue;
        for (const item of [...(c.value?.items || []), ...(c.value?.excluded || [])]) {
          if (item.id && item.label) applied.push({ id: item.id, name: item.label });
        }
      }
      const rows = usePickerRows(applied);
      useTags([...applied, ...rows.map(row => row.tag)]);
      const translations = rows.map(row => name(row.tag));
      React.useLayoutEffect(() => {
        const cleanups = [];
        rows.forEach(({ node, tag }, i) => {
          const text = translations[i];
          if (text === tag.name || !node.isConnected || node.textContent !== tag.name) return;
          const span = document.createElement('span');
          span.className = 'mt-filter-name';
          span.title = tag.name;
          span.textContent = text;
          if (node.classList.contains('unselected-object-label')) {
            const original = document.createElement('small');
            original.className = 'text-muted ml-1';
            original.textContent = tag.name;
            span.append(original);
          }
          node.after(span);
          node.classList.add('mt-filter-original');
          cleanups.push(() => { span.remove(); node.classList.remove('mt-filter-original'); });
        });
        return () => cleanups.forEach(cleanup => cleanup());
      }, [rows, JSON.stringify(translations)]);
      if (!applied.length || !store.state.show || !store.tagFields().includes('name')) return element;
      // Only the renderer sees the localized copy. Edit/remove handlers receive
      // the original criterion, including its identity and serialized labels.
      const originals = new Map();
      const localize = item => ({ ...item, label: name({ id: item.id, name: item.label }) });
      const criteria = props.criteria.map(c => {
        if (c.criterionOption?.inputType !== 'tags' || !Array.isArray(c.value?.items) || !c.clone) return c;
        const copy = c.clone();
        copy.value = { ...c.value, items: c.value.items.map(localize), excluded: c.value.excluded?.map(localize) };
        originals.set(copy, c);
        return copy;
      });
      const forward = fn => fn && ((c, ...args) => fn(originals.get(c) || c, ...args));
      return React.cloneElement(element, { criteria, onEditCriterion: forward(props.onEditCriterion), onRemoveCriterion: forward(props.onRemoveCriterion) });
    }

    function visit(node) {
      if (!React.isValidElement(node)) return node;
      const p = node.props;
      if (Array.isArray(p.criteria) && p.onEditCriterion && p.onRemoveCriterion) return h(Filters, { element: node });
      return p.children && typeof p.children !== 'function' ? React.cloneElement(node, null, React.Children.map(p.children, visit)) : node;
    }
    for (const type of ['Scene', 'SceneMarker', 'Performer', 'Image', 'Gallery', 'Tag', 'Studio', 'Group']) {
      api.patch.after(`Filtered${type}List`, (_props, ...rest) => visit(rest.at(-1)));
    }
  };
})(globalThis);
