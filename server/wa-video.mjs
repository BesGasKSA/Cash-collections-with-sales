// The animated report that follows a WhatsApp report (the owner, 2026-12-15): "motion graphics", then "labels missing,
// slower, more detail", then "quantities, cities, the best and worst ten branches, all the details, normal (wide) width".
// WhatsApp plays no animation inside a picture, so a video follows the report. 1280x720 (16:9), 20 frames a second,
// H.264, no sound. Scenes, each left out when it has no data, each with time to read it (45 seconds or so in all):
//   intro    the logo draws in, the headline figure counts up, the change pops
//   tiles    six key figures, labels in full, figures counting up
//   cols     sales day by day: every bar grows, its day under it, peak, last day, average line
//   months   sales month by month (a month still running is lighter)
//   qty      quantities: total units, then every product's units, value and share
//   cities   sales by city: amount, share, number of branches selling
//   best     the ten best branches        worst   the ten lowest branches that sold, and how many sold nothing
//   bars     (other reports) the top five of their ranking
//   outro    the logo and the sign-off
// A progress line runs along the bottom; every scene after the intro carries a small header and a scene counter.
// Frames are SVG drawn here, PNGs by resvg, joined by ffmpeg, after the reply has gone (server.mjs waVideoQueue).
//
// Input (WhatsApp.gs waVideoSpec_): { lang, title, sub, hero:{label,value,unit,note,dir}, tiles:[[label,value,note,tone]],
//   cols:{t,items:[[label,value]]}, months:{t,items:[[label,value,partial]]}, qty:{units,n,items:[[name,units,amount]]},
//   cities:[[city,amount,branches]], best:[[name,amount,city]], worst:[[name,amount,city]], active, idle,
//   bars:{t,items:[[label,value]]} }
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const W = 1280, H = 720, FPS = 16;
const FONT_DIRS = ['/usr/share/fonts', '/usr/local/share/fonts'].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });
const GOLD = '#F4A11B', SOFT = '#9FE1CB', CREAM = '#F3EFE4', INK = '#0B3B30', MUTED = '#4A6B62', RULE = '#E3EFEA', RED = '#C0392B';
const TONE = { up: '#127A52', ok: '#127A52', down: '#B3261E', warn: '#A35F00' };
const WORDS = {
  ar: { low: 'أقل', high: 'أعلى', bestDay: 'أقوى يوم في الأسبوع:', key: 'الأرقام الرئيسية', avg: 'المتوسط', total: 'الإجمالي', peak: 'الأعلى', foot: 'تحصيل النقدية', qty: 'الكميات المباعة', units: 'وحدة مباعة',
    items: 'صنف', share: 'الحصة', value: 'القيمة', cities: 'المبيعات حسب المدينة', br: 'فرع', best: 'أفضل الفروع', worst: 'أقل الفروع مبيعاً',
    idle: 'فروع بلا مبيعات', of: 'من', partial: 'شهر جارٍ', thanks: 'شكراً لمتابعتكم' },
  en: { low: 'Low', high: 'High', bestDay: 'Strongest weekday:', key: 'Key figures', avg: 'Average', total: 'Total', peak: 'Peak', foot: 'Cash Collection', qty: 'Quantities sold', units: 'units sold',
    items: 'items', share: 'Share', value: 'Value', cities: 'Sales by city', br: 'branches', best: 'Top branches', worst: 'Lowest-selling branches',
    idle: 'branches with no sales', of: 'of', partial: 'month in progress', thanks: 'Thank you' },
  ur: { low: 'کم', high: 'زیادہ', bestDay: 'ہفتے کا سب سے مضبوط دن:', key: 'اہم اعداد', avg: 'اوسط', total: 'کل', peak: 'سب سے زیادہ', foot: 'کیش کلیکشن', qty: 'فروخت شدہ مقدار', units: 'یونٹ فروخت',
    items: 'اشیاء', share: 'حصہ', value: 'قیمت', cities: 'شہر کے لحاظ سے فروخت', br: 'برانچز', best: 'بہترین برانچز', worst: 'کم ترین فروخت والی برانچز',
    idle: 'برانچز بغیر فروخت', of: 'میں سے', partial: 'جاری مہینہ', thanks: 'شکریہ' }
};
let LOGO = null;
const logo = () => {
  if (LOGO == null) { try { LOGO = fs.readFileSync(new URL('../assets/mail-logo.png', import.meta.url)).toString('base64'); } catch (e) { LOGO = ''; } }
  return LOGO;
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x) => Math.max(0, Math.min(1, x));
const span = (t, a, b) => clamp((t - a) / (b - a));
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeIO = (x) => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const back = (x) => { const c = 1.5; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const fmt = (n, dec) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const short = (n) => { const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M' : a >= 1e4 ? Math.round(n / 1e3) + 'K' : fmt(n, 0); };

// how wide a text is, roughly, in pixels: enough to shrink a label until it fits
const charW = (ch) => /[0-9]/.test(ch) ? 0.58 : /[.,:·\s]/.test(ch) ? 0.3 : /[\u0600-\u06FF]/.test(ch) ? 0.5 : /[A-Z]/.test(ch) ? 0.66 : /[a-z]/.test(ch) ? 0.52 : 0.62;
const textW = (s, size) => Array.from(String(s == null ? '' : s)).reduce((w, ch) => w + charW(ch), 0) * size;
const fitSize = (s, maxW, size, min) => { let z = size; while (z > (min || 12) && textW(s, z) > maxW) z--; return z; };
const cutTo = (s, maxW, size) => { const a = Array.from(String(s == null ? '' : s)); if (textW(a.join(''), size) <= maxW) return a.join(''); while (a.length > 1 && textW(a.join('') + '…', size) > maxW) a.pop(); return a.join('').trim() + '…'; };
function wrap2(s, maxW, size) {
  const words = String(s == null ? '' : s).split(/\s+/).filter(Boolean), lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1], next = cur ? cur + ' ' + w : w;
    if (textW(next, size) <= maxW || !cur) lines[lines.length - 1] = next;
    else if (lines.length < 2) lines.push(w);
    else lines[1] = lines[1] + ' ' + w;
  }
  return lines.map((l) => cutTo(l, maxW, size));
}
function parseVal(v) {
  const s = String(v == null ? '' : v), m = /-?[\d,]*\.?\d+/.exec(s);
  if (!m) return null;
  const raw = m[0].replace(/,/g, ''), dec = raw.indexOf('.') >= 0 ? raw.split('.')[1].length : 0;
  return { n: Number(raw), dec, pre: s.slice(0, m.index), post: s.slice(m.index + m[0].length), comma: m[0].indexOf(',') >= 0 || Math.abs(Number(raw)) >= 1000 };
}
const counted = (v, p) => { const pv = parseVal(v); if (!pv) return String(v == null ? '' : v); const x = pv.n * p; return pv.pre + (pv.comma ? fmt(x, pv.dec) : x.toFixed(pv.dec)) + pv.post; };

const has = (a) => Array.isArray(a) && a.length > 0;
// the scenes this spec has, each [name, start, length]
export function videoScenes(spec) {
  const list = [['intro', 6]];
  if (has(spec.tiles)) list.push(['tiles', 6.5]);
  if (spec.pay && has(spec.pay.parts)) list.push(['pay', 6.5]);
  if (spec.eq && has(spec.eq.rows)) list.push(['eq', 7]);
  if (spec.dow && has(spec.dow.items)) list.push(['dow', 8]);
  if (spec.dowProd && has(spec.dowProd.items)) list.push(['dowProd', 7]);
  if (spec.week && has(spec.week.items)) list.push(['week', 8]);
  if (spec.mweek && has(spec.mweek.items)) list.push(['mweek', 8]);
  if (spec.heat && has(spec.heat.rows)) list.push(['heat', 8]);
  if (spec.heat2 && has(spec.heat2.rows)) list.push(['heat2', 8]);
  if (spec.periods && has(spec.periods.items)) list.push(['periods', 7.5]);
  if (spec.cal && has(spec.cal.items)) list.push(['cal', 7.5]);
  if (spec.pairs && has(spec.pairs.items)) list.push(['pairs', 8]);
  if (spec.stack && has(spec.stack.parts)) list.push(['stack', 7]);
  if (spec.cols && spec.cols.items && spec.cols.items.length > 1) list.push(['cols', 7]);
  if (spec.months && spec.months.items && spec.months.items.length > 1) list.push(['months', 6.5]);
  if (spec.pprod && has(spec.pprod.items)) list.push(['pprod', 7]);
  if (spec.qty && has(spec.qty.items)) list.push(['qty', 7]);
  if (spec.pcity && has(spec.pcity.items)) list.push(['pcity', 6.5]);
  if (has(spec.cities)) list.push(['cities', 6.5]);
  if (has(spec.best)) list.push(['best', 7]);
  if (has(spec.worst)) list.push(['worst', 7]);
  if (has(spec.up)) list.push(['up', 6.5]);
  if (has(spec.down)) list.push(['down', 6.5]);
  if (spec.bars && has(spec.bars.items)) list.push(['bars', 5.5]);
  (spec.ranks || []).forEach((r, i) => { if (r && has(r.items)) list.push(['rank' + i, r.items.length > 5 ? 7 : 6]); });
  list.push(['outro', 3.2]);
  let t = 0;
  return list.map(([n, d]) => { const s = [n, t, d]; t += d; return s; });
}
export function videoLength(spec) { const sc = videoScenes(spec), l = sc[sc.length - 1]; return l[1] + l[2]; }

const VICON = {
  swap: 'M4 8 H18 M14 4 L18 8 L14 12 M20 16 H6 M10 12 L6 16 L10 20',
  flame: 'M12 3 C15 7 18 9 18 14 A6 6 0 0 1 6 14 C6 11 8 9 9 7 C10 10 11 11 12 11 C12 8 11 6 12 3 Z',
  cal: 'M4 6 H20 V20 H4 Z M4 10 H20 M8 3 V7 M16 3 V7 M8 14 H10 M14 14 H16 M8 17 H10',
  bars: 'M5 20 V13 M10 20 V7 M15 20 V10 M20 20 V4 M3 20 H22',
  ring: 'M12 3 A9 9 0 1 0 12.01 3 M12 7.5 A4.5 4.5 0 1 0 12.01 7.5',
  receipt: 'M5 3 H19 V21 L16 19 L13 21 L10 19 L7 21 L5 19 Z M9 8 H15 M9 12 H15 M9 16 H12',
  medal: 'M8 3 L12 9 L16 3 M12 21 A6 6 0 1 0 12.01 9',
  grid: 'M4 4 H10 V10 H4 Z M14 4 H20 V10 H14 Z M4 14 H10 V20 H4 Z M14 14 H20 V20 H14 Z',
};
const SCENE_ICON = { tiles: 'grid', pay: 'ring', stack: 'ring', eq: 'receipt', dow: 'swap', dowProd: 'swap', week: 'swap', mweek: 'swap', periods: 'swap', pairs: 'swap',
  heat: 'flame', heat2: 'flame', cal: 'cal', cols: 'bars', months: 'bars' };
function frameSvg(spec, t) {
  const rtl = spec.lang === 'ar' || spec.lang === 'ur', dir = rtl ? 'rtl' : 'ltr', L = WORDS[spec.lang] || WORDS.en;
  // x as read: 0 is the reading start; X() puts it on the canvas, RX() a box of width w
  const X = (x) => rtl ? W - x : x, RX = (x, w) => rtl ? W - x - w : x;
  const aS = rtl ? 'end' : 'start', aE = rtl ? 'start' : 'end';
  const op = (v) => v != null && v < 1 ? ` opacity="${Math.max(0, v).toFixed(3)}"` : '';
  const T = (x, y, size, fill, body, weight, o, anchor) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor || 'middle'}" direction="${dir}"${weight ? ` font-weight="${weight}"` : ''}${op(o)}>${esc(body)}</text>`;
  const N = (x, y, size, fill, body, weight, o, anchor) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor || 'middle'}" direction="ltr" font-weight="${weight || 800}"${op(o)}>${esc(body)}</text>`;
  const card = (x, y, w, h, fill) => `<rect x="${(RX(x, w)).toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h}" rx="22" fill="${fill || '#FFFFFF'}"/>`;

  let o = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
  o += '<defs>' +
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="0.8"><stop offset="0" stop-color="#0B5D4B"/><stop offset="0.55" stop-color="#063D31"/><stop offset="1" stop-color="#03231C"/></linearGradient>' +
    '<radialGradient id="glow"><stop offset="0" stop-color="#F4A11B" stop-opacity="0.5"/><stop offset="1" stop-color="#F4A11B" stop-opacity="0"/></radialGradient>' +
    '<radialGradient id="mint"><stop offset="0" stop-color="#2BB589" stop-opacity="0.32"/><stop offset="1" stop-color="#2BB589" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3DDC97"/><stop offset="1" stop-color="#178A66"/></linearGradient>' +
    '<linearGradient id="barHi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFC857"/><stop offset="1" stop-color="#E0A526"/></linearGradient>' +
    '<linearGradient id="barLo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#BFE9D8"/><stop offset="1" stop-color="#8CCFB5"/></linearGradient>' +
    `<linearGradient id="hb" x1="${rtl ? 1 : 0}" y1="0" x2="${rtl ? 0 : 1}" y2="0"><stop offset="0" stop-color="#178A66"/><stop offset="1" stop-color="#3DDC97"/></linearGradient>` +
    `<linearGradient id="hbGold" x1="${rtl ? 1 : 0}" y1="0" x2="${rtl ? 0 : 1}" y2="0"><stop offset="0" stop-color="#E0A526"/><stop offset="1" stop-color="#FFC857"/></linearGradient>` +
    `<linearGradient id="hbRed" x1="${rtl ? 1 : 0}" y1="0" x2="${rtl ? 0 : 1}" y2="0"><stop offset="0" stop-color="#B3261E"/><stop offset="1" stop-color="#F08A7E"/></linearGradient>` +
    '<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0.4" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EEF8F3"/></linearGradient>' +
    `<linearGradient id="sweep" x1="${rtl ? 1 : 0}" y1="0" x2="${rtl ? 0 : 1}" y2="0"><stop offset="0" stop-color="#0B5D4B" stop-opacity="0"/><stop offset="0.45" stop-color="#2BB589" stop-opacity="0.85"/><stop offset="0.8" stop-color="#FFC857"/><stop offset="1" stop-color="#FFF4DC" stop-opacity="0.5"/></linearGradient>` +
    '<linearGradient id="shine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0"/><stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.55"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></linearGradient>' +
    '<radialGradient id="ember"><stop offset="0" stop-color="#FFE3A3"/><stop offset="0.4" stop-color="#F4A11B" stop-opacity="0.8"/><stop offset="1" stop-color="#F4A11B" stop-opacity="0"/></radialGradient>' +
    '<radialGradient id="halo"><stop offset="0.55" stop-color="#F4A11B" stop-opacity="0"/><stop offset="0.8" stop-color="#F4A11B" stop-opacity="0.28"/><stop offset="1" stop-color="#F4A11B" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="badge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFC857"/><stop offset="1" stop-color="#E0A526"/></linearGradient>' +
    `<pattern id="dots" width="34" height="34" patternUnits="userSpaceOnUse" patternTransform="translate(${((t * 6) % 34).toFixed(2)} ${((t * 3) % 34).toFixed(2)})"><circle cx="3" cy="3" r="1.4" fill="#FFFFFF" fill-opacity="0.07"/></pattern>` +
    '</defs>';
  o += `<rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="${W}" height="${H}" fill="url(#dots)"/>`;
  // a thin brand stripe along the top edge
  o += `<rect x="0" y="0" width="${W}" height="4" fill="${GOLD}" opacity="0.85"/>`;
  const dx = Math.sin(t * 0.45) * 60, dy = Math.cos(t * 0.38) * 40;
  o += `<circle cx="${X(1000) + dx}" cy="${140 + dy}" r="420" fill="url(#mint)"/>`;
  o += `<circle cx="${X(180) - dx}" cy="${640 - dy}" r="360" fill="url(#glow)" opacity="0.32"/>`;
  o += `<g transform="rotate(${(t * 8).toFixed(2)} ${X(1080)} 120)" opacity="0.09"><circle cx="${X(1080)}" cy="120" r="260" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-dasharray="6 14"/><circle cx="${X(1080)}" cy="120" r="320" fill="none" stroke="#FFFFFF" stroke-width="1"/></g>`;
  o += T(W / 2, 700, 130, '#FFFFFF', 'BEST GAS', 900, 0.04);
  for (let k = 0; k < 26; k++) {
    const rnd = (n) => { const x = Math.sin((k + 1) * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x); };
    const sp = 30 + rnd(1) * 55, life = (H + 80) / sp, ph = ((t + rnd(2) * life) % life) / life, y = H + 40 - ph * (H + 80);
    const x = rnd(3) * W + Math.sin(t * (0.6 + rnd(4)) + k) * 26, r = 2 + rnd(5) * 5, a = Math.sin(ph * Math.PI) * (0.35 + rnd(6) * 0.5) * (0.7 + 0.3 * Math.sin(t * 6 + k));
    o += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r * 3).toFixed(1)}" fill="url(#ember)" opacity="${Math.max(0, a).toFixed(3)}"/>`;
  }

  const scenes = videoScenes(spec), total = videoLength(spec);
  const cur = scenes.find(([, s, d]) => t >= s && t < s + d) || scenes[scenes.length - 1];
  const [name, s0, dur] = cur, lt = t - s0, last = cur === scenes[scenes.length - 1];
  const vis = Math.min(easeOut(span(lt, 0, 0.5)), last ? 1 : 1 - easeIO(span(lt, dur - 0.45, dur)));
  const slide = (1 - easeOut(span(lt, 0, 0.6))) * 36;
  const L64 = logo();
  const logoAt = (cx, cy, R, draw, id) => {
    if (!L64) return '';
    const circ = 2 * Math.PI * (R + 10);
    return `<clipPath id="lc${id}"><circle cx="${cx}" cy="${cy}" r="${(R * 0.86).toFixed(1)}"/></clipPath>` +
      `<circle cx="${cx}" cy="${cy}" r="${R + 10}" fill="none" stroke="${GOLD}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * (1 - draw)).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>` +
      `<image x="${cx - R}" y="${cy - R}" width="${2 * R}" height="${2 * R}" clip-path="url(#lc${id})" xlink:href="data:image/png;base64,${L64}"/>`;
  };
  const content = scenes.filter(([n]) => n !== 'intro' && n !== 'outro'), ci = content.findIndex(([n]) => n === name);

  // the small header every content scene shares: logo, report title, period, and "3 / 8  Scene title"
  const header = (sceneTitle) => {
    let h = `<g opacity="${vis.toFixed(3)}">${logoAt(X(70), 60, 32, 1, 's')}`;
    const tz = fitSize(spec.title, 560, 28, 18);
    h += T(X(124), 54, tz, '#FFFFFF', cutTo(spec.title, 560, tz), 800, 1, aS);
    if (spec.sub) { const sz = fitSize(spec.sub, 560, 17, 12); h += T(X(124), 84, sz, SOFT, cutTo(spec.sub, 560, sz), 500, 1, aS); }
    const sz = fitSize(sceneTitle, 540, 24, 16), st = cutTo(sceneTitle, 540, sz), pw = textW(st, sz) * 1.12 + 108;
    h += `<rect x="${RX(1240 - pw, pw).toFixed(1)}" y="34" width="${pw.toFixed(1)}" height="50" rx="25" fill="#FFFFFF" fill-opacity="0.08" stroke="${GOLD}" stroke-opacity="0.55"/>`;
    h += N(X(1240 - pw + 34), 66, 18, GOLD, `${ci + 1}/${content.length}`, 800, 1, 'middle');
    const bxc = X(1240 - pw - 34), pop = back(span(lt, 0.15, 0.75));
    h += `<g transform="translate(${bxc.toFixed(1)} 59) scale(${Math.max(0.01, pop).toFixed(3)}) rotate(${((1 - pop) * -60).toFixed(1)})"><rect x="-25" y="-25" width="50" height="50" rx="15" fill="url(#badge)"/>` +
      `<g transform="translate(-13 -13) scale(1.083)"><path d="${VICON[SCENE_ICON[name] || 'medal']}" fill="none" stroke="#063D31" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g></g>`;
    // the scene number, large and faint, low at the reading start
    h += N(X(60), 700, 150, '#FFFFFF', String(ci + 1).padStart(2, '0'), 900, 0.05, rtl ? 'end' : 'start');
    h += T(X(1240 - 18), 66, sz, '#FFFFFF', st, 800, 1, aE);
    return h + '</g>';
  };

  if (name === 'intro') {
    const sL = back(span(lt, 0, 0.8)), lx = X(290);
    o += `<circle cx="${lx}" cy="330" r="230" fill="url(#halo)"${op(vis * (0.7 + 0.3 * Math.sin(t * 3)))}/>`;
    for (let k = 0; k < 3; k++) { const ph = ((lt + k * 0.75) % 2.25) / 2.25; o += `<circle cx="${lx}" cy="330" r="${(135 + ph * 140).toFixed(1)}" fill="none" stroke="${GOLD}" stroke-width="2" opacity="${((1 - ph) * 0.45 * vis * span(lt, 0.6, 1)).toFixed(3)}"/>`; }
    const spk = ((spec.hero || {}).spark || []).map(Number);
    if (spk.length > 2 && spk.some((v) => v > 0)) {
      const mx = Math.max(...spk, 1), pS = easeOut(span(lt, 2.0, 3.6)), n = spk.length, x0s = 520, wS = 700, yb = 470, hS = 34;
      const pts = spk.map((v, i) => [X(x0s + wS * i / (n - 1)), yb - hS * v / mx]);
      const cut = Math.max(2, Math.ceil(n * pS)), seg = pts.slice(0, cut);
      o += `<polyline points="${seg.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}" fill="none" stroke="${GOLD}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"${op(vis * 0.9)}/>`;
      const lp = seg[seg.length - 1]; o += `<circle cx="${lp[0].toFixed(1)}" cy="${lp[1].toFixed(1)}" r="6" fill="#FFF4DC"${op(vis)}/>`;
    }
    if (sL > 0.01) o += `<g opacity="${vis.toFixed(3)}" transform="translate(${lx} 330) scale(${sL.toFixed(3)}) translate(${-lx} -330)">${logoAt(lx, 330, 120, easeOut(span(lt, 0.1, 1.2)), 'b')}</g>`;
    const pT = easeOut(span(lt, 0.5, 1.3)), x0 = 520, tw = 700;
    o += `<rect x="${RX(x0 - 30, 4).toFixed(1)}" y="${150 + (1 - pT) * 40}" width="4" height="${(360 * pT).toFixed(1)}" rx="2" fill="${GOLD}"${op(vis)}/>`;
    const tz = fitSize(spec.title, tw, 46, 26);
    o += T(X(x0), 196 + (1 - pT) * 24, tz, '#FFFFFF', cutTo(spec.title, tw, tz), 800, pT * vis, aS);
    if (spec.sub) { const sz = fitSize(spec.sub, tw, 24, 15); o += T(X(x0), 236 + (1 - pT) * 24, sz, SOFT, cutTo(spec.sub, tw, sz), 500, pT * vis, aS); }
    const h = spec.hero || {};
    if (h.label) { const lz = fitSize(h.label, tw, 26, 16); o += T(X(x0), 316, lz, SOFT, cutTo(h.label, tw, lz), 600, easeOut(span(lt, 1.1, 1.5)) * vis, aS); }
    if (h.value != null && h.value !== '') {
      const p = easeOut(span(lt, 1.2, 3.4)), full = counted(h.value, 1), vz = fitSize(full, (tw - 110) / 1.16, 104, 44);
      o += N(X(x0), 316 + vz * 0.95, vz, '#FFFFFF', counted(h.value, p), 900, easeOut(span(lt, 1.15, 1.4)) * vis, aS);
      if (h.unit) o += T(X(x0 + textW(full, vz) * 1.16 + 20), 316 + vz * 0.95, 28, SOFT, h.unit, 700, p * vis, aS);
    }
    if (h.note) {
      const pP = span(lt, 3.3, 3.8), sc = pP > 0 ? back(pP) : 0, up = h.dir === 'up', col = up ? '#3DDC97' : h.dir === 'down' ? '#FF8A80' : SOFT;
      const txt = (h.dir ? (up ? '▲ ' : '▼ ') : '') + h.note, nz = fitSize(txt, 600, 24, 15), pw = Math.min(680, textW(txt, nz) + 56), cx = X(x0 + pw / 2);
      if (sc > 0) o += `<g opacity="${vis.toFixed(3)}" transform="translate(${cx.toFixed(1)} 520) scale(${sc.toFixed(3)})"><rect x="${(-pw / 2).toFixed(1)}" y="-28" width="${pw.toFixed(1)}" height="56" rx="28" fill="${col}" fill-opacity="0.18" stroke="${col}" stroke-opacity="0.55"/>${T(0, 9, nz, col, cutTo(txt, 620, nz), 800)}</g>`;
    }
  }

  if (name === 'intro' && has((spec.hero || {}).side)) {
    // the figures beside the headline (sent and banked, before and the difference)
    spec.hero.side.forEach((sd, i) => {
      const pS = easeOut(span(lt, 3.6 + i * 0.25, 4.1 + i * 0.25)), x = 520 + i * 260;
      o += T(X(x), 580, 17, SOFT, cutTo(sd[0], 240, 17), 600, pS * vis, aS);
      o += N(X(x), 614, fitSize(String(sd[1]), 240, 26, 16), '#FFFFFF', sd[1], 800, pS * vis, aS);
    });
  }

  if (name === 'tiles') {
    o += header(L.key);
    const items = spec.tiles.slice(0, 6), n = items.length, cols = n <= 4 ? 2 : 3, rows = Math.ceil(n / cols);
    const gx = 22, tw = (1200 - (cols - 1) * gx) / cols, th = rows === 1 ? 300 : 250, y0 = 130 + (rows === 1 ? 80 : 0);
    items.forEach((it, i) => {
      const c = i % cols, r = Math.floor(i / cols), x = 40 + c * (tw + gx), y = y0 + r * (th + gx) + slide;
      const pI = span(lt, 0.35 + i * 0.3, 0.95 + i * 0.3), sc = pI > 0 ? back(pI) : 0;
      if (sc <= 0) return;
      const bx = RX(x, tw), cx = bx + tw / 2, cy = y + th / 2, pad = 30;
      o += `<g opacity="${vis.toFixed(3)}" transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${Math.min(1, sc).toFixed(3)}) translate(${(-cx).toFixed(1)} ${(-cy).toFixed(1)})">`;
      o += `<rect x="${bx.toFixed(1)}" y="${y.toFixed(1)}" width="${tw.toFixed(1)}" height="${th}" rx="24" fill="url(#tile)"/>`;
      o += `<rect x="${bx.toFixed(1)}" y="${y.toFixed(1)}" width="${tw.toFixed(1)}" height="8" rx="4" fill="${it[3] === 'down' ? '#B3261E' : it[3] === 'warn' ? '#E0A526' : '#2BB589'}"/>`;
      const lines = wrap2(it[0], tw - pad * 2, 22);
      lines.forEach((ln, j) => { o += T(X(x + pad), y + 54 + j * 28, 22, MUTED, ln, 700, 1, aS); });
      const full = counted(it[1], 1), vz = fitSize(full, tw - pad * 2, 50, 22), vtxt = counted(it[1], easeOut(span(lt, 0.6 + i * 0.3, 2.2 + i * 0.3)));
      const ar = /[\u0600-\u06FF]/.test(full);
      o += N(X(x + pad), y + 54 + lines.length * 28 + 22 + vz * 0.8, vz, TONE[it[3]] || INK, ar ? vtxt.replace(/\s*[\u0600-\u06FF]+\s*/g, ' / ') : vtxt, 900, 1, aS);
      if (it[2]) { const nz = fitSize(it[2], tw - pad * 2, 18, 12); o += T(X(x + pad), y + th - 26, nz, MUTED, cutTo(it[2], tw - pad * 2, nz), 500, easeOut(span(lt, 1.5 + i * 0.3, 2.1 + i * 0.3)), aS); }
      o += '</g>';
    });
  }

  // a column chart in one white card: every bar grows, its label under it, peak and last labelled, the average line
  const columns = (title, items, opts) => {
    const n = items.length, vals = items.map((c) => Math.max(0, Number(c[1] || 0))), max = Math.max(...vals, 1), sum = vals.reduce((a, b) => a + b, 0);
    const full = items.filter((c) => !c[2]), avg = (full.length ? full.reduce((a, c) => a + Math.max(0, Number(c[1] || 0)), 0) / full.length : sum / n), peak = vals.indexOf(max);
    const cy0 = 120 + slide, ch = 570;
    let g = `<g opacity="${vis.toFixed(3)}">` + card(40, cy0, 1200, ch);
    const tz = fitSize(title, 640, 28, 18);
    g += T(X(76), cy0 + 50, tz, INK, cutTo(title, 640, tz), 800, 1, aS);
    const sumTxt = L.total + '  ' + fmt(sum, 0) + '     ' + L.avg + '  ' + fmt(avg, 0) + '     ' + L.peak + '  ' + fmt(max, 0);
    g += T(X(1204), cy0 + 50, fitSize(sumTxt, 520, 20, 13), MUTED, sumTxt, 700, easeOut(span(lt, 0.6, 1.2)), aE);
    const x0 = 90, x1 = 1190, base = cy0 + ch - 70, top = cy0 + 120, stepX = (x1 - x0) / n, bw = Math.min(56, stepX * 0.64);
    for (let k = 1; k <= 4; k++) { const gy = base - (base - top) * k / 4; g += `<line x1="${X(x0)}" y1="${gy.toFixed(1)}" x2="${X(x1)}" y2="${gy.toFixed(1)}" stroke="${RULE}" stroke-width="1.5"/>`; g += N(X(x0 - 8), gy + 5, 14, '#93AAA2', short(max * k / 4), 600, 1, aE); }
    g += `<line x1="${X(x0)}" y1="${base}" x2="${X(x1)}" y2="${base}" stroke="#C9DDD5" stroke-width="2"/>`;
    const every = n > 20 ? 2 : 1;
    vals.forEach((v, i) => {
      const cx = X(x0 + stepX * (i + 0.5)), st = 0.6 + i * (2.0 / n), pB = back(span(lt, st, st + 0.7)), hh = Math.max(0, (base - top) * v / max * Math.min(pB, 1.05));
      const lastB = i === n - 1, part = !!items[i][2];
      g += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${(base - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${Math.min(8, bw / 2).toFixed(1)}" fill="url(#${part ? 'barLo' : lastB && !opts.months ? 'barHi' : i === peak ? 'barHi' : 'bar'})"/>`;
      if ((n - 1 - i) % every === 0) {
        const lab = String(items[i][0] == null ? '' : items[i][0]), room = stepX * every - 4, lz = fitSize(lab, room, 16, 10);
        g += T(cx, base + 28, lz, MUTED, cutTo(lab, room, lz), 600, easeOut(span(lt, st, st + 0.5)), 'middle');
      }
      if ((lastB || i === peak || (opts.months && n <= 12)) && pB > 0.95) {
        const vt = short(v), vz = fitSize(vt, Math.max(stepX - 2, 44), 17, 11);
        g += N(cx, base - hh - 12, vz, i === peak ? '#A35F00' : INK, vt, 800, span(lt, st + 0.6, st + 1.0), 'middle');
      }
    });
    const pA = easeOut(span(lt, 3.0, 3.8)), ay = base - (base - top) * avg / max;
    if (pA > 0) {
      g += `<line x1="${X(x0)}" y1="${ay.toFixed(1)}" x2="${X(x0 + (x1 - x0) * pA).toFixed(1)}" y2="${ay.toFixed(1)}" stroke="${GOLD}" stroke-width="3" stroke-dasharray="10 8"/>`;
      // the average's figure is in the card's header line; a chip on the line covered the bars' own labels
    }
    if (opts.months && items.some((c) => c[2])) g += T(X(1204), cy0 + ch - 20, 16, MUTED, '▮ ' + L.partial, 600, span(lt, 1, 1.5), aE);
    return g + '</g>';
  };
  if (name === 'cols') { o += header(spec.cols.t); o += columns(spec.cols.t, spec.cols.items.slice(-31), {}); }
  if (name === 'months') { o += header(spec.months.t); o += columns(spec.months.t, spec.months.items.slice(-12), { months: true }); }

  // a ranked row: rank chip, name (and city under it), a bar from the start, the amount and share at the end
  const rankRow = (x, y, w, i, nameTxt, subTxt, v, max, sum, fillId, chip, st) => {
    const pR = easeOut(span(lt, st, st + 0.5)), pB = easeOut(span(lt, st + 0.15, st + 1.1));
    if (pR <= 0) return '';
    let g = `<g opacity="${pR.toFixed(3)}">`;
    g += `<circle cx="${X(x + 20)}" cy="${y + 2}" r="17" fill="${chip}"/>` + N(X(x + 20), y + 9, 17, '#FFFFFF', String(i), 800);
    const room = subTxt ? w * 0.5 : w * 0.62, nz = fitSize(nameTxt, room / 1.15, 22, 14), nt = cutTo(nameTxt, room / 1.15, nz);
    g += T(X(x + 48), y + 9, nz, INK, nt, 800, 1, aS);
    if (subTxt) g += T(X(x + 48 + textW(nt, nz) * 1.15 + 14), y + 8, 15, '#7C958D', cutTo(subTxt, w * 0.18, 15), 600, 1, aS);
    const amt = fmt(v * pB, 0), share = sum > 0 ? Math.round(v / sum * 100) + '%' : '';
    g += N(X(x + w), y + 9, 20, INK, amt, 800, 1, aE);
    if (share) g += N(X(x + w - textW(fmt(v, 0), 20) - 16), y + 8, 15, MUTED, share, 700, pB, aE);
    const bx0 = x + 48, bwMax = w - 48, bw = bwMax * v / max * pB;
    g += `<rect x="${RX(bx0, bwMax).toFixed(1)}" y="${y + 20}" width="${bwMax.toFixed(1)}" height="12" rx="6" fill="#EDF4F1"/>`;
    g += `<rect x="${RX(bx0, bw).toFixed(1)}" y="${y + 20}" width="${Math.max(0, bw).toFixed(1)}" height="12" rx="6" fill="url(#${fillId})"/>`;
    return g + '</g>';
  };
  const medal = (i) => ['#E0A526', '#9AA7A3', '#C17A45'][i] || '#5E8C7E';

  if (name === 'qty') {
    const q = spec.qty, items = q.items.slice(0, 8), maxU = Math.max(...items.map((x) => Number(x[1] || 0)), 1), sumU = Number(q.units || 0) || items.reduce((a, x) => a + Number(x[1] || 0), 0);
    o += header(L.qty);
    o += `<g opacity="${vis.toFixed(3)}">`;
    // the summary card: total units counting up, number of items
    o += card(40, 120 + slide, 330, 570, '#0E4A3C');
    const pU = easeOut(span(lt, 0.5, 2.4)), ut = fmt(Math.round(sumU * pU), 0), uz = fitSize(fmt(sumU, 0), 280, 76, 30);
    o += N(X(205), 330 + slide, uz, '#FFFFFF', ut, 900, 1, 'middle');
    o += T(X(205), 380 + slide, 24, SOFT, L.units, 700, 1, 'middle');
    o += `<line x1="${X(90)}" y1="${430 + slide}" x2="${X(320)}" y2="${430 + slide}" stroke="#FFFFFF" stroke-opacity="0.15"/>`;
    o += N(X(205), 500 + slide, 46, GOLD, String(q.n || items.length), 900, easeOut(span(lt, 1.2, 1.8)), 'middle');
    o += T(X(205), 540 + slide, 22, SOFT, L.items, 700, easeOut(span(lt, 1.2, 1.8)), 'middle');
    // every product: units, value, share of the units
    o += card(390, 120 + slide, 850, 570);
    o += T(X(424), 168 + slide, 24, INK, L.qty, 800, 1, aS);
    o += T(X(1204), 168 + slide, 17, MUTED, L.value, 700, 1, aE);
    const rh = Math.min(62, 470 / items.length);
    items.forEach((it, i) => {
      const y = 214 + slide + i * rh, st = 0.6 + i * 0.32, pB = easeOut(span(lt, st + 0.15, st + 1.1)), pR = easeOut(span(lt, st, st + 0.5));
      if (pR <= 0) return;
      const u = Number(it[1] || 0), w = 790, x = 424;
      o += `<g opacity="${pR.toFixed(3)}">`;
      const nz = fitSize(it[0], 330, 21, 13);
      o += T(X(x), y + 6, nz, INK, cutTo(it[0], 330, nz), 800, 1, aS);
      o += N(X(x + 470), y + 6, 21, '#127A52', fmt(u * pB, 0), 900, 1, aE);
      o += N(X(x + 540), y + 6, 15, MUTED, sumU > 0 ? Math.round(u / sumU * 100) + '%' : '', 700, pB, aE);
      o += N(X(x + w - 10), y + 6, 18, INK, fmt(Number(it[2] || 0) * pB, 0), 700, 1, aE);
      const bw = 470 * u / maxU * pB;
      o += `<rect x="${RX(x, 470).toFixed(1)}" y="${y + 16}" width="470" height="10" rx="5" fill="#EDF4F1"/>`;
      o += `<rect x="${RX(x, bw).toFixed(1)}" y="${y + 16}" width="${Math.max(0, bw).toFixed(1)}" height="10" rx="5" fill="url(#${i === 0 ? 'hbGold' : 'hb'})"/>`;
      o += '</g>';
    });
    o += '</g>';
  }

  if (name === 'cities') {
    const items = spec.cities.slice(0, 8), max = Math.max(...items.map((x) => Number(x[1] || 0)), 1), sum = items.reduce((a, x) => a + Number(x[1] || 0), 0);
    o += header(L.cities);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 170 + slide, 24, INK, L.cities, 800, 1, aS);
    o += T(X(1204), 170 + slide, 17, MUTED, L.total + '  ' + fmt(sum, 0), 700, 1, aE);
    const rh = Math.min(64, 470 / items.length);
    items.forEach((it, i) => {
      const nb = Number(it[2] || 0), sub = nb ? nb + ' ' + L.br : '';
      o += rankRow(76, 222 + slide + i * rh, 1128, i + 1, it[0], sub, Number(it[1] || 0), max, sum, i === 0 ? 'hbGold' : 'hb', medal(i), 0.5 + i * 0.32);
    });
    o += '</g>';
  }

  // the best and the worst ten: two columns of five
  const tenScene = (list, title, worst) => {
    o += header(title);
    const items = list.slice(0, 10), vals = items.map((x) => Number(x[1] || 0)), max = Math.max(...vals, 1), sum = spec.best ? null : null;
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 170 + slide, 24, worst ? RED : INK, title, 800, 1, aS);
    if (worst && spec.idle) o += T(X(1204), 170 + slide, 18, RED, '+ ' + spec.idle + ' ' + L.idle, 700, easeOut(span(lt, 2.5, 3.2)), aE);
    else if (spec.active) o += T(X(1204), 170 + slide, 17, MUTED, items.length + ' ' + L.of + ' ' + spec.active + ' ' + L.br, 700, 1, aE);
    const colW = 552, rows = Math.ceil(items.length / 2) || 1, rh = Math.min(92, 460 / Math.max(rows, 5));
    items.forEach((it, i) => {
      const c = items.length > 5 ? Math.floor(i / 5) : 0, r = items.length > 5 ? i % 5 : i, x = 76 + c * (colW + 24), y = 230 + slide + r * rh;
      const rank = worst ? (spec.active ? spec.active - i : i + 1) : i + 1;
      o += rankRow(x, y, colW, rank, it[0], it[2] || '', vals[i], max, 0, worst ? 'hbRed' : i === 0 ? 'hbGold' : 'hb', worst ? '#B3261E' : medal(i), 0.5 + i * 0.28);
    });
    o += '</g>';
    return sum;
  };
  if (name === 'best') tenScene(spec.best, L.best, false);
  if (name === 'worst') tenScene(spec.worst, L.worst, true);

  const PAL = ['#2BB589', '#F4A11B', '#3B82C4', '#E0684B', '#9B7FD1', '#5E8C7E', '#D4B106'];
  if (name === 'stack' || name === 'pay') {
    const st = name === 'pay' ? spec.pay : spec.stack, parts = st.parts.filter((p) => Number(p[2] || 0) > 0), sum = parts.reduce((a, p) => a + Number(p[2] || 0), 0) || 1;
    o += header(st.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    // the donut: each stage sweeps in, in turn
    const cx = X(300), cy = 405 + slide, r = 165, sw = 48, C2 = 2 * Math.PI * r, pD = easeOut(span(lt, 0.4, 2.4));
    o += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#EDF4F1" stroke-width="${sw}"/>`;
    let acc = 0;
    parts.forEach((p, i) => {
      const f = Number(p[2]) / sum, len = Math.max(0, Math.min(f, pD - acc)) * C2;
      if (len > 0.5) o += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${PAL[i % PAL.length]}" stroke-width="${sw}" stroke-dasharray="${Math.max(0, len - 3).toFixed(1)} ${C2.toFixed(1)}" stroke-dashoffset="${(-acc * C2).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})${rtl ? ` scale(-1 1) translate(${-2 * cx} 0)` : ''}"/>`;
      acc += f;
    });
    const r0 = st.rows && st.rows[0];
    if (r0) { o += T(cx, cy - 14, 18, MUTED, cutTo(r0[0], 220, 18), 700, pD); o += N(cx, cy + 26, fitSize(String(r0[1]), 230, 34, 16), INK, r0[1], 900, pD); }
    else { const lb = (spec.hero || {}).label || ''; o += T(cx, cy - 14, 18, MUTED, cutTo(lb, 220, 18), 700, pD); o += N(cx, cy + 26, fitSize(fmt(sum, 0), 230, 36, 16), INK, fmt(sum * pD, 0), 900, pD); }
    // the legend: every stage, its amount and share
    const lx = 600, rh = Math.min(54, 300 / parts.length);
    o += T(X(lx), 172 + slide, 24, INK, st.t, 800, 1, aS);
    parts.forEach((p, i) => {
      const y = 214 + slide + i * rh, pL = easeOut(span(lt, 0.6 + i * 0.25, 1.1 + i * 0.25));
      o += `<rect x="${RX(lx, 20).toFixed(1)}" y="${y - 14}" width="20" height="20" rx="5" fill="${PAL[i % PAL.length]}"${op(pL)}/>`;
      const lz = fitSize(p[1], 400, 20, 13);
      o += T(X(lx + 34), y + 2, lz, INK, cutTo(p[1], 400, lz), 700, pL, aS);
      o += N(X(1204), y + 2, 20, INK, fmt(Number(p[2]) * pL, 0), 800, pL, aE);
      o += N(X(1204 - 128), y + 2, 16, MUTED, Math.round(Number(p[2]) / sum * 100) + '%', 700, pL, aE);
    });
    // the totals: sent, banked, remaining
    (st.rows || []).forEach((rw, i) => {
      const x = 600 + i * 205, y = 560 + slide, pR = easeOut(span(lt, 2.4 + i * 0.3, 3.0 + i * 0.3));
      o += `<rect x="${RX(x, 190).toFixed(1)}" y="${y - 40}" width="190" height="104" rx="16" fill="#F2F8F5"${op(pR)}/>`;
      o += T(X(x + 16), y - 8, 16, MUTED, cutTo(rw[0], 160, 16), 700, pR, aS);
      o += N(X(x + 16), y + 34, fitSize(String(rw[1]), 160, 26, 14), i === 2 ? '#A35F00' : INK, rw[1], 900, pR, aS);
    });
    o += '</g>';
  }

  // now against before: two bars per row, the change at the end
  const pairScene = (P, money) => {
    const items = P.items.slice(0, 8), max = Math.max(...items.map((x) => Math.max(Number(x[1] || 0), Number(x[2] || 0))), 1);
    o += header(P.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 170 + slide, 24, INK, P.t, 800, 1, aS);
    // the key: now, before
    const kx = 1204;
    o += `<rect x="${RX(kx - 16, 16).toFixed(1)}" y="${156 + slide}" width="16" height="16" rx="4" fill="#C9D5D1"/>` + T(X(kx - 24), 170 + slide, 17, MUTED, P.before, 700, 1, aE);
    const kx2 = kx - 50 - textW(P.before, 17);
    o += `<rect x="${RX(kx2 - 16, 16).toFixed(1)}" y="${156 + slide}" width="16" height="16" rx="4" fill="#2BB589"/>` + T(X(kx2 - 24), 170 + slide, 17, MUTED, P.now, 700, 1, aE);
    const rh = Math.min(62, 470 / items.length), bx = 400, bwMax = 560;
    items.forEach((it, i) => {
      const y = 214 + slide + i * rh, st = 0.5 + i * 0.3, pR = easeOut(span(lt, st, st + 0.5)), pB = easeOut(span(lt, st + 0.15, st + 1.1));
      if (pR <= 0) return;
      const a = Number(it[1] || 0), b = Number(it[2] || 0), ch = b > 0.5 ? (a - b) / b * 100 : null, up = a >= b;
      o += `<g opacity="${pR.toFixed(3)}">`;
      const nz = fitSize(it[0], 300 / 1.15, 21, 13);
      o += T(X(76), y + 12, nz, INK, cutTo(it[0], 300 / 1.15, nz), 800, 1, aS);
      const wa = bwMax * a / max * pB, wb = bwMax * b / max * pB;
      o += `<rect x="${RX(bx, wa).toFixed(1)}" y="${y - 8}" width="${Math.max(0, wa).toFixed(1)}" height="14" rx="7" fill="url(#hb)"/>`;
      o += `<rect x="${RX(bx, wb).toFixed(1)}" y="${y + 10}" width="${Math.max(0, wb).toFixed(1)}" height="10" rx="5" fill="#C9D5D1"/>`;
      o += N(X(bx + wa + 10), y + 4, 16, INK, money ? short(a * pB) : fmt(a * pB, 0), 800, pB, aS);
      o += N(X(bx + wb + 10), y + 21, 13, MUTED, money ? short(b) : fmt(b, 0), 700, pB, aS);
      const cTxt = ch == null ? (a > 0.5 ? '▲ ' + (money ? short(a) : fmt(a, 0)) : '—') : (up ? '▲ ' : '▼ ') + Math.abs(ch).toFixed(1) + '%', good = it[3] ? !up || a === b : up, col = ch == null && !(a > 0.5) ? MUTED : a === b ? MUTED : good ? '#127A52' : '#B3261E';
      const cw = textW(cTxt, 17) + 26;
      o += `<rect x="${RX(1204 - cw, cw).toFixed(1)}" y="${y - 8}" width="${cw.toFixed(1)}" height="30" rx="15" fill="${col}" fill-opacity="0.12"${op(pB)}/>`;
      o += N(X(1204 - cw / 2), y + 13, 17, col, cTxt, 800, pB, 'middle');
      o += '</g>';
    });
    o += '</g>';
  };
  if (name === 'pairs') pairScene(spec.pairs, true);
  if (name === 'dow') pairScene(spec.dow, true);

  // one green, light to dark: the more sold, the darker; nothing sold is a grey cell
  const heatFill = (t) => {
    if (!(t > 0)) return '#EEF1EF';
    const a = [0xD9, 0xF2, 0xE6], b = [0x0B, 0x5E, 0x40], k = 0.12 + 0.88 * Math.min(1, t);
    return '#' + a.map((c, i) => Math.round(c + (b[i] - c) * k).toString(16).padStart(2, '0')).join('');
  };
  const heatInk = (t) => (t > 0.55 ? '#FFFFFF' : INK);
  const heatLegend = (x, y) => {
    o += T(X(x), y + 14, 15, MUTED, L.low || '', 700, 1, aS);
    for (let i = 0; i < 5; i++) o += `<rect x="${RX(x + 46 + i * 30, 26).toFixed(1)}" y="${y}" width="26" height="18" rx="5" fill="${heatFill((i + 0.5) / 5)}"/>`;
    o += T(X(x + 46 + 5 * 30 + 6), y + 14, 15, MUTED, L.high || '', 700, 1, aS);
  };

  // branches down the side, days across: each cell one branch's sales that day
  if (name === 'heat' || name === 'heat2') {
    const Hm = spec[name], rows = Hm.rows, days = Hm.days, max = Math.max(1, ...rows.map((r) => Math.max(...r[1])));
    o += header(Hm.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 168 + slide, fitSize(Hm.t, 760, 24, 15), INK, cutTo(Hm.t, 760, 24), 800, 1, aS);
    heatLegend(900, 152 + slide);
    const nx = 76, nw = 210, tw = 96, gx = nx + nw, cw = (1204 - tw - gx) / days.length, rh = Math.min(64, 440 / rows.length), y0 = 236 + slide;
    days.forEach((d, j) => {
      const cx = gx + cw * (j + 0.5);
      o += T(X(cx), y0 - 22, 13, MUTED, d[0], 700, 1, 'middle');
      o += N(X(cx), y0 - 6, 13, INK, d[1], 800, 1, 'middle');
    });
    o += T(X(1204 - tw / 2), y0 - 6, 14, MUTED, L.total, 800, 1, 'middle');
    rows.forEach((r, i) => {
      const y = y0 + i * rh, pR = easeOut(span(lt, 0.4 + i * 0.18, 0.9 + i * 0.18));
      if (pR <= 0) return;
      if (textW(r[0], 17) * 1.15 <= nw - 12) o += T(X(nx), y + rh / 2 + 6, 17, INK, r[0], 700, pR, aS);
      else { const ls = wrap2(r[0], (nw - 12) / 1.15, 14); ls.forEach((ln, li) => { o += T(X(nx), y + rh / 2 + (ls.length > 1 ? (li ? 14 : -3) : 5), 14, INK, cutTo(ln, nw - 12, 14), 700, pR, aS); }); }
      r[1].forEach((v, j) => {
        const pc = easeOut(span(lt, 0.5 + i * 0.18 + j * 0.03, 0.9 + i * 0.18 + j * 0.03)), t = v / max;
        if (pc <= 0) return;
        const cx = gx + cw * j + 2, w = cw - 4, h = rh - 5;
        o += `<rect x="${RX(cx, w).toFixed(1)}" y="${(y + 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${heatFill(t)}"${op(pc)}/>`;
        if (cw > 40 && v > 0) o += N(X(cx + w / 2), y + rh / 2 + 5, 12, heatInk(t), short(v), 700, pc, 'middle');
      });
      o += N(X(1204 - tw / 2), y + rh / 2 + 6, 15, INK, short(r[2]), 900, pR, 'middle');
    });
    o += '</g>';
  }

  // the last 30 days laid out as a calendar: weeks down, weekdays across, the busiest days darkest
  if (name === 'cal') {
    const C = spec.cal, vals = C.items, max = Math.max(1, ...vals), d0 = new Date(C.d0 + 'T12:00:00Z'), off = d0.getUTCDay();
    const weeks = Math.ceil((off + vals.length) / 7);
    o += header(C.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 168 + slide, fitSize(C.t, 760, 24, 15), INK, cutTo(C.t, 760, 24), 800, 1, aS);
    heatLegend(900, 152 + slide);
    const gx = 96, gw = 860, cw = gw / 7, rh = Math.min(76, 380 / weeks), y0 = 232 + slide, sx = gx + gw + 30;
    C.wd.forEach((w, j) => o += T(X(gx + cw * (j + 0.5)), y0 - 8, 16, MUTED, w, 800, 1, 'middle'));
    o += T(X(sx + 100), y0 - 8, 16, MUTED, L.total, 800, 1, 'middle');
    const wsum = new Array(weeks).fill(0), dsum = new Array(7).fill(0), dcnt = new Array(7).fill(0);
    vals.forEach((v, i) => {
      const p = off + i, wk = Math.floor(p / 7), wd = p % 7, x = gx + cw * wd + 3, y = y0 + 8 + wk * rh, t = v / max;
      wsum[wk] += v; dsum[wd] += v; dcnt[wd]++;
      const pc = back(span(lt, 0.4 + i * 0.05, 0.9 + i * 0.05));
      if (pc <= 0) return;
      const dd = new Date(d0.getTime() + i * 864e5), w = cw - 6, h = rh - 6, cx = X(x + w / 2), cy = y + h / 2, sc = Math.min(1, pc);
      o += `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${sc.toFixed(3)}) translate(${(-cx).toFixed(1)} ${(-cy).toFixed(1)})">`;
      o += `<rect x="${RX(x, w).toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="10" fill="${heatFill(t)}"/>`;
      o += N(X(x + 10), y + 20, 13, heatInk(t), String(dd.getUTCDate()).padStart(2, '0'), 800, 0.85, aS);
      if (v > 0) o += N(X(x + w / 2), y + h / 2 + 12, fitSize(short(v), w - 10, 19, 11), heatInk(t), short(v), 900, 1, 'middle');
      o += '</g>';
    });
    const wmax = Math.max(1, ...wsum), pW = easeOut(span(lt, 2.2, 3.2));
    wsum.forEach((v, wk) => {
      const y = y0 + 8 + wk * rh, bw = 150 * v / wmax * pW;
      o += `<rect x="${RX(sx, Math.max(0, bw)).toFixed(1)}" y="${(y + rh / 2 - 9).toFixed(1)}" width="${Math.max(0, bw).toFixed(1)}" height="14" rx="7" fill="url(#hb)"/>`;
      o += N(X(sx + 160), y + rh / 2 + 3, 15, INK, short(v), 800, pW, aS);
    });
    // the strongest weekday on average
    const avg = dsum.map((v, j) => (dcnt[j] ? v / dcnt[j] : 0)), bj = avg.indexOf(Math.max(...avg)), pB = easeOut(span(lt, 3.0, 3.8));
    const line = (L.bestDay || '') + '  ' + C.wd[bj] + '  ·  ' + L.avg + ' ' + fmt(avg[bj], 0);
    o += `<rect x="${RX(70, 1140).toFixed(1)}" y="${626 + slide}" width="1140" height="48" rx="14" fill="#FFF4DC"${op(pB)}/>`;
    o += T(X(640), 657 + slide, fitSize(line, 1100, 20, 13), '#A35F00', line, 800, pB, 'middle');
    o += '</g>';
  }
  if (name === 'dowProd') pairScene(spec.dowProd, false);

  // the cash equation as a ledger: each line slides in, the running figure under it, the result highlighted
  if (name === 'eq') {
    const rows = spec.eq.rows;
    o += header(spec.eq.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 172 + slide, 24, INK, spec.eq.t, 800, 1, aS);
    const rh = Math.min(70, 470 / rows.length);
    rows.forEach((r, i) => {
      const y = 232 + slide + i * rh, pR = easeOut(span(lt, 0.5 + i * 0.5, 1.0 + i * 0.5)), res = r[0] === '=';
      if (pR <= 0) return;
      const dxs = (1 - pR) * 60;
      if (res) o += `<rect x="${RX(70, 1140).toFixed(1)}" y="${y - 34}" width="1140" height="${rh - 8}" rx="14" fill="${i === rows.length - 1 ? '#FFF4DC' : '#EEF8F3'}"${op(pR)}/>`;
      const sym = r[0] === '-' ? '−' : r[0] === '+' ? '+' : r[0] === '=' ? '=' : '';
      if (sym) { o += `<circle cx="${X(110)}" cy="${y - 8}" r="20" fill="${r[0] === '-' ? '#FBE3E1' : res ? '#2BB589' : '#E3EFEA'}"${op(pR)}/>`; o += N(X(110), y - 1, 22, r[0] === '-' ? RED : res ? '#FFFFFF' : INK, sym, 900, pR); }
      const lz = fitSize(r[1], 700, res ? 25 : 22, 14);
      o += T(X(150 + dxs), y, lz, INK, cutTo(r[1], 700, lz), res ? 900 : 700, pR, aS);
      const full = String(r[2]), vz = fitSize(full, 300, res ? 30 : 24, 14);
      o += N(X(1190), y, vz, r[0] === '-' ? RED : i === rows.length - 1 ? '#A35F00' : INK, counted(full, easeOut(span(lt, 0.6 + i * 0.5, 1.6 + i * 0.5))), res ? 900 : 800, pR, aE);
      if (i < rows.length - 1 && !res) o += `<line x1="${X(150)}" y1="${y + rh / 2 - 6}" x2="${X(1190)}" y2="${y + rh / 2 - 6}" stroke="${RULE}" stroke-dasharray="4 6"${op(pR)}/>`;
    });
    o += '</g>';
  }

  // last week, last month, last quarter: three cards, each against the period before it
  if (name === 'periods') {
    const P = spec.periods, items = P.items;
    o += header(P.t);
    const w = (1200 - (items.length - 1) * 24) / items.length;
    items.forEach((it, i) => {
      const x = 40 + i * (w + 24), y = 124 + slide, pI = span(lt, 0.4 + i * 0.4, 1.0 + i * 0.4), sc = pI > 0 ? back(pI) : 0;
      if (sc <= 0) return;
      const bx = RX(x, w), cx = bx + w / 2, cy = y + 280, c = it.c, up = c != null && c >= 0, col = c == null ? MUTED : up ? '#127A52' : '#B3261E';
      o += `<g opacity="${vis.toFixed(3)}" transform="translate(${cx.toFixed(1)} ${cy}) scale(${Math.min(1, sc).toFixed(3)}) translate(${(-cx).toFixed(1)} ${-cy})">`;
      o += `<rect x="${bx.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="560" rx="24" fill="url(#tile)"/>`;
      o += `<rect x="${bx.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="8" rx="4" fill="${col}"/>`;
      o += T(X(x + 28), y + 52, 24, INK, cutTo(it.l, w - 60, 24), 900, 1, aS);
      o += T(X(x + 28), y + 82, 16, MUTED, cutTo(it.d, w - 60, 16), 600, 1, aS);
      const vt = fmt(Number(it.v || 0) * easeOut(span(lt, 0.7 + i * 0.4, 2.2 + i * 0.4)), 0), vz = fitSize(fmt(it.v, 0), w - 60, 46, 20);
      o += N(X(x + 28), y + 150, vz, INK, vt, 900, 1, aS);
      o += T(X(x + 28), y + 184, 15, MUTED, cutTo(P.n ? '' : '', w, 15), 600, 1, aS);
      // now against before as two bars
      const mx = Math.max(Number(it.v || 0), Number(it.pv || 0), 1), pB = easeOut(span(lt, 1.2 + i * 0.4, 2.4 + i * 0.4)), bw = w - 56;
      o += `<rect x="${RX(x + 28, bw * it.v / mx * pB).toFixed(1)}" y="${y + 200}" width="${Math.max(0, bw * it.v / mx * pB).toFixed(1)}" height="14" rx="7" fill="url(#hb)"/>`;
      o += `<rect x="${RX(x + 28, bw * it.pv / mx * pB).toFixed(1)}" y="${y + 220}" width="${Math.max(0, bw * it.pv / mx * pB).toFixed(1)}" height="10" rx="5" fill="#C9D5D1"/>`;
      o += N(X(x + 28), y + 254, 15, MUTED, fmt(it.pv, 0), 700, pB, aS);
      const cTxt = c == null ? '—' : (up ? '▲ ' : '▼ ') + Math.abs(c).toFixed(1) + '%', cw = textW(cTxt, 22) + 30;
      o += `<rect x="${RX(x + w - 28 - cw, cw).toFixed(1)}" y="${y + 236}" width="${cw.toFixed(1)}" height="36" rx="18" fill="${col}" fill-opacity="0.12"${op(pB)}/>`;
      o += N(X(x + w - 28 - cw / 2), y + 261, 22, col, cTxt, 900, pB, 'middle');
      (it.rows || []).slice(0, 4).forEach((r, j) => {
        const ry = y + 320 + j * 56, pr = easeOut(span(lt, 2.0 + i * 0.3 + j * 0.2, 2.5 + i * 0.3 + j * 0.2));
        o += `<line x1="${X(x + 28)}" y1="${ry - 30}" x2="${X(x + w - 28)}" y2="${ry - 30}" stroke="${RULE}"${op(pr)}/>`;
        o += T(X(x + 28), ry, 17, MUTED, cutTo(r[0], w * 0.45, 17), 600, pr, aS);
        o += T(X(x + w - 28), ry, fitSize(String(r[1]), w * 0.45, 19, 12), INK, cutTo(r[1], w * 0.5, 19), 800, pr, aE);
      });
      o += '</g>';
    });
  }

  // this week against last week, by day name: two bars per day, the change above, the week so far underneath
  if (name === 'week' || name === 'mweek') {
    const Wk = name === 'week' ? spec.week : spec.mweek, items = Wk.items, vals = items.map((x) => Math.max(Number(x[1] || 0), Number(x[2] || 0))), max = Math.max(...vals, 1);
    o += header(Wk.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 170 + slide, 24, INK, Wk.t, 800, 1, aS);
    const kx = 1204;
    o += `<rect x="${RX(kx - 16, 16).toFixed(1)}" y="${156 + slide}" width="16" height="16" rx="4" fill="#C9D5D1"/>` + T(X(kx - 24), 170 + slide, 17, MUTED, Wk.before, 700, 1, aE);
    const kx2 = kx - 50 - textW(Wk.before, 17);
    o += `<rect x="${RX(kx2 - 16, 16).toFixed(1)}" y="${156 + slide}" width="16" height="16" rx="4" fill="#2BB589"/>` + T(X(kx2 - 24), 170 + slide, 17, MUTED, Wk.now, 700, 1, aE);
    const x0 = 90, x1 = 1190, base = 560 + slide, top = 300 + slide, step = (x1 - x0) / items.length, bw = Math.min(54, step * 0.3);
    o += `<line x1="${X(x0)}" y1="${base}" x2="${X(x1)}" y2="${base}" stroke="#C9DDD5" stroke-width="2"/>`;
    items.forEach((it, i) => {
      const cx = x0 + step * (i + 0.5), st = 0.5 + i * 0.35, pB = back(span(lt, st, st + 0.8)), a = it[1], b = Number(it[2] || 0);
      const hb = (base - top) * b / max * Math.min(pB, 1.04), ha = a == null ? 0 : (base - top) * a / max * Math.min(pB, 1.04);
      o += `<rect x="${(X(cx + (rtl ? -1 : 1) * (bw / 2 + 3)) - bw / 2).toFixed(1)}" y="${(base - hb).toFixed(1)}" width="${bw}" height="${Math.max(0, hb).toFixed(1)}" rx="7" fill="#C9D5D1"/>`;
      if (a != null) o += `<rect x="${(X(cx - (rtl ? -1 : 1) * (bw / 2 + 3)) - bw / 2).toFixed(1)}" y="${(base - ha).toFixed(1)}" width="${bw}" height="${Math.max(0, ha).toFixed(1)}" rx="7" fill="url(#bar)"/>`;
      o += T(X(cx), base + 30, fitSize(it[0], step - 6, 18, 11), a == null ? '#9AB0A8' : INK, it[0], 800, easeOut(span(lt, st, st + 0.5)), 'middle');
      if (a != null && pB > 0.95) {
        const c = b > 0.5 ? (a - b) / b * 100 : null, up = c == null || c >= 0, col = c == null ? MUTED : up ? '#127A52' : '#B3261E';
        const ct = c == null ? '—' : (up ? '▲' : '▼') + Math.abs(c).toFixed(0) + '%', yy = base - Math.max(ha, hb) - 40;
        const cw = textW(ct, 16) + 18;
        o += `<rect x="${(X(cx) - cw / 2).toFixed(1)}" y="${(yy - 18).toFixed(1)}" width="${cw.toFixed(1)}" height="26" rx="13" fill="${col}" fill-opacity="0.12"${op(span(lt, st + 0.7, st + 1.1))}/>`;
        o += N(X(cx), yy, 16, col, ct, 800, span(lt, st + 0.7, st + 1.1), 'middle');
        o += N(X(cx), yy - 30, 14, INK, short(a), 800, span(lt, st + 0.7, st + 1.1), 'middle');
      }
    });
    // the week so far against the same days last week
    const pT = easeOut(span(lt, 3.6, 4.4)), c = Wk.sumBefore > 0.5 ? (Wk.sumNow - Wk.sumBefore) / Wk.sumBefore * 100 : null, col = c == null ? MUTED : c >= 0 ? '#127A52' : '#B3261E';
    // three pieces, never one mixed string: Arabic words beside numbers and % come out in the wrong order
    o += `<rect x="${RX(70, 1140).toFixed(1)}" y="${612 + slide}" width="1140" height="64" rx="14" fill="#F2F8F5"${op(pT)}/>`;
    const piece = (x, lab, sub, val, colr) => {
      o += T(X(x), 636 + slide, 15, MUTED, cutTo(lab, 330, 15), 700, pT, 'middle');
      o += N(X(x), 664 + slide, 21, colr, val, 900, pT, 'middle');
      if (sub) o += N(X(x + (rtl ? -1 : 1) * (textW(val, 21) * 0.58 + 34)), 664 + slide, 14, MUTED, sub, 700, pT, 'middle');
    };
    piece(250, Wk.now, Wk.range || '', fmt(Wk.sumNow, 0), INK);
    piece(640, Wk.before, Wk.range || '', fmt(Wk.sumBefore, 0), MUTED);
    if (c != null) {
      const ct = (c >= 0 ? '▲ ' : '▼ ') + Math.abs(c).toFixed(1) + '%', cw = textW(ct, 22) + 34;
      o += `<rect x="${(X(1030) - cw / 2).toFixed(1)}" y="${626 + slide}" width="${cw.toFixed(1)}" height="38" rx="19" fill="${col}" fill-opacity="0.14"${op(pT)}/>`;
      o += N(X(1030), 652 + slide, 22, col, ct, 900, pT, 'middle');
    }
    o += '</g>';
  }
  if (name === 'pprod') pairScene(spec.pprod, false);
  if (name === 'pcity') pairScene(spec.pcity, true);

  // the branches that rose or fell most: now, before, the difference
  const moveScene = (list, title, rise) => {
    const items = list.slice(0, 5), max = Math.max(...items.map((x) => Math.abs(Number(x[1] || 0) - Number(x[2] || 0))), 1);
    o += header(title);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    o += T(X(76), 170 + slide, 24, rise ? '#127A52' : RED, title, 800, 1, aS);
    items.forEach((it, i) => {
      const y = 236 + slide + i * 92, st = 0.5 + i * 0.4, pR = easeOut(span(lt, st, st + 0.5)), pB = easeOut(span(lt, st + 0.2, st + 1.2));
      if (pR <= 0) return;
      const a = Number(it[1] || 0), b = Number(it[2] || 0), d = a - b, col = rise ? '#127A52' : '#B3261E';
      o += `<g opacity="${pR.toFixed(3)}">`;
      o += `<circle cx="${X(96)}" cy="${y + 2}" r="20" fill="${col}"/>` + N(X(96), y + 10, 20, '#FFFFFF', rise ? '▲' : '▼', 800);
      const nz = fitSize(it[0], 380 / 1.15, 23, 14), nt = cutTo(it[0], 380 / 1.15, nz);
      o += T(X(130), y + 4, nz, INK, nt, 800, 1, aS);
      if (it[3]) o += T(X(130), y + 32, 15, '#7C958D', cutTo(it[3], 300, 15), 600, 1, aS);
      o += N(X(620), y + 4, 18, INK, fmt(a, 0), 800, 1, aE);
      o += N(X(620), y + 30, 15, MUTED, fmt(b, 0), 600, 1, aE);
      const bw = 360 * Math.abs(d) / max * pB;
      o += `<rect x="${RX(660, 360).toFixed(1)}" y="${y - 6}" width="360" height="16" rx="8" fill="#EDF4F1"/>`;
      o += `<rect x="${RX(660, bw).toFixed(1)}" y="${y - 6}" width="${Math.max(0, bw).toFixed(1)}" height="16" rx="8" fill="url(#${rise ? 'hb' : 'hbRed'})"/>`;
      o += N(X(1204), y + 8, 20, col, (d >= 0 ? '+' : '−') + fmt(Math.abs(d) * pB, 0), 900, 1, aE);
      o += '</g>';
    });
    o += '</g>';
  };
  if (name === 'up') moveScene(spec.up, spec.upT || 'Up', true);
  if (name === 'down') moveScene(spec.down, spec.downT || 'Down', false);

  // a ranking from the page (by collector, by branch, by age, by type)
  if (/^rank\d$/.test(name)) {
    const rk = spec.ranks[Number(name.slice(4))], items = rk.items.slice(0, 10), vals = items.map((x) => Number(x[1] || 0)), max = Math.max(...vals, 1), sum = vals.reduce((a, b) => a + b, 0);
    o += header(rk.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    const tz = fitSize(rk.t, 700, 24, 16);
    o += T(X(76), 170 + slide, tz, INK, cutTo(rk.t, 700, tz), 800, 1, aS);
    if (rk.n) o += T(X(1204), 170 + slide, fitSize(rk.n, 440, 17, 12), MUTED, rk.n, 700, 1, aE);
    const two = items.length > 5, colW = two ? 552 : 1128, rh = two ? 92 : Math.min(84, 470 / items.length);
    items.forEach((it, i) => {
      const c = two ? Math.floor(i / 5) : 0, r = two ? i % 5 : i, x = 76 + c * (colW + 24), y = 232 + slide + r * rh;
      o += rankRow(x, y, colW, i + 1, it[0], '', vals[i], max, sum, i === 0 ? 'hbGold' : 'hb', medal(i), 0.5 + i * 0.28);
    });
    o += '</g>';
  }

  if (name === 'bars') {
    const items = spec.bars.items.slice(0, 6), max = Math.max(...items.map((x) => Number(x[1] || 0)), 1), sum = items.reduce((a, x) => a + Number(x[1] || 0), 0);
    o += header(spec.bars.t);
    o += `<g opacity="${vis.toFixed(3)}">` + card(40, 120 + slide, 1200, 570);
    const tz = fitSize(spec.bars.t, 700, 24, 16);
    o += T(X(76), 170 + slide, tz, INK, cutTo(spec.bars.t, 700, tz), 800, 1, aS);
    const rh = Math.min(76, 470 / items.length);
    items.forEach((it, i) => { o += rankRow(76, 230 + slide + i * rh, 1128, i + 1, it[0], '', Number(it[1] || 0), max, sum, i === 0 ? 'hbGold' : 'hb', medal(i), 0.5 + i * 0.35); });
    o += '</g>';
  }

  if (name === 'outro') {
    const sL = back(span(lt, 0, 0.8));
    if (sL > 0.01) o += `<g transform="translate(${W / 2} 300) scale(${sL.toFixed(3)}) translate(${-W / 2} -300)">${logoAt(W / 2, 300, 100, easeOut(span(lt, 0.1, 1.2)), 'o')}</g>`;
    for (let k = 0; k < 4; k++) { const ph = ((lt + k * 0.5) % 2) / 2; o += `<circle cx="${W / 2}" cy="300" r="${(115 + ph * 220).toFixed(1)}" fill="none" stroke="${k % 2 ? '#2BB589' : GOLD}" stroke-width="2" opacity="${((1 - ph) * 0.5 * span(lt, 0.4, 0.9)).toFixed(3)}"/>`; }
    const pF = easeOut(span(lt, 0.6, 1.4));
    o += T(W / 2, 470, 44, '#FFFFFF', 'Best Gas', 900, pF);
    const shx = W / 2 - 200 + 400 * span(lt, 1.4, 2.4);
    if (lt > 1.4 && lt < 2.4) o += `<g transform="translate(${shx.toFixed(1)} 428) skewX(-20)"><rect x="-40" y="0" width="80" height="56" fill="url(#shine)" opacity="0.8"/></g>`;
    o += T(W / 2, 516, 24, SOFT, L.foot + ' · ' + L.thanks, 600, pF);
  }

  if (name !== 'intro' && name !== 'outro' && name !== 'tiles' && lt > 1.0 && lt < 2.3) {
    const p = (lt - 1.0) / 1.3, bx = rtl ? W + 200 - p * (W + 400) : -200 + p * (W + 400);
    o += `<clipPath id="cardClip"><rect x="40" y="${(120 + slide).toFixed(1)}" width="1200" height="570" rx="22"/></clipPath>`;
    o += `<g clip-path="url(#cardClip)"><g transform="translate(${bx.toFixed(1)} 100) skewX(-18)"><rect x="-90" y="0" width="180" height="620" fill="url(#shine)" opacity="0.4"/></g></g>`;
  }
  if (name !== 'intro' && lt < 0.75) {
    const p = easeIO(lt / 0.75), wB = 520, pos = -wB + p * (W + wB * 2);
    o += `<rect x="${(rtl ? W - pos : pos - wB).toFixed(1)}" y="-40" width="${wB}" height="${H + 80}" fill="url(#sweep)" transform="skewX(-14)" opacity="${(Math.sin(p * Math.PI) * 0.75).toFixed(3)}"/>`;
  }
  if (name !== 'intro' && name !== 'outro') {
    const k = easeOut(span(lt, 0.2, 0.9)) * vis, a = 34 * k, m = 16;
    const br = (x, y, sx, sy) => `<path d="M${x} ${y + sy * a} V${y} H${x + sx * a}" fill="none" stroke="${GOLD}" stroke-width="3" stroke-linecap="round" opacity="${(0.8 * k).toFixed(3)}"/>`;
    o += br(m, m + 4, 1, 1) + br(W - m, m + 4, -1, 1) + br(m, H - m - 10, 1, -1) + br(W - m, H - m - 10, -1, -1);
  }
  // progress along the bottom edge: one segment a scene, the running one lit, a glowing head
  const pr = clamp(t / total);
  o += `<rect x="0" y="${H - 6}" width="${W}" height="6" fill="#FFFFFF" fill-opacity="0.08"/>`;
  o += `<rect x="${RX(0, W * pr).toFixed(1)}" y="${H - 6}" width="${(W * pr).toFixed(1)}" height="6" fill="${GOLD}"/>`;
  scenes.slice(1).forEach(([, ss]) => { o += `<rect x="${(X(W * ss / total) - 1).toFixed(1)}" y="${H - 6}" width="2" height="6" fill="#03231C" opacity="0.7"/>`; });
  const hx = X(W * pr);
  o += `<circle cx="${hx.toFixed(1)}" cy="${H - 3}" r="14" fill="url(#ember)" opacity="${(0.6 + 0.4 * Math.sin(t * 5)).toFixed(3)}"/><circle cx="${hx.toFixed(1)}" cy="${H - 3}" r="4" fill="#FFF4DC"/>`;
  return o + '</svg>';
}

// only the fonts a frame uses: scanning every system font for each frame took most of a minute
let FONT_OPTS = null;
function fontOpts() {
  if (FONT_OPTS) return FONT_OPTS;
  const want = [
    '/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf', '/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    'C:/Windows/Fonts/tahoma.ttf', 'C:/Windows/Fonts/tahomabd.ttf', 'C:/Windows/Fonts/segoeui.ttf', 'C:/Windows/Fonts/segoeuib.ttf', 'C:/Windows/Fonts/seguisym.ttf'
  ].filter((f) => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } });
  FONT_OPTS = want.length ? { loadSystemFonts: false, fontFiles: want, defaultFontFamily: want[0].indexOf('Noto') >= 0 ? 'Noto Sans Arabic' : 'Tahoma' }
    : { loadSystemFonts: true, fontDirs: FONT_DIRS, defaultFontFamily: 'Noto Sans Arabic' };
  return FONT_OPTS;
}
export function videoFontOpts() { return fontOpts(); }
export function videoFrameSvg(spec, t) { return frameSvg(spec, t); }

// the MP4 as a Buffer; null when ffmpeg is missing or fails
export async function videoMp4(spec) {
  const out = path.join(os.tmpdir(), 'wa-vid-' + randomBytes(8).toString('hex') + '.mp4');
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-movflags', '+faststart', '-an', out],
  { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', (d) => { err += d; });
  const done = new Promise((res) => { ff.on('close', (code) => res(code)); ff.on('error', () => res(-1)); });
  const opts = { fitTo: { mode: 'original' }, font: fontOpts() };
  const n = Math.round(FPS * videoLength(spec));
  try {
    for (let i = 0; i < n; i++) {
      const png = new Resvg(frameSvg(spec, i / FPS), opts).render().asPng();
      if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
      if (i % 5 === 4) await new Promise((r) => setImmediate(r));
    }
    ff.stdin.end();
  } catch (e) { try { ff.stdin.destroy(); } catch (e2) {} }
  const code = await done;
  try {
    if (code !== 0) { console.error(new Date().toISOString(), 'wa-video ffmpeg', code, err.slice(0, 300)); return null; }
    return fs.readFileSync(out);
  } finally { fs.rm(out, () => {}); }
}
