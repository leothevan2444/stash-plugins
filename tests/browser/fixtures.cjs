const poster = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#364653"/><path d="M0 300L160 160L280 270L450 100L640 260V360H0" fill="#798b92"/><circle cx="500" cy="80" r="35" fill="#d6b67c"/></svg>');
function scene(id, overrides = {}) {
  return {
    __typename: 'Scene', id, title: `Example film ${id}`, code: `ABP-${100 + Number(id)}`,
    details: 'Original scene details', director: '', urls: [],
    created_at: '2026-01-20T00:00:00Z', updated_at: '2026-01-21T00:00:00Z',
    captions: [], sceneStreams: [], custom_fields: {}, play_history: [], o_history: [], last_played_at: null, date: '2026-01-20', production_date: null,
    rating100: 80, o_counter: 0, organized: false, interactive: false, interactive_speed: null,
    resume_time: 15, play_duration: 0, play_count: 0,
    files: [{ __typename: 'VideoFile', id: `file-${id}`, path: `/data/example-${id}.mp4`, basename: `example-${id}.mp4`,
      parent_folder_id: null, zip_file_id: null, mod_time: '2026-01-20T00:00:00Z', size: 1024 * 1024,
      format: 'mov,mp4,m4a,3gp,3g2,mj2', duration: 7200, video_codec: 'h264', audio_codec: 'aac',
      width: 1920, height: 1080, frame_rate: 24, bit_rate: 2000000, fingerprints: [], interactive: false,
      created_at: '2026-01-20T00:00:00Z', updated_at: '2026-01-20T00:00:00Z', captions: [] }],
    paths: { __typename: 'ScenePathsType', screenshot: poster, preview: '/fixture-preview.mp4',
      stream: '/fixture-stream.mp4', webp: poster, vtt: '', sprite: poster, funscript: null,
      interactive_heatmap: null, caption: null },
    scene_markers: [], galleries: [], groups: [], tags: [], stash_ids: [],
    studio: { __typename: 'Studio', id: 'studio', name: 'Example Studio', image_path: null },
    performers: ['Actor A', 'Actor B', 'Actor C'].map((name, index) => ({ __typename: 'Performer',
      id: `performer-${index}`, name, disambiguation: null, gender: 'FEMALE', favorite: false, image_path: null, alias_list: index === 0 ? ['俳優 A', 'Actor A', '俳優 A', ' '] : [],
      urls: [], tags: [], stash_ids: [], custom_fields: {}, birthdate: null, scene_count: 1, image_count: 0, gallery_count: 0, group_count: 0 })),
    ...overrides,
  };
}
const scenes = [
  scene('1', { groups: [{ scene_index: 2, group: { __typename: 'Group', id: 'series-1', name: 'Example Series', aliases: 'Series alias', tags: [], scenes: [], containing_groups: [], sub_group_count: 0, synopsis: '', urls: [], front_image_path: null, back_image_path: null, studio: null } }] }),
  scene('2', { code: 'MIDV-577', title: '', performers: [], rating100: null }),
  scene('3', { code: null, title: 'Uncoded scene', performers: [] }),
  scene('4', { code: 'LONG-1234567890-EXTRA-LONG-CODE', title: 'A very long original title '.repeat(8), performers: [{ __typename: 'Performer', alias_list: [], urls: [], tags: [], stash_ids: [], custom_fields: {}, birthdate: null, scene_count: 1, image_count: 0, gallery_count: 0, group_count: 0, id: 'long-name', name: 'A very long performer name '.repeat(5), disambiguation: null, gender: 'FEMALE', favorite: false, image_path: null }] }),
];
function performer(id, overrides = {}) {
  return {
    __typename: 'Performer',
    id: String(id),
    name: `Performer ${id}`,
    disambiguation: null,
    urls: [],
    gender: 'FEMALE',
    birthdate: '1998-05-10',
    ethnicity: null,
    country: 'JP',
    eye_color: null,
    height_cm: null,
    measurements: null,
    fake_tits: null,
    penis_length: null,
    circumcised: null,
    career_start: null,
    career_end: null,
    tattoos: null,
    piercings: null,
    alias_list: [],
    favorite: false,
    ignore_auto_tag: false,
    image_path: poster,
    scene_count: 3,
    image_count: 0,
    gallery_count: 0,
    group_count: 0,
    performer_count: 0,
    o_counter: 0,
    tags: [],
    stash_ids: [],
    rating100: null,
    details: '',
    death_date: null,
    hair_color: null,
    weight: null,
    custom_fields: {},
    ...overrides,
  };
}
const performers = [
  performer('1', { name: 'Actor A', alias_list: ['俳優 A'] }),
  performer('2', { name: 'Actor B', rating100: 90 }),
  performer('3', { name: 'Unmatched Actor' }),
];
async function mockLibrary(page, options = {}) {
  // Keep the real application and plugin loader; replace only browser responses.
  // Synthetic covers prevent screenshots from containing private media artwork.
  const performerList = options.performers || performers;
  await page.route('**/graphql', async route => {
    const body = route.request().postDataJSON();
    const response = await route.fetch();
    const result = await response.json();
    if (Array.isArray(result.data?.plugins)) {
      // Enable translation only in tests that mock every Translator operation.
      if (!options.withTranslator) result.data.plugins = result.data.plugins.filter(plugin => plugin.id !== 'metadata-translator');
      if (options.withoutJAV) result.data.plugins = result.data.plugins.filter(plugin => plugin.id !== 'jav-enhancer');
      if (!options.withWhisper) result.data.plugins = result.data.plugins.filter(plugin => plugin.id !== 'whisperjav-headless-companion');
      if (!options.withMoji) result.data.plugins = result.data.plugins.filter(plugin => plugin.id !== 'moji-companion');
      if (options.reversePlugins) result.data.plugins.reverse();
    }
    if (result.data?.configuration?.interface) {
      // A fresh CI instance has unread native release notes. Suppress only this
      // unrelated startup dialog in synthetic responses, without changing host settings.
      result.data.configuration.ui = { ...result.data.configuration.ui, lastNoteSeen: '9999-12-31' };
      if (typeof options.siteTitle === 'string') result.data.configuration.ui.title = options.siteTitle;
      result.data.configuration.interface.language = options.interfaceLanguage || 'en-GB';
      result.data.configuration.interface.wallShowTitle = false;
      result.data.configuration.interface.wallPlayback = 'image';
      result.data.configuration.interface.showStudioAsText = true;
    }
    if (result.data?.configuration && options.mojiConfig) {
      result.data.configuration.plugins = {
        ...(result.data.configuration.plugins || {}),
        'moji-companion': options.mojiConfig,
      };
    }
    if (result.data?.configuration && options.javConfig) {
      result.data.configuration.plugins = {
        ...(result.data.configuration.plugins || {}), 'jav-enhancer': options.javConfig,
      };
    }
    if (result.data && Object.hasOwn(result.data, 'findScene')) {
      const found = scenes.find(scene => scene.id === String(body.variables?.id));
      result.data.findScene = found ? { ...found, ...options.sceneOverrides?.[found.id] } : null;
    }
    if (result.data?.findScenes) {
      const perPage = body.variables?.filter?.per_page || 25;
      const currentPage = body.variables?.filter?.page || 1;
      const query = body.variables?.filter?.q || '';
      const matching = query ? scenes.filter(s => `${s.code} ${s.title}`.toLowerCase().includes(query.toLowerCase())) : scenes;
      result.data.findScenes = { ...result.data.findScenes,
        count: matching.length, filesize: matching.length * 1024 * 1024, duration: matching.length * 7200,
        scenes: matching.slice((currentPage - 1) * perPage, currentPage * perPage),
      };
    }
    if (result.data && Object.hasOwn(result.data, 'findPerformer')) {
      result.data.findPerformer = performerList.find(p => p.id === String(body.variables?.id)) || null;
    }
    if (result.data?.findPerformers) {
      const perPage = body.variables?.filter?.per_page || 25;
      const currentPage = body.variables?.filter?.page || 1;
      const query = body.variables?.filter?.q || '';
      const matching = query ? performerList.filter(p => p.name.toLowerCase().includes(query.toLowerCase())) : performerList;
      result.data.findPerformers = {
        ...result.data.findPerformers,
        count: matching.length,
        performers: matching.slice((currentPage - 1) * perPage, currentPage * perPage),
      };
    }
    await route.fulfill({ response, json: result });
  });
  await page.route('**/fixture-stream.mp4', route => route.fulfill({ status: 404, body: '' }));
  await page.route('**/fixture-preview.mp4', route => route.fulfill({ status: 404, body: '' }));
}
module.exports = { mockLibrary, scenes, performer, performers };
