// The chatbot's full report page (WhatsApp.gs waFullPage_; the owner, 2026-12-08: "full page report full with
// all dashboards and charts"). One tall SVG, 1080 wide, turned into a PNG by wa-card.mjs: a header, then one
// white card per block, in the order the builder sends them.
//
// Blocks (spec.b):
//   { k:'tiles', items:[[label, value, note, tone]] }      tone: up | down | warn | ok | ''
//   { k:'eq',    t, rows:[[op, label, value]] }              op: '' | + | - | =  (the last row is the result)
//   { k:'cols',  t, n?, p?, items:[[label, value, partial?, sub?]] }   columns over time
//   { k:'bars',  t, n?, q?, items:[[label, value]] }        a ranking, largest first (q: quantities)
//   { k:'stack', t, parts:[[key, label, value]], rows:[[label, value]] }  one bar split by stage
//   { k:'periods', t, n?, cur, prev, none, items:[{l, d, v, pv, c|null, rows:[[label, value]]}] }  last week / month / quarter
//   { k:'list',  t, items:[[label, value, note?]] }
// and for the newspaper PDF only (WhatsApp.gs waPaperPage_, spec.paper):
//   { k:'lead',  name, date, h, kick, items:[[icon, kicker, text]] }   the front page: a headline and short stories
//   { k:'cells', t, n?, items:[[label, value]] }            a long list in two columns, read down the first (the cars)
//   { k:'section', t, no }                                  a section's banner; it never ends a page
//   { k:'share', t, n?, pts, legend, kp:[[key, label, pct, amount, [[than what, points, was]]]], items:[[day, date, cash, pos, credit]] }
//
// Chart rules (the dataviz skill): one hue for a single series, its darkest step only on the highlighted
// mark; no dual axis; a value label on the peak and the last column only, every column of a short series;
// the stacked bar has a 2px gap between parts and a legend with each part's label and amount (two of its
// colours sit below 3:1 on white, so they are never the only carrier); text is always in the text inks.
// Time runs from the reading start: right to left in Arabic and Urdu, as the app's own charts do.
// resvg anchors plainly whatever the direction: 'start' is the left edge, 'end' the right edge.

const PW = 1080, PM = 28, PI = 34;
const INK = '#0B3B30', MUTED = '#4A6B62', RULE = '#D5E8E1', BAND = '#E1F5EE', PAGE = '#EDF4F1';
const BRAND = '#085041', PANEL = '#0F6E56', SOFT = '#9FE1CB', BAR = '#1D9E75', BAR_HI = '#085041', BAR_LT = '#A8DCC8';
const TONE = { up: '#127A52', down: '#B3261E', warn: '#A35F00', ok: '#127A52' };
// collection stages, fixed order (validated with the dataviz palette check: CVD and normal-vision pass)
const STAGE = { cash: '#1D9E75', pos: '#F4A11B', credit: '#257de0', dep: '#1D9E75', deputy: '#f47230', pending: '#257de0', moving: '#ee7fac', held: '#6a4ce2', disputed: '#c77700' };
const ACCENT = '#F4A11B', GOLD = '#E0A526', SILVER = '#9AA7A3', BRONZE = '#C17A45';
// gradients and the card shadow, drawn once per page (the owner, 2026-12-14: "attractive designs and visualizations")
const DEFS = '<defs>' +
  '<linearGradient id="gHead" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#063D31"/><stop offset="0.55" stop-color="#085041"/><stop offset="1" stop-color="#138A69"/></linearGradient>' +
  '<linearGradient id="gPanel" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#085041"/><stop offset="1" stop-color="#16936F"/></linearGradient>' +
  '<linearGradient id="gBar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2BB589"/><stop offset="1" stop-color="#178A66"/></linearGradient>' +
  '<linearGradient id="gBarHi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0E6B54"/><stop offset="1" stop-color="#053A2E"/></linearGradient>' +
  '<linearGradient id="gH" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#178A66"/><stop offset="1" stop-color="#2BB589"/></linearGradient>' +
  '<linearGradient id="gHHi" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#053A2E"/><stop offset="1" stop-color="#0E6B54"/></linearGradient>' +
  '<linearGradient id="gTile" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="#FFFFFF"/><stop offset="1" stop-color="#F1F9F5"/></linearGradient>' +
  '<linearGradient id="gHero" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0B5D4B"/><stop offset="0.6" stop-color="#063D31"/><stop offset="1" stop-color="#04271F"/></linearGradient>' +
  '<linearGradient id="gSpark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2BB589" stop-opacity="0.55"/><stop offset="1" stop-color="#2BB589" stop-opacity="0"/></linearGradient>' +
  '<radialGradient id="gGlow"><stop offset="0" stop-color="#F4A11B" stop-opacity="0.9"/><stop offset="1" stop-color="#F4A11B" stop-opacity="0"/></radialGradient>' +
  '<linearGradient id="gPage" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E6F1EC"/><stop offset="1" stop-color="#F3F8F5"/></linearGradient>' +
  '<filter id="sh" x="-5%" y="-5%" width="110%" height="120%"><feDropShadow dx="0" dy="4" stdDeviation="7" flood-color="#0B3B30" flood-opacity="0.10"/></filter>' +
  '<pattern id="pDots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.3" fill="#0B5D4B" fill-opacity="0.07"/></pattern>' +
  '<linearGradient id="gStripe" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#F4A11B"/><stop offset="0.5" stop-color="#2BB589"/><stop offset="1" stop-color="#085041"/></linearGradient>' +
  '<linearGradient id="gBadge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#16936F"/><stop offset="1" stop-color="#053A2E"/></linearGradient>' +
  '</defs>';
// the company logo in the header (the owner, 2026-12-15), read once
import fs from 'node:fs';
let LOGO_B64 = null;
const logoB64 = () => { if (LOGO_B64 == null) { try { LOGO_B64 = fs.readFileSync(new URL('../assets/mail-logo.png', import.meta.url)).toString('base64'); } catch (e) { LOGO_B64 = ''; } } return LOGO_B64; };
const FONTS = ['Noto Sans Arabic', 'Noto Naskh Arabic', 'Noto Sans', 'Tahoma', 'Segoe UI', 'DejaVu Sans', 'sans-serif'];

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// the VM's fonts have no emoji, no '·' and no '/': emoji go, '·' becomes spaces, '/' a dot; WhatsApp bold marks go
const clean = (s) => String(s == null ? '' : s)
  .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{25B2}\u{25BC}\u{25AB}]/gu, '')
  .replace(/\s*·\s*/g, '   ').replace(/\//g, '.').replace(/[*_]/g, '')
  // nor brackets or the ellipsis (boxes on the VM): a bracketed note becomes a dash
  .replace(/–/g, '-').replace(/\s*[(（]\s*/g, ' - ').replace(/\s*[)）]/g, '').replace(/…/g, '...').trim();
const cut = (s, n) => { const a = Array.from(clean(s)); return a.length > n ? a.slice(0, n - 2).join('').trim() + '..' : a.join(''); };
const fmtN = (n, q) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: q ? 2 : 0 });
const fmtK = (n) => {
  n = Number(n || 0); const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(Math.round(n));
};
// a round axis top: 1, 2, 2.5 or 5 times a power of ten
const niceMax = (v) => {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
};
// a figure's width, estimated: bold digits about 0.6 em, separators 0.3
const numW = (s, size) => Array.from(String(s)).reduce((w, ch) => w + (/[.,]/.test(ch) ? 0.3 : /[0-9]/.test(ch) ? 0.6 : 0.62), 0) * size;

// a 24-unit icon, stroked, centred on (cx, cy)
const ICON = {
  sales: 'M3 17 L9 11 L13 15 L21 7 M15 7 H21 V13',
  cash: 'M2 7 H22 V17 H2 Z M12 9.5 A2.5 2.5 0 1 0 12.01 9.5 M5.5 10 V14 M18.5 10 V14',
  bank: 'M3 9 L12 4 L21 9 M4 9 H20 M6 10 V17 M10 10 V17 M14 10 V17 M18 10 V17 M3 20 H21',
  store: 'M3 9 L5 4 H19 L21 9 M3 9 H21 V10 A3 3 0 0 1 15 10 A3 3 0 0 1 9 10 A3 3 0 0 1 3 10 Z M5 12 V20 H19 V12 M10 20 V15 H14 V20',
  bell: 'M6 16 V11 A6 6 0 0 1 18 11 V16 L20 18 H4 Z M10 21 H14',
  wallet: 'M3 7 H19 A2 2 0 0 1 21 9 V18 H3 Z M3 7 L16 3 V7 M16 12.5 H21',
  box: 'M3 8 L12 3 L21 8 V16 L12 21 L3 16 Z M3 8 L12 13 L21 8 M12 13 V21',
  card: 'M2 6 H22 V18 H2 Z M2 10 H22 M6 14.5 H10',
  receipt: 'M5 3 H19 V21 L16 19 L13 21 L10 19 L7 21 L5 19 Z M9 8 H15 M9 12 H15 M9 16 H12',
  cal: 'M4 6 H20 V20 H4 Z M4 10 H20 M8 3 V7 M16 3 V7 M8 14 H10 M14 14 H16 M8 17 H10',
  flame: 'M12 3 C15 7 18 9 18 14 A6 6 0 0 1 6 14 C6 11 8 9 9 7 C10 10 11 11 12 11 C12 8 11 6 12 3 Z',
  swap: 'M4 8 H18 M14 4 L18 8 L14 12 M20 16 H6 M10 12 L6 16 L10 20',
  bars: 'M5 20 V13 M10 20 V7 M15 20 V10 M20 20 V4 M3 20 H22',
  ring: 'M12 3 A9 9 0 1 0 12.01 3 M12 7.5 A4.5 4.5 0 1 0 12.01 7.5',
  truck: 'M2 6 H14 V17 H2 Z M14 10 H18 L22 14 V17 H14 M7 15 A2 2 0 1 0 7.01 15 M17.5 15 A2 2 0 1 0 17.51 15',
  medal: 'M8 3 L12 9 L16 3 M12 21 A6 6 0 1 0 12.01 9 M12 13 L13 15 H15 L13.5 16.5 L14 18.5 L12 17.3 L10 18.5 L10.5 16.5 L9 15 H11 Z',
};
const iconOf = (label) => {
  const l = String(label || '').toLowerCase();
  if (/credit|آجل|آجلة|ادھار/.test(l)) return 'receipt';
  if (/card|pos|شبكة|كارڈ/.test(l)) return 'card';
  if (/wait|ينتظر|منتظر|انتظار|pending/.test(l)) return 'bell';
  if (/branch|فرع|فروع|برانچ|شاخ/.test(l)) return 'store';
  if (/outside|not banked|خارج|لم يودع|باہر/.test(l)) return 'wallet';
  if (/deposit|bank|مودع|أودع|الإيداع|بینک|جمع/.test(l)) return 'bank';
  if (/sales|مبيعات|فروخت/.test(l)) return 'sales';
  if (/unit|qty|quantity|كمي|وحد|مقدار/.test(l)) return 'box';
  return 'cash';
};
const icon = (k, cx, cy, size, col) => `<g transform="translate(${(cx - size / 2).toFixed(1)} ${(cy - size / 2).toFixed(1)}) scale(${(size / 24).toFixed(3)})"><path d="${ICON[k] || ICON.cash}" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g>`;

// meta (optional) gets the tops of the blocks and the height, so wa-card.mjs can cut the page between blocks
export function pageSvg(spec, meta) {
  const rtl = spec.lang === 'ar' || spec.lang === 'ur', dir = rtl ? 'rtl' : 'ltr';
  const X0 = PM + PI, X1 = PW - PM - PI;            // inner edges of a card
  const S = rtl ? X1 : X0, E = rtl ? X0 : X1;       // reading start and end
  const aS = rtl ? 'end' : 'start', aE = rtl ? 'start' : 'end';
  // SVG folds a run of spaces into one, so two figures side by side read as one number: kept apart. An Arabic line
  // is held right to left, or its arrow, figure and full stop change places
  const keep = (s) => String(s == null ? '' : s).replace(/ {2,}/g, (m) => '\u00A0'.repeat(m.length));
  const held = (s) => rtl && /[\u0600-\u06FF]/.test(s) && !/^\u202B/.test(s) ? '\u202B' + s + '\u202C' : s;
  const tx = (x, y, size, fill, anchor, body, weight) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" direction="${dir}"${weight ? ` font-weight="${weight}"` : ''}>${esc(held(keep(body)))}</text>`;
  const num = (x, y, size, fill, anchor, body, weight) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" direction="ltr" font-weight="${weight || 700}">${esc(keep(body))}</text>`;
  const rect = (x, y, w, h, fill, rx, extra) => `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}"${rx ? ` rx="${rx}"` : ''} fill="${fill}"${extra || ''}/>`;
  // x measured from the reading start: in Arabic the start is the right edge
  const fromS = (d) => rtl ? X1 - d : X0 + d;

  let out = '', y = 0;
  // ---- the header ----
  const HH = 168;
  out += rect(0, 0, PW, HH, 'url(#gHead)');
  // decoration at the far end: rings and dots, quiet
  const dx = rtl ? 70 : PW - 70;
  [150, 112, 74].forEach((r, i) => { out += `<circle cx="${dx}" cy="40" r="${r}" fill="none" stroke="#FFFFFF" stroke-opacity="${0.06 + i * 0.03}" stroke-width="${i === 2 ? 14 : 2}"/>`; });
  out += `<text x="${rtl ? 40 : PW - 40}" y="${HH - 22}" font-size="64" font-weight="800" fill="#FFFFFF" fill-opacity="0.07" text-anchor="${rtl ? 'start' : 'end'}" letter-spacing="4">BEST GAS</text>`;
  out += rect(0, HH - 6, PW, 6, ACCENT);
  const lx = rtl ? PW - PM - 36 : PM + 36;
  out += `<circle cx="${lx}" cy="70" r="44" fill="none" stroke="${ACCENT}" stroke-width="3"/>`;
  if (logoB64()) {
    out += `<clipPath id="lgc"><circle cx="${lx}" cy="70" r="38"/></clipPath>`;
    out += `<image x="${lx - 44}" y="26" width="88" height="88" clip-path="url(#lgc)" xlink:href="data:image/png;base64,${logoB64()}"/>`;
  } else {
    out += `<circle cx="${lx}" cy="70" r="36" fill="#E1F5EE"/>`;
    out += `<text x="${lx}" y="80" font-size="26" font-weight="700" fill="${BRAND}" text-anchor="middle">BG</text>`;
  }
  // resvg lays a line out left to right: held in a right-to-left embedding, a sentence keeps its own order whatever
  // number or Latin name it starts with, and its full stop closes it on the left
  const rl = (s) => rtl ? '\u202B' + s + '\u202C' : s;
  const hx = rtl ? PW - PM - 90 : PM + 90, longT = spec.paper && Array.from(clean(spec.title)).length > 30;
  out += longT ? tx(hx, 64, 28, '#FFFFFF', aS, rl(cut(spec.title, 56)), 700) : tx(hx, 66, 40, '#FFFFFF', aS, cut(spec.title, 30), 700);
  out += tx(hx, 104, 22, SOFT, aS, spec.paper ? rl(cut(spec.sub, 72)) : cut(spec.sub, 56));
  if (spec.foot) out += tx(hx, 138, 18, SOFT, aS, cut(spec.foot, 60));
  y = HH + 22;

  const head = (y0, t, n) => {
    const KI = { pairs: 'swap', gbars: 'swap', periods: 'swap', heat: 'flame', cal: 'cal', cols: 'bars', stack: 'ring', eq: 'receipt', list: 'bell', cells: 'truck', bars: secRank ? 'medal' : iconOf(t) };
    const bx = rtl ? S - 44 : S, badge = rect(bx, y0 + 18, 44, 44, 'url(#gBadge)', 13) + icon(KI[secK] || 'cash', bx + 22, y0 + 40, 24, '#FFFFFF');
    const TS = rtl ? S - 58 : S + 58;
    let s = badge + tx(TS, y0 + 50, Array.from(clean(t)).length > 38 ? 23 : 27, INK, aS, cut(t, 56), 700), h = 74;
    s += `<text x="${(rtl ? E + 6 : E - 6).toFixed(1)}" y="${y0 + 56}" font-size="44" font-weight="800" fill="#0B5D4B" fill-opacity="0.07" text-anchor="${aE}" direction="ltr">${String(secN).padStart(2, '0')}</text>`;
    if (n) { s += tx(TS, y0 + 84, 19, MUTED, aS, spec.paper ? rl(cut(n, 84)) : cut(n, 64)); h = 104; }
    return [h, s];
  };
  let secN = 0, secK = '', secRank = false;
  // text on several lines by its estimated width (no measuring here): a little wide, so a line never overruns
  const wrap = (s, size, w, max) => {
    const per = Math.max(8, Math.floor(w / (size * (rtl ? 0.46 : 0.53)))), words = clean(s).split(/\s+/), L = [];
    let l = '';
    words.forEach((x) => { if (l && Array.from(l + ' ' + x).length > per) { L.push(l); l = x; } else l = l ? l + ' ' + x : x; });
    if (l) L.push(l);
    if (L.length > max) { L.length = max; L[max - 1] = L[max - 1] + ' ..'; }
    return L;
  };
  const card = (y0, h) => {
    const cx = rtl ? PM + 40 : PW - PM - 40, id = 'cc' + Math.round(y0);
    return rect(PM, y0, PW - 2 * PM, h, '#FFFFFF', 22, ' filter="url(#sh)"') +
      `<clipPath id="${id}"><rect x="${PM}" y="${y0.toFixed(1)}" width="${PW - 2 * PM}" height="${h.toFixed(1)}" rx="22"/></clipPath><g clip-path="url(#${id})">` +
      rect(PM, y0, PW - 2 * PM, 5, 'url(#gStripe)') +
      `<circle cx="${cx}" cy="${(y0 + 20).toFixed(1)}" r="70" fill="none" stroke="#2BB589" stroke-opacity="0.08" stroke-width="16"/><circle cx="${cx}" cy="${(y0 + 20).toFixed(1)}" r="110" fill="none" stroke="#2BB589" stroke-opacity="0.05" stroke-width="2"/></g>`;
  };

  let afterSection = false;
  for (const b of (spec.b || [])) {
    if (meta && !afterSection) { meta.cuts.push(y - 11); (meta.at = meta.at || []).push(out.length); }
    afterSection = b.k === 'section';
    secK = b.k; secRank = b.k === 'bars' && !b.car; if (b.car) secK = 'cells'; if (['hero', 'tiles', 'lead', 'section'].indexOf(b.k) < 0) secN++;
    if (b.k === 'section') {
      const cy = y + 34;
      out += rect(PM, y, PW - 2 * PM, 68, 'url(#gPanel)', 16);
      out += rect(rtl ? PW - PM - 10 : PM, y, 10, 68, ACCENT, 5);
      out += tx(rtl ? PW - PM - 36 : PM + 36, cy + 10, 30, '#FFFFFF', aS, cut(b.t, 44), 800);
      out += num(rtl ? PM + 30 : PW - PM - 30, cy + 11, 30, SOFT, aE, String(b.no || ''), 800);
      y += 68 + 20;
      continue;
    }
    // the front page: masthead, headline, then the day's stories in two columns
    if (b.k === 'lead') {
      const items = (b.items || []).slice(0, 10), gap = 44, cw = (X1 - X0 - gap) / 2, LH = 32;
      const hl = wrap(b.h, 50, X1 - X0, 3), st = items.map((it) => wrap(it[2], 21, cw, 5));
      const rowsN = Math.ceil(items.length / 2), rh = [];
      for (let r = 0; r < rowsN; r++) rh.push(66 + LH * Math.max(st[2 * r].length, (st[2 * r + 1] || []).length) + 22);
      const h = 92 + 26 + hl.length * 62 + 18 + rh.reduce((t, v) => t + v, 0) + 14;
      out += rect(PM, y, PW - 2 * PM, h, '#FFFFFF', 22, ' filter="url(#sh)"');
      out += tx(PW / 2, y + 52, 32, BRAND, 'middle', cut(b.name, 44), 800);
      out += rect(X0, y + 72, X1 - X0, 3, INK) + rect(X0, y + 78, X1 - X0, 1, INK);
      const dy = y + 104;
      out += tx(S, dy, 18, MUTED, aS, cut(b.date, 40), 700) + tx(E, dy, 18, TONE.warn, aE, cut(b.kick, 40), 800);
      let hy = y + 92 + 26 + 50;
      hl.forEach((l) => { out += tx(S, hy, 50, INK, aS, rl(l), 800); hy += 62; });
      let ry = hy - 50 + 18;
      for (let r = 0; r < rowsN; r++) {
        out += rect(X0, ry - 8, X1 - X0, 1, RULE);
        if (items[2 * r + 1]) out += rect(PW / 2 - 0.5, ry + 8, 1, rh[r] - 26, RULE);
        [0, 1].forEach((c) => {
          const it = items[2 * r + c]; if (!it) return;
          const s0 = c === 0 ? S : (rtl ? X1 - cw - gap : X0 + cw + gap);
          out += icon(it[0], rtl ? s0 - 13 : s0 + 13, ry + 26, 24, BAR) + tx(rtl ? s0 - 36 : s0 + 36, ry + 33, 19, TONE.warn, aS, cut(it[1], 30), 800);
          st[2 * r + c].forEach((l, i) => { out += tx(s0, ry + 70 + LH * i, 21, INK, aS, rl(l), 500); });
        });
        ry += rh[r];
      }
      y += h + 22;
      continue;
    }
    // cash and POS as shares: the two figures with their change, then a 100% column for each of the last days
    if (b.k === 'share') {
      const kp = b.kp || [], items = (b.items || []).slice(-8), n = items.length, CH = 300;
      const nr = Math.max(0, ...kp.map((x) => (x[4] || []).length)), KH = 142 + 40 * nr;
      const [hh, hs] = head(y, b.t, b.n), h = hh + 6 + KH + 62 + CH + 84;
      out += card(y, h) + hs;
      const g = 20, kw = (X1 - X0 - g * (kp.length - 1)) / Math.max(1, kp.length), ky = y + hh + 6;
      kp.forEach((x, i) => {
        const x0 = rtl ? X1 - (i + 1) * kw - i * g : X0 + i * (kw + g), s0 = rtl ? x0 + kw - 24 : x0 + 24, e0 = rtl ? x0 + 24 : x0 + kw - 24, col = STAGE[x[0]] || BAR;
        out += rect(x0, ky, kw, KH, '#F4FAF7', 18) + rect(rtl ? x0 + kw - 8 : x0, ky + 18, 8, KH - 36, col, 4);
        out += tx(s0, ky + 38, 21, MUTED, aS, cut(x[1], 22), 700) + num(e0, ky + 38, 19, MUTED, aE, x[3], 600);
        out += num(s0, ky + 106, 62, INK, aS, x[2], 800);
        (x[4] || []).forEach((d, j) => {
          const cy = ky + 146 + 40 * j, up = d[1] > 0, dc = d[1] === 0 ? MUTED : up ? TONE.up : TONE.down, px = rtl ? s0 - 10 : s0 + 10;
          if (d[1] !== 0) out += `<path d="M${px - 8},${up ? cy + 4 : cy - 8} L${px + 8},${up ? cy + 4 : cy - 8} L${px},${up ? cy - 9 : cy + 5} Z" fill="${dc}"/>`;
          const v = Math.abs(d[1]).toFixed(1), vw = numW(v, 20) + 8;
          out += num(rtl ? s0 - 28 : s0 + 28, cy + 4, 20, dc, aS, v, 800);
          out += tx(rtl ? s0 - 28 - vw : s0 + 28 + vw, cy + 4, 16, MUTED, aS, cut((b.pts || '') + ' ' + d[0], 36), 600);
          out += num(e0, cy + 4, 16, MUTED, aE, d[2], 600);
        });
      });
      let lx0 = S; const ly = ky + KH + 36;
      (b.legend || []).forEach((l, i) => {
        if (!items.some((it) => it[2 + i] > 0)) return;
        out += rect(rtl ? lx0 - 18 : lx0, ly - 14, 18, 18, STAGE[l[0]] || BAR, 4) + tx(rtl ? lx0 - 26 : lx0 + 26, ly + 2, 18, INK, aS, l[1], 700);
        const step = 26 + Array.from(l[1]).length * 11 + 40; lx0 += rtl ? -step : step;
      });
      const top = ky + KH + 62, base = top + CH, cw = (X1 - X0) / Math.max(1, n), bw = Math.min(84, cw * 0.74);
      items.forEach((it, i) => {
        const last = i === n - 1, cx = rtl ? X1 - cw * (i + 0.5) : X0 + cw * (i + 0.5), vals = [it[2], it[3], it[4]];
        if (last) out += rect(cx - cw / 2 + 3, top - 8, cw - 6, CH + 72, BAND, 14);
        let yy = base;
        if (!vals.some((v) => v > 0)) out += rect(cx - bw / 2, base - 6, bw, 6, '#D9E4DF', 3);
        vals.forEach((v, j) => {
          if (!(v > 0)) return;
          const hv = CH * v / 100, key = ((b.legend || [])[j] || [])[0];
          out += rect(cx - bw / 2, yy - hv + 1, bw, Math.max(1, hv - 2), STAGE[key] || BAR, 3, last ? '' : ' fill-opacity="0.82"');
          if (hv >= 26) out += num(cx, yy - hv / 2 + 7, 19, j === 1 ? INK : '#FFFFFF', 'middle', v + '%', 800);
          yy -= hv;
        });
        out += tx(cx, base + 28, 17, INK, 'middle', cut(it[0], 9), last ? 800 : 600) + num(cx, base + 52, 15, MUTED, 'middle', it[1], 600);
      });
      y += h + 22;
      continue;
    }
    // the hero: the headline figure huge on a dark panel, its change, a 30-day line under it and two side figures
    if (b.k === 'hero') {
      const hx0 = PM, hw = PW - 2 * PM, hh = (b.spark || []).length > 2 ? 330 : 236, hy = y;
      out += rect(hx0, hy, hw, hh, 'url(#gHero)', 26, ' filter="url(#sh)"');
      out += `<circle cx="${rtl ? hx0 + 60 : hx0 + hw - 60}" cy="${hy + 40}" r="160" fill="#FFFFFF" fill-opacity="0.04"/><circle cx="${rtl ? hx0 + 60 : hx0 + hw - 60}" cy="${hy + 40}" r="100" fill="#FFFFFF" fill-opacity="0.04"/>`;
      const ins = (d) => rtl ? hx0 + hw - 40 - d : hx0 + 40 + d;
      out += tx(ins(0), hy + 58, 24, SOFT, aS, cut(b.label, 40), 600);
      out += num(ins(0), hy + 148, 92, '#FFFFFF', rtl ? 'end' : 'start', b.value, 800);
      const vw = numW(b.value, 92) * 1.06 + 12;
      if (b.unit) out += tx(rtl ? ins(vw + 14) : ins(vw + 14), hy + 148, 26, SOFT, aS, b.unit, 600);
      if (b.note) {
        const up = b.dir === 'up', col = up ? '#3DDC97' : '#FF8A80', nt = (up ? '▲ ' : '▼ ') + b.note, pw = Array.from(nt).length * 11 + 34;
        out += rect(rtl ? ins(0) - pw : ins(0), hy + 168, pw, 40, col, 20, ' fill-opacity="0.16"');
        out += tx(rtl ? ins(17) : ins(17), hy + 195, 21, col, aS, nt, 800);
      }
      // the side figures, at the reading end
      (b.side || []).slice(0, 2).forEach((sd, i) => {
        const ex = rtl ? hx0 + 40 : hx0 + hw - 40, sy = hy + 58 + i * 82;
        out += tx(ex, sy, 19, SOFT, aE, cut(sd[0], 26), 600) + num(ex, sy + 38, 34, '#FFFFFF', rtl ? 'start' : 'end', sd[1], 800);
      });
      // the line of the last days, filled, its last point lit
      const sp = (b.spark || []).map(Number);
      if (sp.length > 2) {
        const mx = Math.max(...sp, 1), sx0 = hx0 + 30, sx1 = hx0 + hw - 30, sy0 = hy + hh - 24, sh = 72;
        const pts = sp.map((v, i) => { const t = i / (sp.length - 1), xx = rtl ? sx1 - t * (sx1 - sx0) : sx0 + t * (sx1 - sx0); return [xx, sy0 - sh * v / mx]; });
        const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
        out += `<path d="${line} L${pts[pts.length - 1][0].toFixed(1)},${sy0} L${pts[0][0].toFixed(1)},${sy0} Z" fill="url(#gSpark)"/>`;
        out += `<path d="${line}" fill="none" stroke="#3DDC97" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`;
        const lp = pts[pts.length - 1];
        out += `<circle cx="${lp[0].toFixed(1)}" cy="${lp[1].toFixed(1)}" r="26" fill="url(#gGlow)"/><circle cx="${lp[0].toFixed(1)}" cy="${lp[1].toFixed(1)}" r="8" fill="${ACCENT}" stroke="#FFFFFF" stroke-width="3"/>`;
        if (b.sparkLabel) out += tx(rtl ? sx0 + 10 : sx1 - 10, sy0 - sh - 18, 16, SOFT, aE, b.sparkLabel, 600);
      }
      y += hh + 22;
      continue;
    }
    if (b.k === 'tiles') {
      const items = (b.items || []).slice(0, 6), cols = items.length === 4 || items.length === 2 ? 2 : Math.min(3, items.length || 1);
      const gap = 16, tw = (PW - 2 * PM - (cols - 1) * gap) / cols, th = 164;
      items.forEach((it, i) => {
        const r = Math.floor(i / cols), c = i % cols;
        const x = rtl ? PW - PM - (c + 1) * tw - c * gap : PM + c * (tw + gap), ty = y + r * (th + gap);
        out += rect(x, ty, tw, th, 'url(#gTile)', 20, ' filter="url(#sh)"');
        const tcol = TONE[it[3]] || BAR;
        out += `<clipPath id="tc${y.toFixed(0)}_${i}"><rect x="${x.toFixed(1)}" y="${ty.toFixed(1)}" width="${tw.toFixed(1)}" height="6"/></clipPath>` + rect(x, ty, tw, th, tcol, 20, ` clip-path="url(#tc${y.toFixed(0)}_${i})"`);
        const ofm = /^\s*([\d,]+)\s+[^\d\s]+\s+([\d,]+)\s*$/.exec(String(it[1] || ''));
        const fr = ofm ? Number(ofm[1].replace(/,/g, '')) / Math.max(1, Number(ofm[2].replace(/,/g, ''))) : null;
        const bxc = rtl ? x + 52 : x + tw - 52, byc = ty + 62;
        if (fr != null && fr >= 0 && fr <= 1) {
          const R0 = 30, C0 = 2 * Math.PI * R0;
          out += `<circle cx="${bxc}" cy="${byc}" r="${R0}" fill="none" stroke="${BAND}" stroke-width="9"/>`;
          out += `<circle cx="${bxc}" cy="${byc}" r="${R0}" fill="none" stroke="${fr >= 0.999 ? TONE.ok : fr >= 0.8 ? BAR : TONE.warn}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(C0 * fr).toFixed(1)} ${C0.toFixed(1)}" transform="rotate(-90 ${bxc} ${byc})"/>`;
          out += num(bxc, byc + 6, 16, INK, 'middle', Math.round(fr * 100) + '%', 800);
        } else out += `<circle cx="${bxc}" cy="${byc}" r="28" fill="${tcol}" fill-opacity="0.12"/>` + icon(iconOf(it[0]), bxc, byc, 30, tcol === BAR ? BRAND : tcol);
        const ts = rtl ? x + tw - 26 : x + 26, label = cut(it[0], Math.floor((tw - 52) / 11));
        out += tx(ts, ty + 46, 20, MUTED, aS, label);
        const v = cut(it[1], 18), size = Math.min(42, Math.floor((tw - 136) / Math.max(1, numW(v, 1))));
        out += /[؀-ۿ]/.test(v) ? tx(ts, ty + 104, Math.min(size, 34), INK, aS, v, 800) : num(ts, ty + 104, size, INK, aS, v, 800);
        if (it[2]) {
          const col = TONE[it[3]] || MUTED;
          let tri = '', nx = ts;
          if (it[3] === 'up' || it[3] === 'down') {
            const cx = rtl ? ts - 8 : ts + 8, cy = ty + 136, up = it[3] === 'up';
            tri = `<path d="M${cx - 8},${up ? cy + 5 : cy - 5} L${cx + 8},${up ? cy + 5 : cy - 5} L${cx},${up ? cy - 8 : cy + 8} Z" fill="${col}"/>`;
            nx = rtl ? ts - 24 : ts + 24;
          }
          const nt = cut(it[2], Math.floor((tw - 76) / 9)), pw2 = Array.from(nt).length * 9.6 + (tri ? 42 : 20);
          out += rect(rtl ? ts - pw2 + 8 : ts - 8, ty + 122, pw2, 30, col, 15, ' fill-opacity="0.10"');
          out += tri + tx(nx, ty + 143, 18, col, aS, nt, 700);
        }
      });
      y += Math.ceil(items.length / cols) * (th + gap) + 6;
      continue;
    }

    if (b.k === 'eq') {
      const rows = (b.rows || []).slice(0, 9), RH = 60, LAST = 90;
      const [hh, hs] = head(y, b.t);
      const h = hh + RH * (rows.length - 1) + LAST + 26;
      out += card(y, h) + hs;
      const SIGN = { '+': '#127A52', '-': '#B3261E', '=': INK };
      const sx = fromS(18), lx2 = fromS(56), vx = E;
      const sign = (op, cy, bg, fg) => {
        let s = `<circle cx="${sx}" cy="${cy}" r="17" fill="${bg}"/>`;
        if (op === '+' || op === '-') s += rect(sx - 8, cy - 1.75, 16, 3.5, fg, 1.5);
        if (op === '+') s += rect(sx - 1.75, cy - 8, 3.5, 16, fg, 1.5);
        if (op === '=') s += rect(sx - 8, cy - 5.5, 16, 3.5, fg, 1.5) + rect(sx - 8, cy + 2, 16, 3.5, fg, 1.5);
        if (!op) s += `<circle cx="${sx}" cy="${cy}" r="5" fill="${fg}"/>`;
        return s;
      };
      let ry = y + hh;
      out += rect(sx - 1.5, ry + RH / 2, 3, RH * (rows.length - 1), '#CFE5DC', 1.5);
      rows.forEach((r, i) => {
        const [op, label, value] = r, last = i === rows.length - 1;
        if (last) {
          out += rect(PM + 12, ry + 4, PW - 2 * PM - 24, LAST - 8, 'url(#gPanel)', 16);
          const cy = ry + LAST / 2;
          out += sign(op, cy, '#FFFFFF', PANEL);
          out += tx(lx2, cy + 9, 26, '#FFFFFF', aS, cut(label, 30), 700);
          const v = cut(value, 18), w = numW(v, 38) * 1.08 + 8;
          out += num(vx, cy + 13, 38, '#FFFFFF', aE, v, 800);
          if (spec.unit) out += tx(rtl ? vx + w + 12 : vx - w - 12, cy + 12, 20, SOFT, aE, cut(spec.unit, 8));
          ry += LAST;
          return;
        }
        const cy = ry + RH / 2, sub = op === '=';
        if (sub) out += rect(PM + 14, ry + 6, PW - 2 * PM - 28, RH - 12, BAND, 10);
        else if (i < rows.length - 2 && rows[i + 1][0] !== '=') out += rect(X0, ry + RH, X1 - X0, 1, RULE);
        out += sign(op, cy, sub ? INK : (SIGN[op] || MUTED), '#FFFFFF');
        out += tx(lx2, cy + 8, sub ? 22 : 21, sub ? INK : MUTED, aS, cut(label, 48), sub ? 700 : 500);
        out += num(vx, cy + 9, sub ? 25 : 23, op === '-' ? '#B3261E' : INK, aE, cut(value, 18), sub ? 800 : 700);
        ry += RH;
      });
      y += h + 22;
      continue;
    }

    if (b.k === 'cols') {
      const items = b.items || [], n = items.length;
      if (!n) continue;
      const [hh, hs] = head(y, b.t, b.n);
      const CH = 300, AX = 74, LB = items.some((it) => it[3]) ? 64 : 44, LEG = b.p || items.filter((it) => !it[2]).length > 2 ? 40 : 0;
      const h = hh + 30 + CH + LB + LEG + 24;
      out += card(y, h) + hs;
      const top = y + hh + 30, base = top + CH;
      const vals = items.map((it) => Number(it[1] || 0)), step = niceMax(Math.max(...vals, 0) / 4), G = Math.max(1, Math.min(5, Math.ceil(Math.max(...vals, 0) / step))), max = step * G;
      // the axis labels sit at the reading start, the plot after them
      const pw = X1 - X0 - AX;
      for (let g = 0; g <= G; g++) {
        const gy = base - CH * g / G;
        out += rect(rtl ? X0 : X0 + AX, gy, pw, g ? 1 : 2, g ? RULE : '#9DB8AE');
        if (g) out += num(rtl ? X1 : X0 + AX - 10, gy + 6, 16, MUTED, rtl ? 'end' : 'end', fmtK(step * g), 500);
      }
      const slot = pw / n, bw = Math.max(6, Math.min(56, slot * 0.66));
      let peak = 0; vals.forEach((v, i) => { if (v > vals[peak]) peak = i; });
      const showAll = n <= 12, every = n > 20 ? 5 : n > 12 ? 2 : 1;
      let labs = '';
      items.forEach((it, i) => {
        const v = vals[i], bh = max > 0 ? CH * v / max : 0, part = !!it[2];
        // in reading order: Arabic starts at the plot's right edge
        const cx = rtl ? X1 - AX - (i + 0.5) * slot : X0 + AX + (i + 0.5) * slot, bx = cx - bw / 2;
        const hi = i === peak && v > 0, lastI = i === n - 1;
        const fill = part ? BAR_LT : hi ? 'url(#gBarHi)' : 'url(#gBar)';
        if (bh > 0.5) {
          // a 4px rounded top anchored to the baseline: the rounded rect, its bottom corners squared off
          out += rect(bx, base - bh, bw, bh, fill, Math.min(4, bw / 2));
          if (bh > 4) out += rect(bx, base - Math.min(4, bh), bw, Math.min(4, bh), part ? BAR_LT : hi ? '#053A2E' : '#178A66');
          if (part) out += `<rect x="${(bx + 1).toFixed(1)}" y="${(base - bh + 1).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.max(0, bh - 1).toFixed(1)}" rx="3" fill="none" stroke="${BAR}" stroke-width="2" stroke-dasharray="6 4"/>`;
        }
        if (v > 0 && (showAll || hi || lastI)) labs += num(cx, base - bh - 10, showAll ? 16 : 18, INK, 'middle', fmtK(v), hi || lastI ? 800 : 600).replace('<text ', '<text stroke="#FFFFFF" stroke-width="5" stroke-linejoin="round" paint-order="stroke" ');
        if (i % every === 0 || lastI) {
          out += tx(cx, base + 28, showAll ? 17 : 16, hi ? INK : MUTED, 'middle', cut(it[0], 10), hi ? 700 : 500);
          if (it[3] && (i === 0 || String(items[i - 1][3]) !== String(it[3]))) out += num(cx, base + 52, 15, MUTED, 'middle', String(it[3]), 500);
        }
      });
      // the average of the full columns, dashed, so a glance shows which ran above it
      const fullV = vals.filter((v, i) => !items[i][2]), avg = fullV.length > 2 ? fullV.reduce((a, v) => a + v, 0) / fullV.length : 0;
      if (avg > 0 && max > 0) {
        const ay = base - CH * avg / max, ax0 = rtl ? X0 : X0 + AX, ax1 = rtl ? X1 - AX : X1;
        out += `<line x1="${ax0}" y1="${ay.toFixed(1)}" x2="${ax1}" y2="${ay.toFixed(1)}" stroke="${ACCENT}" stroke-width="2.5" stroke-dasharray="10 7"/>`;
        // named in the legend under the chart, never on the plot, where it would sit on the bars
        const ly = base + LB + 24, sw = rtl ? E : E - 34;
        out += `<line x1="${sw}" y1="${ly - 6}" x2="${sw + 34}" y2="${ly - 6}" stroke="${ACCENT}" stroke-width="3" stroke-dasharray="9 6"/>`;
        const vtxt = fmtK(avg), vx = rtl ? E + 46 : E - 46;
        out += num(vx, ly, 18, INK, aE, vtxt, 800);
        out += tx(rtl ? vx + numW(vtxt, 18) + 10 : vx - numW(vtxt, 18) - 10, ly, 18, MUTED, aE, { ar: 'المتوسط', ur: 'اوسط' }[spec.lang] || 'Average');
      }
      out += labs;
      if (b.p) {
        const ly = base + LB + 24, sx0 = S;
        const bxL = rtl ? sx0 - 30 : sx0;
        out += `<rect x="${bxL}" y="${ly - 16}" width="30" height="20" rx="3" fill="${BAR_LT}" stroke="${BAR}" stroke-width="2" stroke-dasharray="6 4"/>`;
        out += tx(rtl ? sx0 - 42 : sx0 + 42, ly, 18, MUTED, aS, cut(b.p, 50));
      }
      y += h + 22;
      continue;
    }

    if (b.k === 'bars') {
      const items = (b.items || []).slice(0, 12);
      if (!items.length) continue;
      const [hh, hs] = head(y, b.t, b.n);
      const RH = 52, h = hh + 12 + RH * items.length + 18;
      out += card(y, h) + hs;
      const LW = 330, VW = 150, max = Math.max(...items.map((it) => Number(it[1] || 0)), 1);
      const avail = X1 - X0 - LW - VW;
      items.forEach((it, i) => {
        const cy = y + hh + 12 + RH * i + RH / 2, v = Number(it[1] || 0), w = Math.max(v > 0 ? 3 : 0, avail * v / max);
        const md = b.low ? null : [GOLD, SILVER, BRONZE][i], mx = fromS(16);
        out += `<circle cx="${mx}" cy="${cy}" r="15" fill="${md || BAND}"/>` + num(mx, cy + 6, 15, md ? '#FFFFFF' : MUTED, 'middle', String(i + 1), 800);
        out += tx(fromS(42), cy + 7, 20, INK, aS, b.car ? rl(cut(it[0], 27)) : cut(it[0], 21), i === 0 ? 700 : 500);
        const bs = fromS(LW);                       // the bar's start edge
        const bx = rtl ? bs - w : bs;
        out += rect(rtl ? bs - avail : bs, cy - 13, avail, 26, '#EEF5F2', 13);
        out += rect(bx, cy - 13, w, 26, b.low ? ACCENT : i === 0 ? 'url(#gHHi)' : 'url(#gH)', 13);
        const vx = rtl ? bx - 12 : bx + w + 12;
        const vt = fmtN(v, b.q);
        out += num(vx, cy + 7, 19, INK, rtl ? 'end' : 'start', vt, i === 0 ? 800 : 600);
        const sumV = b.all || items.reduce((t, x) => t + Number(x[1] || 0), 0);
        if (sumV > 0 && items.length > 1 && !b.low) out += num(E, cy + 7, 16, MUTED, aE, (v / sumV * 100).toFixed(0) + '%', 600);
        if (i < items.length - 1) out += rect(X0, cy + RH / 2, X1 - X0, 1, RULE);
      });
      y += h + 22;
      continue;
    }

    if (b.k === 'stack') {
      const parts = (b.parts || []).filter((p) => Number(p[2]) > 0), rows = b.rows || [];
      const [hh, hs] = head(y, b.t);
      const LR = 46, RR = 54, DON = 250, legH = LR * parts.length, h = hh + 12 + Math.max(DON, legH) + 26 + RR * rows.length + 22;
      out += card(y, h) + hs;
      const tot = parts.reduce((s, p) => s + Number(p[2]), 0) || 1, by = y + hh + 12;
      // the donut at the reading start: one arc per stage, a 2px surface gap between them
      const dcx = fromS(DON / 2), dcy = by + Math.max(DON, legH) / 2, R1 = 100, SW = 34;
      let a0 = -Math.PI / 2;
      const pt = (a, r) => [dcx + r * Math.cos(a), dcy + r * Math.sin(a)];
      out += `<circle cx="${dcx}" cy="${dcy}" r="${R1}" fill="none" stroke="#EEF5F2" stroke-width="${SW}"/>`;
      parts.forEach((p) => {
        const sweep = 2 * Math.PI * Number(p[2]) / tot, g = parts.length > 1 ? 0.02 : 0;
        const s0 = a0 + g / 2, s1 = a0 + sweep - g / 2;
        if (parts.length === 1) out += `<circle cx="${dcx}" cy="${dcy}" r="${R1}" fill="none" stroke="${STAGE[p[0]] || BAR}" stroke-width="${SW}"/>`;
        else if (s1 > s0) { const [x0, y0a] = pt(s0, R1), [x1, y1a] = pt(s1, R1); out += `<path d="M${x0.toFixed(1)},${y0a.toFixed(1)} A${R1},${R1} 0 ${s1 - s0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(1)},${y1a.toFixed(1)}" fill="none" stroke="${STAGE[p[0]] || BAR}" stroke-width="${SW}"/>`; }
        a0 += sweep;
      });
      const depP = parts.filter((p) => p[0] === 'dep').reduce((s, p) => s + Number(p[2]), 0) / tot;
      out += num(dcx, dcy + 4, 30, INK, 'middle', fmtK(tot), 800);
      if (depP > 0) out += num(dcx, dcy + 32, 18, TONE.ok, 'middle', Math.round(depP * 100) + '%', 800) + tx(dcx, dcy + 54, 15, MUTED, 'middle', { ar: 'مودع', ur: 'جمع شدہ' }[spec.lang] || 'banked', 600);
      // the legend beside it: swatch, name, amount and share
      let ly = by + (Math.max(DON, legH) - legH) / 2;
      parts.forEach((p) => {
        const cy = ly + LR / 2, sw = fromS(DON + 30);
        out += rect(rtl ? sw - 18 : sw, cy - 9, 18, 18, STAGE[p[0]] || BAR, 4);
        out += tx(fromS(DON + 60), cy + 7, 20, INK, aS, cut(p[1], 34));
        out += num(E, cy + 7, 20, INK, aE, fmtN(p[2]) + '   ' + (Number(p[2]) / tot * 100).toFixed(1) + '%', 700);
        ly += LR;
      });
      ly = by + Math.max(DON, legH) + 26;
      rows.forEach((r, i) => {
        const last = i === rows.length - 1, cy = ly + RR / 2;
        if (last) out += rect(PM + 14, ly + 4, PW - 2 * PM - 28, RR - 8, BAND, 10);
        else out += rect(X0, ly + RR, X1 - X0, 1, RULE);
        out += tx(S, cy + 8, 21, last ? INK : MUTED, aS, cut(r[0], 36), last ? 700 : 500);
        out += num(E, cy + 9, last ? 25 : 22, INK, aE, cut(r[1], 18), last ? 800 : 700);
        ly += RR;
      });
      y += h + 22;
      continue;
    }

    if (b.k === 'periods') {
      // last week, last month, last quarter side by side: the total large, its change on the period before,
      // the two totals as a pair of bars (this one dark, the one before light: same hue, labelled), then rows
      const items = (b.items || []).slice(0, 3), n = items.length;
      if (!n) continue;
      const [hh, hs] = head(y, b.t, b.n);
      const nRows = Math.max(...items.map((it) => (it.rows || []).length)), RR = 40;
      const top = y + hh + 6, colH = 34 + 26 + 56 + 34 + 86 + RR * nRows;
      const h = hh + 6 + colH + 56;
      out += card(y, h) + hs;
      const gap = 28, cw = (X1 - X0 - gap * (n - 1)) / n;
      const isAr = (v) => /[؀-ۿ]/.test(String(v));
      items.forEach((it, i) => {
        const L = rtl ? X1 - (i + 1) * cw - i * gap : X0 + i * (cw + gap), R = L + cw;
        const cs = rtl ? R : L, ce = rtl ? L : R, inS = (dd) => rtl ? cs - dd : cs + dd;
        if (i) { const vx = rtl ? R + gap / 2 : L - gap / 2; out += rect(vx, top, 1, colH, RULE); }
        let cy = top + 26;
        out += tx(cs, cy, 22, INK, aS, cut(it.l, 22), 700); cy += 26;
        out += tx(cs, cy, 17, MUTED, aS, cut(it.d, 26)); cy += 50;
        const v = fmtN(it.v), size = Math.min(40, Math.floor((cw - 8) / Math.max(1, numW(v, 1))));
        out += num(cs, cy, size, INK, aS, v, 800); cy += 32;
        if (it.c == null) out += tx(cs, cy, 17, MUTED, aS, cut(b.none, 24));
        else {
          const up = it.c >= 0, col = up ? TONE.up : TONE.down, tcx = inS(8), tcy = cy - 6;
          out += `<path d="M${tcx - 8},${up ? tcy + 5 : tcy - 5} L${tcx + 8},${up ? tcy + 5 : tcy - 5} L${tcx},${up ? tcy - 8 : tcy + 8} Z" fill="${col}"/>`;
          const ct = Math.abs(it.c).toFixed(1) + '%', cpw = numW(ct, 19) + 46;
          out += rect(rtl ? cs - cpw + 10 : cs - 10, cy - 22, cpw, 30, col, 15, ' fill-opacity="0.10"');
          out += num(inS(24), cy, 19, col, aS, ct, 700);
        }
        cy += 22;
        // the pair of bars, this period and the one before, on one scale
        const mx = Math.max(it.v, it.pv, 1), bw = cw - 92;
        [[it.v, 'url(#gHHi)'], [it.pv, BAR_LT]].forEach(([val, fill], k) => {
          const w = Math.max(val > 0 ? 3 : 0, bw * val / mx), by = cy + k * 22;
          out += rect(rtl ? cs - w : cs, by, w, 14, fill, 7);
          out += num(rtl ? cs - w - 8 : cs + w + 8, by + 12, 15, k ? MUTED : INK, aS, fmtK(val), k ? 500 : 700);
        });
        cy += 80;
        (it.rows || []).forEach((r, k) => {
          const ry = cy + k * RR;
          if (k) out += rect(L, ry - 27, cw, 1, RULE);
          out += tx(cs, ry, 16, MUTED, aS, cut(r[0], 18));
          out += isAr(r[1]) ? tx(ce, ry, 17, INK, aE, cut(r[1], 16), 700) : num(ce, ry, 17, INK, aE, cut(r[1], 16), 700);
        });
      });
      // the legend for the bar pair
      const ly = top + colH + 30;
      const sw = (x, fill) => rect(rtl ? x - 16 : x, ly - 13, 16, 16, fill, 3);
      const w1 = Array.from(clean(b.cur || '')).length * 9 + 40;
      out += sw(S, BAR_HI) + tx(rtl ? S - 24 : S + 24, ly, 17, MUTED, aS, cut(b.cur, 20));
      out += sw(rtl ? S - w1 - 16 : S + w1 + 16, BAR_LT) + tx(rtl ? S - w1 - 40 : S + w1 + 40, ly, 17, MUTED, aS, cut(b.prev, 24));
      y += h + 22;
      continue;
    }

    // now against before, one row a figure: two bars on one scale, the change in a chip (it[3] = lower is better)
    if (b.k === 'pairs') {
      const items = (b.items || []).slice(0, 10); if (!items.length) continue;
      const [hh, hs] = head(y, b.t), RH = 66, h = hh + 40 + RH * items.length + 10;
      out += card(y, h) + hs;
      const ly = y + hh + 18, sw = (x, fill) => rect(rtl ? x - 16 : x, ly - 13, 16, 16, fill, 3);
      const w1 = numW(clean(b.now || ''), 17) + Array.from(clean(b.now || '')).length * 3 + 40;
      out += sw(S, BAR_HI) + tx(rtl ? S - 24 : S + 24, ly, 17, MUTED, aS, cut(b.now, 22));
      out += sw(rtl ? S - w1 - 16 : S + w1 + 16, BAR_LT) + tx(rtl ? S - w1 - 40 : S + w1 + 40, ly, 17, MUTED, aS, cut(b.before, 22));
      const lw = 300, cw2 = 120, bw = X1 - X0 - lw - cw2 - 90;
      items.forEach((it, i) => {
        const cy = y + hh + 40 + RH * i, a = Number(it[1] || 0), p = Number(it[2] || 0), mx = Math.max(...items.map((x) => Math.max(Number(x[1] || 0), Number(x[2] || 0))), 1);
        const scale = Math.max(a, p, 1) > mx * 0.02 ? mx : Math.max(a, p, 1);
        if (i) out += rect(X0, cy - 4, X1 - X0, 1, RULE);
        out += tx(S, cy + 36, Array.from(clean(it[0])).length > 26 ? 16 : 20, INK, aS, cut(it[0], 34), 700);
        const bs = fromS(lw), w0 = Math.max(a > 0 ? 3 : 0, bw * a / Math.max(a, p, 1)), w1b = Math.max(p > 0 ? 3 : 0, bw * p / Math.max(a, p, 1));
        void scale;
        out += rect(rtl ? bs - w0 : bs, cy + 14, w0, 14, 'url(#gHHi)', 7) + num(rtl ? bs - w0 - 8 : bs + w0 + 8, cy + 27, 16, INK, aS, fmtN(a), 700);
        out += rect(rtl ? bs - w1b : bs, cy + 34, w1b, 10, BAR_LT, 5) + num(rtl ? bs - w1b - 8 : bs + w1b + 8, cy + 45, 14, MUTED, aS, fmtN(p), 500);
        const ch = p > 0.5 ? (a - p) / p * 100 : null, up = a >= p, good = it[3] ? !up || a === p : up;
        const col = a === p || (ch == null && !(a > 0.5)) ? MUTED : good ? TONE.up : TONE.down;
        const ct = ch == null ? (a > 0.5 ? '▲ ' + fmtK(a) : '—') : (a === p ? '' : up ? '▲ ' : '▼ ') + Math.abs(ch).toFixed(1) + '%', cpw = numW(ct, 17) + 26;
        out += rect(rtl ? E : E - cpw, cy + 12, cpw, 32, col, 16, ' fill-opacity="0.12"') + num(rtl ? E + cpw / 2 : E - cpw / 2, cy + 34, 17, col, 'middle', ct, 700);
      });
      y += h + 22;
      continue;
    }

    // grouped columns: this period dark, the one before light, the change over each pair, the totals underneath
    if (b.k === 'gbars') {
      const items = (b.items || []).slice(0, 7); if (!items.length) continue;
      const [hh, hs] = head(y, b.t), CH = 300, h = hh + 40 + CH + 60 + 84;
      out += card(y, h) + hs;
      const ly = y + hh + 18, sw = (x, fill) => rect(rtl ? x - 16 : x, ly - 13, 16, 16, fill, 3);
      const w1 = Array.from(clean(b.now || '')).length * 10 + 40;
      out += sw(S, BAR_HI) + tx(rtl ? S - 24 : S + 24, ly, 17, MUTED, aS, cut(b.now, 22));
      out += sw(rtl ? S - w1 - 16 : S + w1 + 16, BAR_LT) + tx(rtl ? S - w1 - 40 : S + w1 + 40, ly, 17, MUTED, aS, cut(b.before, 22));
      const max = Math.max(1, ...items.map((x) => Math.max(Number(x[1] || 0), Number(x[2] || 0)))), base = y + hh + 40 + CH, step = (X1 - X0) / items.length, bw = Math.min(46, step * 0.3);
      out += rect(X0, base, X1 - X0, 2, '#C9DDD5');
      items.forEach((it, i) => {
        const cx = rtl ? X1 - step * (i + 0.5) : X0 + step * (i + 0.5), a = it[1], p = Number(it[2] || 0);
        const hb = (CH - 70) * p / max, ha = a == null ? 0 : (CH - 70) * a / max, d = rtl ? -1 : 1;
        out += rect(cx + d * 3 + (rtl ? -bw : 0), base - hb, bw, hb, BAR_LT, 6);
        if (a != null) out += rect(cx - d * 3 - (rtl ? 0 : bw), base - ha, bw, ha, 'url(#gHHi)', 6);
        out += tx(cx, base + 28, step > 120 ? 17 : 15, a == null ? '#9AB0A8' : INK, 'middle', cut(it[0], step > 120 ? 18 : 12), 700);
        if (a != null) {
          const ch = p > 0.5 ? (a - p) / p * 100 : null, up = ch == null || ch >= 0, col = ch == null ? MUTED : up ? TONE.up : TONE.down;
          const top = base - Math.max(ha, hb);
          out += ch == null ? num(cx - d * (bw / 2 + 3), base - ha - 12, 15, INK, 'middle', fmtK(a), 700) : num(cx, top - 40, 15, INK, 'middle', fmtK(a), 700);
          if (ch != null) out += num(cx, top - 14, 16, col, 'middle', (up ? '▲' : '▼') + Math.abs(ch).toFixed(0) + '%', 800);
        }
      });
      const ty = base + 60, c = b.sumBefore > 0.5 ? (b.sumNow - b.sumBefore) / b.sumBefore * 100 : null, col = c == null ? MUTED : c >= 0 ? TONE.up : TONE.down;
      out += rect(X0, ty, X1 - X0, 70, '#F2F8F5', 14);
      const digits = /^[\d-]+$/.test(b.range || '');   // days of the month beside the figure, days of the week beside the name
      const piece = (x, lab, val, colr) => { out += tx(x, ty + 26, 16, MUTED, 'middle', cut(b.range && !digits ? lab + ' - ' + b.range : lab, 40), 700) + num(x, ty + 56, 22, colr, 'middle', fmtN(val), 800); if (digits) out += num(x + (rtl ? -1 : 1) * (numW(fmtN(val), 22) / 2 + 30), ty + 56, 14, MUTED, 'middle', b.range, 600); };
      piece(rtl ? X1 - 160 : X0 + 160, b.now, b.sumNow, INK);
      piece(PW / 2, b.before, b.sumBefore, MUTED);
      if (c != null) { const ct = (c >= 0 ? '▲ ' : '▼ ') + Math.abs(c).toFixed(1) + '%', cw = numW(ct, 22) + 34, cx = rtl ? X0 + 120 : X1 - 120;
        out += rect(cx - cw / 2, ty + 16, cw, 38, col, 19, ' fill-opacity="0.14"') + num(cx, ty + 42, 22, col, 'middle', ct, 800); }
      y += h + 22;
      continue;
    }

    // a heat map: rows down, days across, one green from light to dark (grey = nothing)
    const heatFill = (t) => {
      if (!(t > 0)) return '#EEF1EF';
      const a = [0xD9, 0xF2, 0xE6], z = [0x0B, 0x5E, 0x40], k = 0.12 + 0.88 * Math.min(1, t);
      return '#' + a.map((c, i) => Math.round(c + (z[i] - c) * k).toString(16).padStart(2, '0')).join('');
    };
    if (b.k === 'heat') {
      const rows = (b.rows || []).slice(0, 10), days = b.days || []; if (!rows.length || !days.length) continue;
      const [hh, hs] = head(y, b.t), RH = 44, h = hh + 58 + RH * rows.length + 16;
      out += card(y, h) + hs;
      const nw = 190, tw = 74, gw = X1 - X0 - nw - tw, cw = gw / days.length, max = Math.max(1, ...rows.map((r) => Math.max(...r[1])));
      const colX = (j) => rtl ? X1 - nw - cw * (j + 1) : X0 + nw + cw * j, y0 = y + hh + 50;
      days.forEach((d, j) => { const cx = colX(j) + cw / 2; out += tx(cx, y0 - 26, 12, MUTED, 'middle', cut(d[0], 6), 700) + num(cx, y0 - 8, 13, INK, 'middle', d[1], 700); });
      out += tx(rtl ? X0 + tw / 2 : X1 - tw / 2, y0 - 8, 14, MUTED, 'middle', cut(b.tw || 'Total', 10), 700);
      rows.forEach((r, i) => {
        const cy = y0 + RH * i;
        const nm = Array.from(clean(r[0]));
        if (nm.length <= 16) out += tx(S, cy + RH / 2 + 6, 17, INK, aS, nm.join(''), 700);
        else { // a long name on two lines, broken at the space nearest the middle
          const w = nm.join('').split(' '); let l1 = '', k = 0;
          while (k < w.length && Array.from(l1 + ' ' + w[k]).length <= Math.max(10, nm.length / 2 + 3)) l1 = (l1 ? l1 + ' ' : '') + w[k++];
          if (!l1) { l1 = w[0]; k = 1; }
          out += tx(S, cy + RH / 2 - 3, 14, INK, aS, cut(l1, 18), 700) + tx(S, cy + RH / 2 + 14, 14, INK, aS, cut(w.slice(k).join(' '), 18), 700);
        }
        r[1].forEach((v, j) => { const t = v / max, x = colX(j) + 2;
          out += rect(x, cy + 2, cw - 4, RH - 6, heatFill(t), 6);
          if (v > 0 && cw >= 36) out += num(x + (cw - 4) / 2, cy + RH / 2 + 4, cw >= 52 ? 13 : 11, t > 0.55 ? '#FFFFFF' : INK, 'middle', fmtK(v), 700); });
        out += num(rtl ? X0 + tw / 2 : X1 - tw / 2, cy + RH / 2 + 5, 16, INK, 'middle', fmtK(r[2]), 800);
      });
      y += h + 22;
      continue;
    }
    // the last 30 days as a calendar: weeks down, weekdays across, each week's total at the end
    if (b.k === 'cal') {
      const vals = b.items || []; if (vals.length < 7) continue;
      const off = new Date(b.d0 + 'T12:00:00Z').getUTCDay(), weeks = Math.ceil((off + vals.length) / 7), max = Math.max(1, ...vals);
      const [hh, hs] = head(y, b.t), RH = 74, h = hh + 44 + RH * weeks + 70;
      out += card(y, h) + hs;
      const tw = 150, gw = X1 - X0 - tw, cw = gw / 7, y0 = y + hh + 40, colX = (j) => rtl ? X1 - cw * (j + 1) : X0 + cw * j;
      (b.wd || []).forEach((w, j) => { out += tx(colX(j) + cw / 2, y0 - 8, 15, MUTED, 'middle', cut(w, 8), 700); });
      const wsum = new Array(weeks).fill(0), dsum = new Array(7).fill(0), dcnt = new Array(7).fill(0), d0 = new Date(b.d0 + 'T12:00:00Z');
      vals.forEach((v, i) => {
        const p = off + i, wk = Math.floor(p / 7), wd = p % 7, x = colX(wd) + 3, cy = y0 + 6 + wk * RH, t = v / max, ink = t > 0.55 ? '#FFFFFF' : INK;
        wsum[wk] += v; dsum[wd] += v; dcnt[wd]++;
        out += rect(x, cy, cw - 6, RH - 8, heatFill(t), 10);
        out += num(rtl ? x + cw - 16 : x + 10, cy + 20, 13, ink, aS, String(new Date(d0.getTime() + i * 864e5).getUTCDate()).padStart(2, '0'), 700);
        if (v > 0) out += num(x + (cw - 6) / 2, cy + RH / 2 + 12, 18, ink, 'middle', fmtK(v), 800);
      });
      const wmax = Math.max(1, ...wsum);
      wsum.forEach((v, wk) => { const cy = y0 + 6 + wk * RH + RH / 2 - 4, bw = (tw - 70) * v / wmax, bs = rtl ? X0 + tw - 20 : X1 - tw + 20;
        out += rect(rtl ? bs - bw : bs, cy - 8, bw, 12, 'url(#gHHi)', 6) + num(rtl ? bs - bw - 6 : bs + bw + 6, cy + 3, 14, INK, aS, fmtK(v), 700); });
      const avg = dsum.map((v, j) => (dcnt[j] ? v / dcnt[j] : 0)), bj = avg.indexOf(Math.max(...avg)), by = y0 + 6 + weeks * RH + 8;
      out += rect(X0, by, X1 - X0, 50, '#FFF4DC', 14);
      out += tx(rtl ? X1 - 24 : X0 + 24, by + 32, 18, '#A35F00', aS, cut((b.best || '') + ' ' + ((b.wd || [])[bj] || ''), 40), 800);
      out += num(rtl ? X0 + 24 : X1 - 24, by + 32, 18, '#A35F00', aE, fmtN(avg[bj]), 800);
      y += h + 22;
      continue;
    }

    if (b.k === 'cells') {
      const items = b.items || []; if (!items.length) continue;
      const [hh, hs] = head(y, b.t, b.n), RH = 44, gap = 44, cw = (X1 - X0 - gap) / 2, n1 = Math.ceil(items.length / 2), h = hh + 14 + RH * n1 + 18;
      out += card(y, h) + hs + rect(PW / 2 - 0.5, y + hh + 18, 1, RH * n1 - 8, RULE);
      items.forEach((it, i) => {
        const c = i < n1 ? 0 : 1, r = c ? i - n1 : i, cy = y + hh + 14 + RH * r + RH / 2;
        const s0 = rtl ? X1 - c * (cw + gap) : X0 + c * (cw + gap), e0 = rtl ? s0 - cw : s0 + cw;
        out += tx(s0, cy + 7, 19, INK, aS, rl(cut(it[0], 32)), 500);
        if (it[1] !== '' && it[1] != null) out += num(e0, cy + 7, 20, INK, aE, fmtN(it[1], 1), 700);
        if (r < n1 - 1) out += rect(Math.min(s0, e0), cy + RH / 2, cw, 1, RULE);
      });
      y += h + 22;
      continue;
    }

    if (b.k === 'list') {
      const items = (b.items || []).slice(0, 12);
      const [hh, hs] = head(y, b.t);
      const RH = items.some((it) => it[2]) ? 64 : 54, h = hh + RH * Math.max(1, items.length) + 18;
      out += card(y, h) + hs;
      items.forEach((it, i) => {
        const cy = y + hh + RH * i + RH / 2;
        out += `<circle cx="${fromS(7)}" cy="${cy}" r="11" fill="${BAR}" fill-opacity="0.15"/><circle cx="${fromS(7)}" cy="${cy}" r="5" fill="${BAR}"/>`;
        if (it[2]) { out += tx(fromS(24), cy - 2, 21, INK, aS, cut(it[0], 40), 500) + tx(fromS(24), cy + 20, 17, MUTED, aS, cut(it[2], 50)); }
        else out += tx(fromS(24), cy + 7, 21, INK, aS, cut(it[0], 40), 500);
        if (it[1] !== '' && it[1] != null) out += num(E, cy + 8, 21, INK, aE, cut(it[1], 26), 700);
        if (i < items.length - 1) out += rect(X0, cy + RH / 2, X1 - X0, 1, RULE);
      });
      y += h + 22;
      continue;
    }
  }

  // the foot
  out += rect(PW / 2 - 30, y + 8, 60, 4, ACCENT, 2) + tx(PW / 2, y + 40, 18, MUTED, 'middle', 'Best Gas');
  const H = Math.ceil(y + 70);
  // meta.slice(a, b): one page of the drawing, from one cut to another, holding only the cards between them (resvg
  // panics on a card's clip that lies outside the canvas, so a page cannot simply be a window on the whole)
  const doc = (a, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${PW}" height="${h}" viewBox="0 ${a} ${PW} ${h}" font-family="${FONTS.join(', ')}">` +
    DEFS + rect(0, 0, PW, H, 'url(#gPage)') + rect(0, 0, PW, H, 'url(#pDots)') + body + '</svg>';
  if (meta) {
    meta.H = H;
    const pos = (v, end) => { const i = meta.cuts.indexOf(v); return i > 0 ? meta.at[i] : v <= 0 || i === 0 ? 0 : end; };
    meta.slice = (a, b) => doc(a, b - a, out.slice(pos(a, 0), pos(b, out.length)));
  }
  return doc(0, H, out);
}
