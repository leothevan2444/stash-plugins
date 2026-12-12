const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { sceneMetadata, install } = require('../plugins/jav-enhancer/jav-enhancer.js');
const h = React.createElement;

function fixture(overrides = {}) {
  return { id: '1', code: ' ABP-123 ', title: 'Original title', date: '2026-01-20',
    performers: [{ id: 'a', name: 'Actor A' }, { id: 'b', name: 'Actor B' }, { id: 'c', name: 'Actor C' }], ...overrides };
}
function api() {
  const patches = {};
  const links = [];
  function Link(props) { links.push(props); return h('a', { href: props.to, onClick: props.onClick }, props.children); }
  const value = { React, libraries: { ReactRouterDOM: { Link } }, patch: { after(name, fn) { (patches[name] ||= []).push(fn); } } };
  assert.equal(install(value), true);
  return { value, patches, links };
}

test('only non-empty string codes activate enhancement', () => {
  for (const scene of [undefined, {}, { code: null }, { code: '' }, { code: ' \n\t ' }, { code: 123 }]) {
    assert.equal(sceneMetadata(scene), null);
  }
  assert.equal(sceneMetadata(fixture()).code, 'ABP-123');
});

test('performers keep order, trim names, ignore empty entries and expose a full tooltip', () => {
  const scene = fixture({ performers: [null, { name: ' ' }, { id: '1', name: ' 俳優 A ' }, { id: '2', name: 'Actor B' }, { id: '3', name: 'Actor C' }] });
  const original = structuredClone(scene);
  const metadata = sceneMetadata(scene);
  assert.deepEqual(metadata.performers.map(p => p.id), ['1', '2']);
  assert.equal(metadata.fullNames, '俳優 A · Actor B · Actor C');
  assert.equal(metadata.remaining, 1);
  assert.equal(metadata.allPerformers.length, 3);
  assert.deepEqual(scene, original);
});

test('missing title and zero or one performer are valid', () => {
  for (const performers of [undefined, null, []]) {
    const metadata = sceneMetadata(fixture({ title: null, performers }));
    assert.equal(metadata.title, '');
    assert.equal(metadata.fullNames, '');
    assert.equal(metadata.remaining, 0);
  }
  assert.equal(sceneMetadata(fixture({ performers: [{ name: 'Actor A' }] })).fullNames, 'Actor A');
});

test('registration is idempotent, including a new installer loaded in the same page', () => {
  const { value, patches } = api();
  assert.equal(install(value), false);
  delete require.cache[require.resolve('../plugins/jav-enhancer/jav-enhancer.js')];
  assert.equal(require('../plugins/jav-enhancer/jav-enhancer.js').install(value), false);
  assert.deepEqual(Object.keys(patches), ["SceneCard.Image", "SceneCard.Details", "SceneCard", "SceneList", "ScenePage"]);
  assert.deepEqual(Object.values(patches).map(list => list.length), [1, 1, 1, 2, 1]);
});

test('grid adds text without replacing native content or mutating the scene', () => {
  const { patches } = api();
  const original = h('span', { 'data-native': 'preview' }, 'Preview');
  const scene = fixture({ rating100: 80 });
  const output = patches['SceneCard.Image'][0]({ scene }, {}, original);
  const markup = renderToStaticMarkup(output);
  assert.match(markup, /data-native="preview"/);
  assert.match(markup, /jav-grid-overlay-rated/);
  assert.match(markup, /ABP-123/);
  assert.match(markup, /jav-grid-date/);
  assert.match(markup, /2026-01-20/);
  assert.doesNotMatch(markup, /Actor A|jav-grid-performers/);
  assert.equal(patches['SceneCard.Image'][0]({ scene: fixture({ code: '' }) }, original), original);
});

test('list preserves native links and columns while limiting the existing performer cell', () => {
  const { patches } = api();
  const scenes = [fixture(), fixture({ id: '2', code: '', title: 'Unchanged' })];
  const selectedColumns = ['title', 'performers'];
  const renderCell = (column, scene) => column.value === 'title'
    ? h('a', { href: `/scenes/${scene.id}?queue=preserved` }, scene.title)
    : h('ul', null, scene.performers.map(p => h('li', { key: p.id }, h('a', { href: `/performers/${p.id}` }, p.name))));
  function ListTable(props) {
    assert.equal(props.columns, selectedColumns);
    return h('table', null, h('tbody', null, props.items.map(scene => h('tr', { key: scene.id }, props.columns.map(value =>
      h('td', { key: value }, props.renderCell({ value }, scene, 0)))))));
  }
  function SceneListTable() { return h(ListTable, { columns: selectedColumns, items: scenes, renderCell }); }
  const original = h(SceneListTable, { key: 'native-key' });
  const patch = patches.SceneList[0];
  const first = patch({ filter: { displayMode: 1 } }, {}, original);
  const second = patch({ filter: { displayMode: 1 } }, {}, original);
  assert.equal(first.type, second.type);
  assert.equal(first.key, original.key);
  const markup = renderToStaticMarkup(first);
  assert.match(markup, /href="\/scenes\/1\?queue=preserved"/);
  assert.match(markup, /jav-list-heading/);
  assert.match(markup, /href="\/performers\/a"/);
  assert.match(markup, />\+1</);
  assert.match(markup, /href="\/scenes\/2\?queue=preserved">Unchanged/);
  assert.equal(patch({ filter: { displayMode: 0 } }, original), original);
  assert.equal(patch({ filter: { displayMode: 3 } }, original), original);
});

test('wall enhances only the footer and preserves the media, checkbox and link handlers', () => {
  const { patches } = api();
  let renderedLinkHandler;
  const handleClick = () => {};
  const scene = fixture();
  function WallItem(props) {
    return h('div', { className: 'wall-item', style: { width: 300 }, onClick: handleClick },
      h('input', { type: 'checkbox', readOnly: true }), h('video', { src: '/preview.mp4', muted: true }),
      h('div', { className: 'lineargradient' }, h('footer', { className: 'wall-item-footer' },
        h(Link, { to: props.photo.link, onClick: handleClick }, h('span', null, scene.title), h('span', null, 'Native performers'), h('div', null, scene.date)))));
  }
  function Link(props) { renderedLinkHandler = props.onClick; return h('a', { href: props.to }, props.children); }
  function Gallery(props) { return props.renderImage({ photo: { scene, link: '/scenes/1?queue=preserved' } }); }
  function Wall() { return h('div', { className: 'scene-wall' }, h(Gallery, { renderImage: props => h(WallItem, props) })); }
  function WallPanel() { return h(Wall); }
  const output = patches.SceneList[1]({ filter: { displayMode: 2 } }, {}, h(WallPanel));
  const markup = renderToStaticMarkup(output);
  assert.match(markup, /jav-wall-item/);
  assert.match(markup, /src="\/preview.mp4"/);
  assert.match(markup, /type="checkbox"/);
  assert.match(markup, /href="\/scenes\/1\?queue=preserved"/);
  assert.match(markup, /jav-original-title/);
  assert.match(markup, /2026-01-20/);
  assert.match(markup, /class="jav-wall-meta"/);
  assert.match(markup, /Actor A, Actor B, Actor C/);
  assert.doesNotMatch(markup, /jav-performer-more/);
  assert.equal(renderedLinkHandler, handleClick);
});

test('grid swaps the date for all performer links while preserving native details', () => {
  const { patches, links } = api();
  const scene = fixture();
  const original = h('div', { className: 'scene-card__details' },
    h('span', { className: 'scene-card__date' }, scene.date),
    h('span', { className: 'file-path' }, '/data/original.mp4'),
    h('div', { className: 'scene-card__description' }, 'Original details'));
  const patch = patches['SceneCard.Details'][0];
  const markup = renderToStaticMarkup(patch({ scene }, {}, original));
  assert.doesNotMatch(markup, /2026-01-20|scene-card__date|\+1/);
  assert.match(markup, /title="Actor A, Actor B, Actor C"/);
  assert.match(markup, /href="\/performers\/c">Actor C/);
  assert.match(markup, /\/data\/original.mp4/);
  assert.match(markup, /Original details/);
  let prevented = false, stopped = false;
  const event = { preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } };
  links[0].onClick(event);
  assert.equal(stopped, true);
  assert.equal(prevented, false);
  links.length = 0;
  renderToStaticMarkup(patch({ scene, selecting: true }, {}, original));
  stopped = false;
  links[0].onClick(event);
  assert.equal(prevented, true);
  assert.equal(stopped, false);
  assert.equal(patch({ scene: fixture({ code: '' }) }, {}, original), original);
  assert.doesNotMatch(renderToStaticMarkup(patch({ scene: fixture({ performers: [] }) }, {}, original)), /jav-grid-performers/);
});

test('coded grid scenes without a title omit the native filename fallback', () => {
  const { patches } = api();
  const original = h('div', { className: 'scene-card', title: 'filename.mp4' });
  const patch = patches.SceneCard[0];
  const output = patch({ scene: fixture({ title: ' ' }) }, {}, original);
  assert.equal(output.props.title, '');
  assert.match(output.props.className, /jav-grid-no-title/);
  assert.equal(patch({ scene: fixture() }, {}, original), original);
  assert.equal(patch({ scene: fixture({ code: null, title: '' }) }, {}, original), original);
});

test('selection mode leaves unselected card metadata unchanged and flags only selected codes', () => {
  const { patches } = api();
  const patch = patches['SceneCard.Image'][0];
  for (const rating100 of [null, 80]) {
    const scene = fixture({ rating100 });
    const original = h('span', null, 'Native preview');
    const render = props => renderToStaticMarkup(patch({ scene, ...props }, {}, original));
    const home = render({});
    assert.equal(render({ onSelectedChanged() {}, selecting: false }), home);
    assert.equal(render({ onSelectedChanged() {}, selecting: true, selected: false }), home);
    assert.equal(render({ selected: true }), home);
    const selected = render({ onSelectedChanged() {}, selecting: true, selected: true });
    assert.match(selected, /class="jav-grid-code jav-code jav-grid-code-selected"/);
    assert.equal(selected.replace(' jav-grid-code-selected', ''), home);
  }
});

test('only coded selectable cards get the selected visual treatment without replacing children', () => {
  const { patches } = api();
  const children = h('input', { type: 'checkbox', checked: true, readOnly: true });
  const original = h('div', { className: 'scene-card', title: 'Original title' }, children);
  const patch = patches.SceneCard[0];
  const props = { scene: fixture(), onSelectedChanged() {}, selecting: true, selected: true };
  const selected = patch(props, {}, original);
  assert.match(selected.props.className, /jav-grid-card-selected/);
  assert.equal(selected.props.children, children);
  assert.equal(selected.props.title, original.props.title);
  assert.equal(patch({ ...props, scene: fixture({ code: '' }) }, {}, original), original);
  assert.equal(patch({ ...props, selected: false }, {}, original), original);
  assert.equal(patch({ ...props, onSelectedChanged: undefined }, {}, original), original);
});

test('detail enhancement preserves native controls and metadata without adding copy or relations UI', () => {
  const { patches } = api();
  const scene = fixture({
    performers: [{ id: 'a', name: 'Actor A', alias_list: ['Actor A', ' Japanese name ', 'Japanese name', '', null] }],
    groups: [{ group: { id: 'series', name: 'Example series' }, scene_index: 0 }],
  });
  const snapshot = structuredClone(scene);
  const onClick = () => {};
  const toolbar = h('button', { onClick, 'data-native': 'action' }, 'Edit');
  function NativePlayer() { return h('video', { src: '/original.mp4' }); }
  const player = h(NativePlayer);
  const original = h(React.Fragment, null,
    h('div', { className: 'scene-tabs' },
      h('div', { className: 'scene-header-container' },
        h('a', { href: '/studios/studio' }, 'Native studio'),
        h('h3', { className: 'scene-header' }, scene.title)),
      h('div', { className: 'scene-subheader' }, 'Native date and resolution'), toolbar), player);
  const patch = patches.ScenePage[0];
  const output = patch({ scene }, {}, original);
  const markup = renderToStaticMarkup(output);
  assert.match(markup, /class="jav-detail-code"[^>]*>ABP-123/);
  assert.match(markup, /class="jav-detail-title"[^>]*>Original title/);
  assert.doesNotMatch(markup, /jav-detail-copy|jav-detail-relations|jav-detail-aliases|href="\/performers\/|href="\/groups\//);
  assert.match(markup, /Native date and resolution/);
  assert.match(markup, /href="\/studios\/studio"/);
  assert.match(markup, /data-native="action"/);
  assert.equal(output.props.children[1].type, player.type);
  assert.equal(output.props.children[1].props, player.props);
  assert.deepEqual(scene, snapshot);
  assert.equal(patch({ scene: fixture({ code: '' }) }, {}, original), original);
  assert.equal(patch({ scene: null }, {}, original), original);
});

test('detail enhancement preserves arbitrary native title children through React composition', () => {
  const { patches } = api();
  function Frame({ children }) { return children; }
  function NativeTitle({ text }) { return h('span', { 'data-native-title': true }, text); }
  const title = h(NativeTitle, { text: 'Native title representation' });
  const tree = h(Frame, null, h('h3', { className: 'scene-header' }, title));
  const output = patches.ScenePage[0]({ scene: fixture() }, {}, tree);
  const identity = React.Children.toArray(output.props.children)[0].props.children;
  const children = React.Children.toArray(identity.props.children);
  assert.equal(children[1].props.children, title);
  assert.match(renderToStaticMarkup(output), /Native title representation/);
});


test('native document title templates preserve suffixes and only deduplicate complete codes', () => {
  const { titleTemplate } = require('../plugins/jav-enhancer/document-title.js');
  assert.equal(titleTemplate('ABP-101', 'Example title', 'Library', 'Scenes'), 'ABP-101 · %s | Scenes | Library');
  assert.equal(titleTemplate('ABP-101', ['ABP-101', ' · Title'], 'Library', '短片'), '%s | 短片 | Library');
  assert.equal(titleTemplate('ABP-101', 'ABP-101', ''), '%s | Scenes | Stash');
  assert.equal(titleTemplate('ABP-101', 'ABP-1019 title', 'Library'), 'ABP-101 · %s | Scenes | Library');
});


test('browser tab codes default on and respect an explicitly disabled setting', () => {
  const { tabCodeEnabled } = require('../plugins/jav-enhancer/shared.js');
  assert.equal(tabCodeEnabled(), true);
  assert.equal(tabCodeEnabled({}), true);
  assert.equal(tabCodeEnabled({ show_code_in_tab: true }), true);
  assert.equal(tabCodeEnabled({ show_code_in_tab: false }), false);
});
