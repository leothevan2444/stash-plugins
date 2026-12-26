(function (root, factory) {
  const helpers = factory();
  if (typeof module === 'object' && module.exports) module.exports = helpers;
  else root.MetadataTranslator = helpers;
})(globalThis, function () {
  'use strict';
  // Mirrors Stash Interface > Basic settings > Language; browser tests compare every option.
  const languages = [
    ["af-ZA", "Afrikaans (Preview)"],
    ["ar", "Arabic (Preview)"],
    ["bg-BG", "Bulgarian (Preview)"],
    ["bn-BD", "বাংলা (বাংলাদেশ) (Preview)"],
    ["ca-ES", "Catalan (Preview)"],
    ["cs-CZ", "Čeština (Česko)"],
    ["da-DK", "Dansk (Danmark)"],
    ["de-DE", "Deutsch (Deutschland)"],
    ["en-GB", "English (United Kingdom)"],
    ["en-US", "English (United States)"],
    ["et-EE", "Eesti"],
    ["fa-IR", "فارسی (ایران) (Preview)"],
    ["fi-FI", "Suomi"],
    ["fr-FR", "Français (France)"],
    ["hi-IN", "हिन्दी (Preview)"],
    ["hr-HR", "Hrvatski (Preview)"],
    ["id-ID", "Indonesian (Preview)"],
    ["hu-HU", "Magyar (Preview)"],
    ["it-IT", "Italiano"],
    ["ja-JP", "日本語 (日本)"],
    ["ko-KR", "한국어 (대한민국)"],
    ["lv-LV", "Latviešu (Preview)"],
    ["lt-LT", "Lithuanian (Preview)"],
    ["nb-NO", "Norsk bokmål"],
    ["nn-NO", "Nynorsk (Preview)"],
    ["nl-NL", "Nederlands (Nederland)"],
    ["pl-PL", "Polski"],
    ["pt-BR", "Português (Brasil)"],
    ["ro-RO", "Română (Preview)"],
    ["ru-RU", "Русский (Россия)"],
    ["es-ES", "Español (España)"],
    ["sk-SK", "Slovenčina (Preview)"],
    ["sv-SE", "Svenska"],
    ["tr-TR", "Türkçe (Türkiye)"],
    ["th-TH", "ภาษาไทย (ไทย)"],
    ["uk-UA", "Ukrainian (Україна)"],
    ["ur-PK", "Urdu (Preview)"],
    ["vi-VN", "Tiếng Việt (Preview)"],
    ["zh-TW", "繁體中文 (台灣)"],
    ["zh-CN", "简体中文 (中国)"],
  ];
  function locale(value) {
    const raw = String(value || '').replaceAll('_', '-');
    let tag;
    try { tag = Intl.getCanonicalLocales(raw)[0]; } catch { throw new Error('Enter a valid BCP 47 language.'); }
    if (!tag || ['und', 'mul', 'zxx'].includes(tag)) throw new Error('Select a target language.');
    if (/^zh(?:-|$)/i.test(tag) && !/-Han[st](?:-|$)/i.test(tag)) return /^zh-(TW|HK|MO)$/i.test(tag) ? 'zh-Hant' : 'zh-Hans';
    return tag;
  }
  // SHA-256 is available on plain HTTP as well as secure contexts. TextEncoder
  // preserves the exact UTF-8 source bytes used by the backend.
  function hash(text) {
    const bytes = new TextEncoder().encode(text);
    const length = Math.ceil((bytes.length + 9) / 64) * 64;
    const data = new Uint8Array(length); data.set(bytes); data[bytes.length] = 128;
    const view = new DataView(data.buffer);
    view.setUint32(length - 8, Math.floor(bytes.length / 0x20000000)); view.setUint32(length - 4, bytes.length * 8 >>> 0);
    const k = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const state = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const rotate = (x, n) => x >>> n | x << 32 - n;
    const w = new Uint32Array(64);
    for (let offset = 0; offset < length; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i++) { const a = w[i - 15], b = w[i - 2]; w[i] = (w[i - 16] + (rotate(a, 7) ^ rotate(a, 18) ^ a >>> 3) + w[i - 7] + (rotate(b, 17) ^ rotate(b, 19) ^ b >>> 10)) >>> 0; }
      let [a,b,c,d,e,f,g,h] = state;
      for (let i = 0; i < 64; i++) { const t1 = (h + (rotate(e,6)^rotate(e,11)^rotate(e,25)) + (e&f^~e&g) + k[i] + w[i]) >>> 0; const t2 = ((rotate(a,2)^rotate(a,13)^rotate(a,22)) + (a&b^a&c^b&c)) >>> 0; h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0; }
      [a,b,c,d,e,f,g,h].forEach((value, i) => { state[i] = (state[i] + value) >>> 0; });
    }
    return state.map(value => value.toString(16).padStart(8, '0')).join('');
  }
  const keyID = key => JSON.stringify([key.entity_type || 'scene', key.entity_id, key.field, key.source_hash, key.target_locale]);
  const labelField = (field, t) => ({
    title: t('Scene title', '影片标题'), details: t('Scene details', '影片简介'),
    name: t('Tag name', '标签名称'), description: t('Tag description', '标签简介'),
  })[field] || field;
  return { locale, hash, keyID, languages, labelField };
});
