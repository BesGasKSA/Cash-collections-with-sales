// The animated report (the owner, 2026-12-15: "motion graphics ... the best design ever seen"). WhatsApp plays
// no animation inside a picture, so a short video follows the report's full picture: the company logo draws in,
// the main figure counts up, the change pops, the chart grows. Five seconds, 720x1280, H.264 with no sound
// (what the Cloud API takes). The frames are SVG drawn here and turned into PNGs by resvg, then ffmpeg joins
// them. It runs after the reply has gone (server.mjs waVideoQueue), so nobody waits for it.
//
// Input: the report's page spec (WhatsApp.gs) cut down by waVideoSpec_: { lang, title, sub, hero, cols, bars }
//   hero: { label, value, unit, note, dir }   cols: { t, items:[[label, value]] }   bars: { t, items:[[label, value]] }
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const W = 720, H = 1280, FPS = 24, SECS = 5.5;
const FONT_DIRS = ['/usr/share/fonts', '/usr/local/share/fonts'].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });
const ACCENT = '#F4A11B', SOFT = '#9FE1CB', CREAM = '#F3EFE4', INK = '#0B3B30', MUTED = '#4A6B62';
let LOGO = null;
const logo = () => {
  if (LOGO == null) { try { LOGO = fs.readFileSync(new URL('../assets/mail-logo.png', import.meta.url)).toString('base64'); } catch (e) { LOGO = ''; } }
  return LOGO;
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cut = (s, n) => { const a = Array.from(String(s == null ? '' : s)); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
const clamp = (x) => Math.max(0, Math.min(1, x));
const span = (t, a, b) => clamp((t - a) / (b - a));
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const back = (x) => { const c = 1.7; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const fmt = (n, dec) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const short = (n) => { const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e4 ? Math.round(n / 1e3) + 'K' : fmt(n, 0); };

// "12,345.67 SAR" or "1.2M": the number to count up to, its decimals, and what follows it
function parseVal(v) {
  const s = String(v == null ? '' : v), m = /-?[\d,]*\.?\d+/.exec(s);
  if (!m) return null;
  const raw = m[0].replace(/,/g, ''), dec = raw.indexOf('.') >= 0 ? raw.split('.')[1].length : 0;
  return { n: Number(raw), dec, pre: s.slice(0, m.index), post: s.slice(m.index + m[0].length), comma: m[0].indexOf(',') >= 0 || Math.abs(Number(raw)) >= 1000 };
}

function frameSvg(spec, t) {
  const rtl = spec.lang === 'ar' || spec.lang === 'ur';
  const dir = rtl ? 'rtl' : 'ltr';
  const T = (x, y, size, fill, body, weight, op, anchor) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor || 'middle'}" direction="${dir}"${weight ? ` font-weight="${weight}"` : ''}${op != null && op < 1 ? ` opacity="${op.toFixed(3)}"` : ''}>${esc(body)}</text>`;
  const N = (x, y, size, fill, body, weight, op, anchor) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor || 'middle'}" direction="ltr" font-weight="${weight || 800}"${op != null && op < 1 ? ` opacity="${op.toFixed(3)}"` : ''}>${esc(body)}</text>`;
  let o = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
  o += '<defs>' +
    '<linearGradient id="bg" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#0B5D4B"/><stop offset="0.55" stop-color="#063D31"/><stop offset="1" stop-color="#03231C"/></linearGradient>' +
    '<radialGradient id="glow"><stop offset="0" stop-color="#F4A11B" stop-opacity="0.55"/><stop offset="1" stop-color="#F4A11B" stop-opacity="0"/></radialGradient>' +
    '<radialGradient id="mint"><stop offset="0" stop-color="#2BB589" stop-opacity="0.35"/><stop offset="1" stop-color="#2BB589" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3DDC97"/><stop offset="1" stop-color="#178A66"/></linearGradient>' +
    '<linearGradient id="barHi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFC857"/><stop offset="1" stop-color="#E0A526"/></linearGradient>' +
    '<linearGradient id="hbar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#178A66"/><stop offset="1" stop-color="#3DDC97"/></linearGradient>' +
    '<filter id="sh" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="10" stdDeviation="16" flood-color="#000" flood-opacity="0.35"/></filter>' +
    '</defs>';
  o += `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
  // drifting lights and slowly turning rings
  const dx = Math.sin(t * 0.9) * 40, dy = Math.cos(t * 0.7) * 30;
  o += `<circle cx="${(rtl ? 140 : 580) + dx}" cy="${230 + dy}" r="360" fill="url(#mint)"/>`;
  o += `<circle cx="${(rtl ? 600 : 120) - dx}" cy="${1080 - dy}" r="320" fill="url(#glow)" opacity="0.35"/>`;
  const rot = (t * 14).toFixed(2);
  o += `<g transform="rotate(${rot} 360 300)" opacity="0.10"><circle cx="360" cy="300" r="250" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-dasharray="6 14"/><circle cx="360" cy="300" r="300" fill="none" stroke="#FFFFFF" stroke-width="1"/></g>`;
  o += T(360, 1268, 104, '#FFFFFF', 'BEST GAS', 900, 0.05);

  // 1. the logo: pops in, a gold ring draws round it
  const pL = easeOut(span(t, 0, 0.7)), sL = back(span(t, 0, 0.6));
  if (logo()) {
    const R = 74, cx = 360, cy = 170, sz = 2 * R * Math.max(0.01, sL);
    const circ = 2 * Math.PI * (R + 12);
    o += `<clipPath id="lc"><circle cx="${cx}" cy="${cy}" r="${(sz / 2 * 0.86).toFixed(1)}"/></clipPath>`;
    o += `<circle cx="${cx}" cy="${cy}" r="${(R + 12).toFixed(1)}" fill="none" stroke="${ACCENT}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * (1 - pL)).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>`;
    o += `<image x="${(cx - sz / 2).toFixed(1)}" y="${(cy - sz / 2).toFixed(1)}" width="${sz.toFixed(1)}" height="${sz.toFixed(1)}" xlink:href="data:image/png;base64,${logo()}" clip-path="url(#lc)"/>`;
  }
  // 2. title and subtitle slide up
  const pT = easeOut(span(t, 0.35, 1.0));
  o += T(360, 320 + (1 - pT) * 30, 40, '#FFFFFF', cut(spec.title, 30), 800, pT);
  if (spec.sub) o += T(360, 366 + (1 - pT) * 30, 23, SOFT, cut(spec.sub, 46), 500, pT);

  // 3. the main figure counts up
  const h = spec.hero || {};
  const pv = parseVal(h.value), pN = easeOut(span(t, 0.9, 2.6));
  if (h.label) o += T(360, 470, 26, SOFT, cut(h.label, 36), 600, easeOut(span(t, 0.8, 1.2)));
  if (pv) {
    const v = pv.n * pN, body = pv.pre + (pv.comma ? fmt(v, pv.dec) : v.toFixed(pv.dec)) + pv.post;
    const size = Math.min(104, Math.floor(640 / Math.max(4, Array.from(body).length * 0.58)));
    o += N(360, 470 + 22 + size, size, '#FFFFFF', body, 900, easeOut(span(t, 0.85, 1.1)));
    if (h.unit) o += T(360, 470 + 22 + size + 40, 24, SOFT, h.unit, 600, pN);
  } else if (h.value) o += N(360, 590, 80, '#FFFFFF', h.value, 900, easeOut(span(t, 0.85, 1.2)));
  // 4. the change pops
  if (h.note) {
    const pP = span(t, 2.5, 2.95), sc = pP > 0 ? back(pP) : 0, up = h.dir === 'up', col = up ? '#3DDC97' : '#FF8A80';
    const txt = (up ? '▲ ' : '▼ ') + cut(h.note, 30), pw = Array.from(txt).length * 13 + 44;
    if (sc > 0) o += `<g transform="translate(360 ${680}) scale(${sc.toFixed(3)})"><rect x="${(-pw / 2).toFixed(1)}" y="-26" width="${pw}" height="52" rx="26" fill="${col}" fill-opacity="0.18" stroke="${col}" stroke-opacity="0.5"/>${T(0, 10, 24, col, txt, 800)}</g>`;
  }

  // 5. the chart card: columns over time, else a ranking
  const pC = easeOut(span(t, 2.0, 2.5));
  const cy0 = 740 + (1 - pC) * 60, ch = 420;
  if (pC > 0 && ((spec.cols && spec.cols.items && spec.cols.items.length > 1) || (spec.bars && spec.bars.items && spec.bars.items.length))) {
    o += `<g opacity="${pC.toFixed(3)}"><rect x="36" y="${cy0.toFixed(1)}" width="648" height="${ch}" rx="30" fill="#FFFFFF" filter="url(#sh)"/>`;
    const cols = spec.cols && spec.cols.items && spec.cols.items.length > 1 ? spec.cols.items.slice(-14) : null;
    const g = (spec.cols && cols ? spec.cols.t : spec.bars && spec.bars.t) || '';
    o += T(rtl ? 650 : 70, cy0 + 52, 25, INK, cut(g, 40), 800, 1, rtl ? 'end' : 'start');
    if (cols) {
      const vals = cols.map((c) => Math.max(0, Number(c[1] || 0))), max = Math.max(...vals, 1), n = vals.length;
      const x0 = 70, x1 = 650, base = cy0 + ch - 70, top = cy0 + 100, bw = Math.min(34, (x1 - x0) / n * 0.62), stepX = (x1 - x0) / n;
      const avg = vals.reduce((a, b) => a + b, 0) / n, peak = vals.indexOf(max);
      o += `<line x1="${x0}" y1="${base}" x2="${x1}" y2="${base}" stroke="#D5E8E1" stroke-width="2"/>`;
      vals.forEach((v, i) => {
        // time runs from the reading start
        const k = rtl ? n - 1 - i : i, cx = x0 + stepX * (k + 0.5);
        const pB = back(span(t, 2.4 + i * 0.07, 2.4 + i * 0.07 + 0.5)), hh = Math.max(0, (base - top) * v / max * Math.min(pB, 1.06));
        const last = i === n - 1;
        o += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${(base - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${Math.min(8, bw / 2).toFixed(1)}" fill="url(#${last ? 'barHi' : 'bar'})"/>`;
        if ((last || i === peak) && pB > 0.9) o += N(cx, base - hh - 12, 19, INK, short(v), 800, span(t, 2.4 + i * 0.07 + 0.4, 2.4 + i * 0.07 + 0.7), 'middle');
      });
      const pA = easeOut(span(t, 3.6, 4.3)), ay = base - (base - top) * avg / max, ax1 = rtl ? x1 - (x1 - x0) * pA : x0 + (x1 - x0) * pA;
      if (pA > 0) o += `<line x1="${rtl ? x1 : x0}" y1="${ay.toFixed(1)}" x2="${ax1.toFixed(1)}" y2="${ay.toFixed(1)}" stroke="${ACCENT}" stroke-width="3" stroke-dasharray="10 8"/>`;
      o += T(360, base + 46, 20, MUTED, cut(cols[0][0], 14) + '  →  ' + cut(cols[n - 1][0], 14), 600, pC);
    } else {
      const items = spec.bars.items.slice(0, 5), max = Math.max(...items.map((x) => Number(x[1] || 0)), 1);
      const medal = ['#E0A526', '#9AA7A3', '#C17A45'];
      items.forEach((it, i) => {
        const y = cy0 + 110 + i * 62, pB = easeOut(span(t, 2.4 + i * 0.15, 3.1 + i * 0.15)), full = 380 * Number(it[1] || 0) / max;
        const lx = rtl ? 640 : 80, bx = rtl ? 610 - full * pB : 230, nameX = rtl ? 600 : 110;
        o += `<circle cx="${lx}" cy="${y - 8}" r="15" fill="${medal[i] || '#D5E8E1'}"/>` + N(lx, y - 1, 17, i < 3 ? '#FFFFFF' : INK, String(i + 1), 800);
        o += T(nameX, y - 1, 20, INK, cut(it[0], 12), 700, 1, rtl ? 'end' : 'start');
        o += `<rect x="${rtl ? 230 : 230}" y="${y + 10}" width="380" height="12" rx="6" fill="#EDF4F1"/>`;
        o += `<rect x="${(rtl ? 610 - full * pB : 230).toFixed(1)}" y="${y + 10}" width="${(full * pB).toFixed(1)}" height="12" rx="6" fill="url(#hbar)"/>`;
        o += N(rtl ? 80 : 640, y - 1, 19, INK, short(Number(it[1] || 0) * pB), 800, 1, rtl ? 'start' : 'end');
        void bx;
      });
    }
    o += '</g>';
  }
  // 6. the sign-off
  const pF = easeOut(span(t, 4.2, 4.8));
  o += T(360, 1205, 22, CREAM, 'Best Gas · ' + (rtl ? (spec.lang === 'ur' ? 'کیش کلیکشن' : 'تحصيل النقدية') : 'Cash Collection'), 600, pF * 0.85);
  return o + '</svg>';
}

// only the fonts a frame uses: scanning every system font for each of the 132 frames took most of a minute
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
  const n = Math.round(FPS * SECS);
  try {
    for (let i = 0; i < n; i++) {
      const png = new Resvg(frameSvg(spec, i / FPS), opts).render().asPng();
      if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
      // give the event loop a breath, so web requests are not held up while the frames are drawn
      if (i % 6 === 5) await new Promise((r) => setImmediate(r));
    }
    ff.stdin.end();
  } catch (e) { try { ff.stdin.destroy(); } catch (e2) {} }
  const code = await done;
  try {
    if (code !== 0) { console.error(new Date().toISOString(), 'wa-video ffmpeg', code, err.slice(0, 300)); return null; }
    return fs.readFileSync(out);
  } finally { fs.rm(out, () => {}); }
}
