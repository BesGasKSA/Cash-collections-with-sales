// The animated report (the owner, 2026-12-15: "motion graphics"; then "labels are missing and don't fit, slower,
// more detail, at least 15 seconds"). WhatsApp plays no animation inside a picture, so a short video follows the
// report: four scenes, each with room to read it, about fifteen seconds in all.
//   1. the headline: the logo draws in, the main figure counts up, the change pops
//   2. key figures: up to four cards, each label in full (two lines at most), figures counting up
//   3. the chart over time: every bar grows, its day under it, the peak and the last bar labelled, the average
//   4. the ranking: up to five rows, full names, amount and share, then the sign-off
// A scene with no data is left out and the others keep their pace. 720x1280, 20 frames a second, H.264, no sound
// (what the Cloud API takes). Frames are SVG drawn here, PNGs by resvg, joined by ffmpeg, after the reply has gone
// (server.mjs waVideoQueue), so nobody waits for it.
//
// Input (WhatsApp.gs waVideoSpec_): { lang, title, sub, hero:{label,value,unit,note,dir}, tiles:[[label,value,note,tone]],
//   cols:{t, items:[[label,value]]}, bars:{t, items:[[label,value]]} }
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const W = 720, H = 1280, FPS = 20;
const FONT_DIRS = ['/usr/share/fonts', '/usr/local/share/fonts'].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });
const ACCENT = '#F4A11B', SOFT = '#9FE1CB', CREAM = '#F3EFE4', INK = '#0B3B30', MUTED = '#4A6B62', RULE = '#E3EFEA';
const TONE = { up: '#127A52', ok: '#127A52', down: '#B3261E', warn: '#A35F00' };
const WORDS = {
  ar: { key: 'أرقام رئيسية', avg: 'المتوسط', total: 'الإجمالي', foot: 'تحصيل النقدية' },
  en: { key: 'Key figures', avg: 'Average', total: 'Total', foot: 'Cash Collection' },
  ur: { key: 'اہم اعداد', avg: 'اوسط', total: 'کل', foot: 'کیش کلیکشن' }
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
// a label in at most two lines of maxW, then cut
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
// "12,345.67" or "1.2M": the number to count up to, its decimals, and what is around it
function parseVal(v) {
  const s = String(v == null ? '' : v), m = /-?[\d,]*\.?\d+/.exec(s);
  if (!m) return null;
  const raw = m[0].replace(/,/g, ''), dec = raw.indexOf('.') >= 0 ? raw.split('.')[1].length : 0;
  return { n: Number(raw), dec, pre: s.slice(0, m.index), post: s.slice(m.index + m[0].length), comma: m[0].indexOf(',') >= 0 || Math.abs(Number(raw)) >= 1000 };
}
const counted = (v, p) => { const pv = parseVal(v); if (!pv) return String(v == null ? '' : v); const x = pv.n * p; return pv.pre + (pv.comma ? fmt(x, pv.dec) : x.toFixed(pv.dec)) + pv.post; };

// the scenes this spec has, each [name, start, length]
export function videoScenes(spec) {
  const list = [['intro', 4.6]];
  if (Array.isArray(spec.tiles) && spec.tiles.length) list.push(['tiles', 4.4]);
  if (spec.cols && spec.cols.items && spec.cols.items.length > 1) list.push(['cols', 4.8]);
  if (spec.bars && spec.bars.items && spec.bars.items.length) list.push(['bars', 4.6]);
  list[list.length - 1][1] += 1.2;          // the last scene holds a little longer for the sign-off
  let t = 0;
  return list.map(([n, d]) => { const s = [n, t, d]; t += d; return s; });
}
export function videoLength(spec) { const sc = videoScenes(spec), l = sc[sc.length - 1]; return l[1] + l[2]; }

function frameSvg(spec, t) {
  const rtl = spec.lang === 'ar' || spec.lang === 'ur', dir = rtl ? 'rtl' : 'ltr', L = WORDS[spec.lang] || WORDS.en;
  const T = (x, y, size, fill, body, weight, op, anchor) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor || 'middle'}" direction="${dir}"${weight ? ` font-weight="${weight}"` : ''}${op != null && op < 1 ? ` opacity="${Math.max(0, op).toFixed(3)}"` : ''}>${esc(body)}</text>`;
  const N = (x, y, size, fill, body, weight, op, anchor) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor || 'middle'}" direction="ltr" font-weight="${weight || 800}"${op != null && op < 1 ? ` opacity="${Math.max(0, op).toFixed(3)}"` : ''}>${esc(body)}</text>`;
  // the reading start and end (resvg: start = left edge, end = right edge, whatever the direction)
  const aS = rtl ? 'end' : 'start', aE = rtl ? 'start' : 'end';
  let o = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
  o += '<defs>' +
    '<linearGradient id="bg" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#0B5D4B"/><stop offset="0.55" stop-color="#063D31"/><stop offset="1" stop-color="#03231C"/></linearGradient>' +
    '<radialGradient id="glow"><stop offset="0" stop-color="#F4A11B" stop-opacity="0.55"/><stop offset="1" stop-color="#F4A11B" stop-opacity="0"/></radialGradient>' +
    '<radialGradient id="mint"><stop offset="0" stop-color="#2BB589" stop-opacity="0.35"/><stop offset="1" stop-color="#2BB589" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3DDC97"/><stop offset="1" stop-color="#178A66"/></linearGradient>' +
    '<linearGradient id="barHi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFC857"/><stop offset="1" stop-color="#E0A526"/></linearGradient>' +
    '<linearGradient id="hbar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#178A66"/><stop offset="1" stop-color="#3DDC97"/></linearGradient>' +
    '<linearGradient id="hbarR" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#178A66"/><stop offset="1" stop-color="#3DDC97"/></linearGradient>' +
    '<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0.4" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EEF8F3"/></linearGradient>' +
    '</defs>';
  o += `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
  const dx = Math.sin(t * 0.5) * 50, dy = Math.cos(t * 0.4) * 40;
  o += `<circle cx="${(rtl ? 140 : 580) + dx}" cy="${230 + dy}" r="380" fill="url(#mint)"/>`;
  o += `<circle cx="${(rtl ? 600 : 120) - dx}" cy="${1080 - dy}" r="340" fill="url(#glow)" opacity="0.35"/>`;
  o += `<g transform="rotate(${(t * 9).toFixed(2)} 360 300)" opacity="0.10"><circle cx="360" cy="300" r="250" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-dasharray="6 14"/><circle cx="360" cy="300" r="300" fill="none" stroke="#FFFFFF" stroke-width="1"/></g>`;
  o += T(360, 1268, 104, '#FFFFFF', 'BEST GAS', 900, 0.05);

  const scenes = videoScenes(spec), total = videoLength(spec);
  const cur = scenes.find(([, s, d]) => t >= s && t < s + d) || scenes[scenes.length - 1];
  const [name, s0, dur] = cur, lt = t - s0, last = cur === scenes[scenes.length - 1];
  // every scene fades in over half a second and, unless it is the last, out over its last half second
  const vis = Math.min(easeOut(span(lt, 0, 0.5)), last ? 1 : 1 - easeIO(span(lt, dur - 0.5, dur)));
  const slide = (1 - easeOut(span(lt, 0, 0.6))) * 40;

  // the logo: big in the headline, small at the top of the other scenes
  const L64 = logo();
  const logoAt = (cx, cy, R, draw) => {
    if (!L64) return '';
    const circ = 2 * Math.PI * (R + 10);
    return `<clipPath id="lc${R}"><circle cx="${cx}" cy="${cy}" r="${(R * 0.86).toFixed(1)}"/></clipPath>` +
      `<circle cx="${cx}" cy="${cy}" r="${R + 10}" fill="none" stroke="${ACCENT}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * (1 - draw)).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>` +
      `<image x="${cx - R}" y="${cy - R}" width="${2 * R}" height="${2 * R}" clip-path="url(#lc${R})" xlink:href="data:image/png;base64,${L64}"/>`;
  };

  if (name === 'intro') {
    const sL = back(span(lt, 0, 0.8));
    if (sL > 0.01) o += `<g opacity="${vis.toFixed(3)}" transform="translate(360 190) scale(${sL.toFixed(3)}) translate(-360 -190)">${logoAt(360, 190, 78, easeOut(span(lt, 0.1, 1.1)))}</g>`;
    const pT = easeOut(span(lt, 0.5, 1.3));
    const tz = fitSize(spec.title, 640, 44, 26);
    o += T(360, 352 + (1 - pT) * 30, tz, '#FFFFFF', cutTo(spec.title, 640, tz), 800, pT * vis);
    if (spec.sub) { const sz = fitSize(spec.sub, 640, 24, 16); o += T(360, 398 + (1 - pT) * 30, sz, SOFT, cutTo(spec.sub, 640, sz), 500, pT * vis); }
    const h = spec.hero || {};
    if (h.label) { const lz = fitSize(h.label, 620, 28, 18); o += T(360, 510, lz, SOFT, cutTo(h.label, 620, lz), 600, easeOut(span(lt, 1.1, 1.5)) * vis); }
    if (h.value != null && h.value !== '') {
      const p = easeOut(span(lt, 1.2, 3.2)), full = counted(h.value, 1), vz = fitSize(full, 640, 108, 48);
      o += N(360, 540 + vz, vz, '#FFFFFF', counted(h.value, p), 900, easeOut(span(lt, 1.15, 1.4)) * vis);
      if (h.unit) o += T(360, 540 + vz + 44, 26, SOFT, h.unit, 600, p * vis);
    }
    if (h.note) {
      const pP = span(lt, 3.1, 3.6), sc = pP > 0 ? back(pP) : 0, up = h.dir === 'up', col = up ? '#3DDC97' : h.dir === 'down' ? '#FF8A80' : SOFT;
      const txt = (h.dir ? (up ? '▲ ' : '▼ ') : '') + h.note, nz = fitSize(txt, 580, 26, 16), pw = Math.min(660, textW(txt, nz) + 56);
      if (sc > 0) o += `<g opacity="${vis.toFixed(3)}" transform="translate(360 800) scale(${sc.toFixed(3)})"><rect x="${(-pw / 2).toFixed(1)}" y="-30" width="${pw.toFixed(1)}" height="60" rx="30" fill="${col}" fill-opacity="0.18" stroke="${col}" stroke-opacity="0.55"/>${T(0, 10, nz, col, cutTo(txt, 600, nz), 800)}</g>`;
    }
  } else {
    // the small header the other scenes share
    o += `<g opacity="${vis.toFixed(3)}">${logoAt(360, 96, 40, 1)}`;
    const tz = fitSize(spec.title, 640, 32, 20);
    o += T(360, 186, tz, '#FFFFFF', cutTo(spec.title, 640, tz), 800);
    if (spec.sub) { const sz = fitSize(spec.sub, 640, 20, 14); o += T(360, 220, sz, SOFT, cutTo(spec.sub, 640, sz), 500); }
    o += '</g>';
  }

  if (name === 'tiles') {
    const items = spec.tiles.slice(0, 4), n = items.length, cols = n === 1 ? 1 : 2, rows = Math.ceil(n / cols);
    const gx = 22, tw = cols === 1 ? 600 : 300, th = 250, x0 = (W - (cols * tw + (cols - 1) * gx)) / 2, y0 = 330 + (2 - rows) * 130;
    o += T(360, 290 - slide * 0.3, 30, CREAM, L.key, 800, vis);
    items.forEach((it, i) => {
      const c = i % cols, r = Math.floor(i / cols), k = rtl ? cols - 1 - c : c;
      const x = x0 + k * (tw + gx), y = y0 + r * (th + gx) + slide;
      const pI = span(lt, 0.4 + i * 0.35, 1.0 + i * 0.35), sc = pI > 0 ? back(pI) : 0;
      if (sc <= 0) return;
      const cx = x + tw / 2, cy = y + th / 2, ins = rtl ? x + tw - 26 : x + 26;
      o += `<g opacity="${vis.toFixed(3)}" transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${Math.min(1, sc).toFixed(3)}) translate(${(-cx).toFixed(1)} ${(-cy).toFixed(1)})">`;
      o += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${tw}" height="${th}" rx="26" fill="url(#tile)"/>`;
      o += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${tw}" height="8" rx="4" fill="${it[3] === 'down' ? '#B3261E' : it[3] === 'warn' ? '#E0A526' : '#2BB589'}"/>`;
      const lz = 22, lines = wrap2(it[0], tw - 52, lz);
      lines.forEach((ln, j) => { o += T(ins, y + 52 + j * 28, lz, MUTED, ln, 700, 1, aS); });
      const full = counted(it[1], 1), vz = fitSize(full, tw - 52, 46, 22);
      // a figure with words in it ("18 of 21", "18 من 21") is set in the reading direction, a plain figure left to right
      const vy = y + 52 + lines.length * 28 + 18 + vz * 0.8, vtxt = counted(it[1], easeOut(span(lt, 0.6 + i * 0.35, 2.0 + i * 0.35)));
      // the renderer mis-orders numbers around an Arabic word, so "18 من 21" is drawn as "18 / 21"
      o += N(ins, vy, vz, TONE[it[3]] || INK, (/[\u0600-\u06FF]/.test(full) ? '\u202D' + vtxt.replace(/\s*[\u0600-\u06FF]+\s*/g, ' / ') + '\u202C' : vtxt), 900, 1, aS);
      if (it[2]) { const nz = fitSize(it[2], tw - 52, 18, 13); o += T(ins, y + th - 26, nz, MUTED, cutTo(it[2], tw - 52, nz), 500, easeOut(span(lt, 1.6 + i * 0.35, 2.2 + i * 0.35)), aS); }
      o += '</g>';
    });
  }

  if (name === 'cols') {
    const items = spec.cols.items.slice(-14), n = items.length;
    const vals = items.map((c) => Math.max(0, Number(c[1] || 0))), max = Math.max(...vals, 1), sum = vals.reduce((a, b) => a + b, 0), avg = sum / n, peak = vals.indexOf(max);
    const cy0 = 290 + slide, ch = 860;
    o += `<g opacity="${vis.toFixed(3)}"><rect x="30" y="${cy0.toFixed(1)}" width="660" height="${ch}" rx="30" fill="#FFFFFF"/>`;
    const tz = fitSize(spec.cols.t, 600, 30, 18);
    o += T(rtl ? 660 : 60, cy0 + 60, tz, INK, cutTo(spec.cols.t, 600, tz), 800, 1, aS);
    o += T(rtl ? 660 : 60, cy0 + 100, 22, MUTED, L.total + '  ' + short(sum) + '   ·   ' + L.avg + '  ' + short(avg), 600, easeOut(span(lt, 0.6, 1.2)), aS);
    const x0 = 66, x1 = 654, base = cy0 + ch - 120, top = cy0 + 190, stepX = (x1 - x0) / n, bw = Math.min(40, stepX * 0.64);
    for (let g = 1; g <= 4; g++) { const gy = base - (base - top) * g / 4; o += `<line x1="${x0}" y1="${gy.toFixed(1)}" x2="${x1}" y2="${gy.toFixed(1)}" stroke="${RULE}" stroke-width="1.5"/>`; }
    o += `<line x1="${x0}" y1="${base}" x2="${x1}" y2="${base}" stroke="#C9DDD5" stroke-width="2"/>`;
    const every = n > 10 ? 2 : 1;
    vals.forEach((v, i) => {
      const k = rtl ? n - 1 - i : i, cx = x0 + stepX * (k + 0.5);
      const st = 0.6 + i * (1.8 / n), pB = back(span(lt, st, st + 0.7)), hh = Math.max(0, (base - top) * v / max * Math.min(pB, 1.05));
      const lastB = i === n - 1;
      o += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${(base - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${Math.min(8, bw / 2).toFixed(1)}" fill="url(#${lastB ? 'barHi' : 'bar'})"/>`;
      // the day or month under every bar (every second one when there are many), fitted to its room
      if ((n - 1 - i) % every === 0) {
        const lab = String(items[i][0] == null ? '' : items[i][0]), room = stepX * every - 4, lz = fitSize(lab, room, 17, 11);
        o += T(cx, base + 30, lz, MUTED, cutTo(lab, room, lz), 600, easeOut(span(lt, st, st + 0.5)), 'middle');
      }
      if ((lastB || i === peak) && pB > 0.95) {
        const vt = short(v), vz = fitSize(vt, Math.max(stepX * 2, 60), 20, 13), lx = Math.min(x1 - 24, Math.max(x0 + 24, cx));
        o += N(lx, base - hh - 14, vz, lastB ? '#A35F00' : INK, vt, 800, span(lt, st + 0.6, st + 1.0), 'middle');
      }
    });
    const pA = easeOut(span(lt, 2.8, 3.6)), ay = base - (base - top) * avg / max, ax1 = rtl ? x1 - (x1 - x0) * pA : x0 + (x1 - x0) * pA;
    if (pA > 0) {
      o += `<line x1="${rtl ? x1 : x0}" y1="${ay.toFixed(1)}" x2="${ax1.toFixed(1)}" y2="${ay.toFixed(1)}" stroke="${ACCENT}" stroke-width="3" stroke-dasharray="10 8"/>`;
      // the average's label sits at the reading start, away from the last bar's own value
      const at = L.avg + ' ' + short(avg), aw = textW(at, 19) + 20, ax = rtl ? x1 - 4 - aw : x0 + 4;
      o += `<rect x="${ax.toFixed(1)}" y="${(ay - 40).toFixed(1)}" width="${aw.toFixed(1)}" height="30" rx="15" fill="#FFF4DC" opacity="${span(lt, 3.4, 3.8).toFixed(3)}"/>`;
      o += T(ax + aw / 2, ay - 19, 19, '#A35F00', at, 800, span(lt, 3.4, 3.8), 'middle');
    }
    o += '</g>';
  }

  if (name === 'bars') {
    const items = spec.bars.items.slice(0, 5), n = items.length, vals = items.map((x) => Math.max(0, Number(x[1] || 0)));
    const max = Math.max(...vals, 1), sum = vals.reduce((a, b) => a + b, 0) || 1;
    const cy0 = 290 + slide, rh = 140, ch = 150 + n * rh;
    o += `<g opacity="${vis.toFixed(3)}"><rect x="30" y="${cy0.toFixed(1)}" width="660" height="${ch}" rx="30" fill="#FFFFFF"/>`;
    const tz = fitSize(spec.bars.t, 600, 30, 18);
    o += T(rtl ? 660 : 60, cy0 + 62, tz, INK, cutTo(spec.bars.t, 600, tz), 800, 1, aS);
    const medal = ['#E0A526', '#9AA7A3', '#C17A45'];
    items.forEach((it, i) => {
      const y = cy0 + 130 + i * rh, st = 0.5 + i * 0.45, pR = easeOut(span(lt, st, st + 0.6)), pB = easeOut(span(lt, st + 0.2, st + 1.2));
      if (pR <= 0) return;
      const mx = rtl ? 640 : 80, nameS = rtl ? 610 : 110, nameMax = 380;
      o += `<g opacity="${pR.toFixed(3)}">`;
      o += `<circle cx="${mx}" cy="${y + 2}" r="20" fill="${medal[i] || '#E3EFEA'}"/>` + N(mx, y + 10, 21, i < 3 ? '#FFFFFF' : INK, String(i + 1), 800);
      const nz = fitSize(it[0], nameMax, 28, 16);
      o += T(nameS, y + 12, nz, INK, cutTo(it[0], nameMax, nz), 800, 1, aS);
      o += N(rtl ? 60 : 660, y + 12, 22, MUTED, Math.round(vals[i] / sum * 100) + '%', 700, pB, aE);
      const bx0 = 70, bwMax = 580, bw = bwMax * vals[i] / max * pB;
      o += `<rect x="${bx0}" y="${y + 40}" width="${bwMax}" height="22" rx="11" fill="#EDF4F1"/>`;
      o += `<rect x="${(rtl ? bx0 + bwMax - bw : bx0).toFixed(1)}" y="${y + 40}" width="${bw.toFixed(1)}" height="22" rx="11" fill="url(#${rtl ? 'hbarR' : 'hbar'})"/>`;
      o += N(rtl ? 650 : 70, y + 100, 24, i === 0 ? '#127A52' : INK, fmt(vals[i] * pB, 0), 800, pB, aS);
      o += '</g>';
    });
    o += '</g>';
  }

  // the sign-off, in the last second and a half
  const pF = easeOut(span(t, total - 1.6, total - 0.8));
  if (pF > 0) o += T(360, 1205, 24, CREAM, L.foot + ' · Best Gas', 700, pF * 0.9);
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
      // give the event loop a breath, so web requests are not held up while the frames are drawn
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
