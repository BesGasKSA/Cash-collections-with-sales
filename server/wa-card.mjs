// The WhatsApp chatbot's picture card (WhatsApp.gs waCardUrl_ keeps the figures for 15 minutes; Meta
// fetches GET /wa-card/<id>.png and shows it above the answer and its buttons). An SVG drawn here,
// turned into a PNG by resvg. Arabic and Urdu need a font with those letters: the VM has fonts-noto-core
// (apt), a Windows machine its own Tahoma / Segoe UI.
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import { pageSvg } from './wa-page.mjs';
// resvg's own system-font scan finds nothing on the VM (no fontconfig); name the font folders
const FONT_DIRS = ['/usr/share/fonts', '/usr/local/share/fonts'].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });

const W = 800, H = 418;
const C = { bg: '#085041', panel: '#0F6E56', line: '#1D9E75', soft: '#9FE1CB', text: '#FFFFFF', bar: '#5DCAA5', brand: '#E1F5EE' };
const FONTS = ['Noto Sans Arabic', 'Noto Naskh Arabic', 'Noto Sans', 'Tahoma', 'Segoe UI', 'DejaVu Sans', 'sans-serif'];

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cut = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// The equation card (the owner, 2026-12-08: "the order and the equation, very clear and easy to read"):
// one line per step, top to bottom, its sign in a coloured circle; every '=' line is a subtotal on a tinted
// band, the last one (the cash remaining) a dark band with the figure large. spec.eq: [[op, label, value]].
function eqSvg(spec) {
  const rtl = spec.lang === 'ar' || spec.lang === 'ur', dir = rtl ? 'rtl' : 'ltr';
  const eq = (spec.eq || []).slice(0, 8), RH = 56, LAST = 84, TOP = 96;
  const H2 = TOP + RH * (eq.length - 1) + LAST + 20;
  const INK = '#0B3B30', MUTED = '#4A6B62', RULE = '#D5E8E1', BAND = '#E1F5EE';
  const SIGN = { '+': '#1D9E75', '-': '#B3261E', '=': '#0B3B30' };
  const S0 = rtl ? W - 56 : 56;                       // the sign's centre
  const LX = rtl ? W - 92 : 92;                       // the label's start edge
  const VX = rtl ? 52 : W - 52;                       // the figure's end edge
  const la = rtl ? 'end' : 'start', va = rtl ? 'start' : 'end';
  const t = (x, y, size, fill, anchor, body, weight) =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" direction="${dir}"${weight ? ` font-weight="${weight}"` : ''}>${esc(body)}</text>`;
  const num = (x, y, size, fill, body, weight) => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${va}" direction="ltr" font-weight="${weight || 700}">${esc(body)}</text>`;
  // the signs are drawn, not typed: every font has a rectangle
  const sign = (op, cy, bg, fg) => {
    let s = `<circle cx="${S0}" cy="${cy}" r="16" fill="${bg}"/>`;
    if (op === '+' || op === '-') s += `<rect x="${S0 - 8}" y="${cy - 1.75}" width="16" height="3.5" rx="1.5" fill="${fg}"/>`;
    if (op === '+') s += `<rect x="${S0 - 1.75}" y="${cy - 8}" width="3.5" height="16" rx="1.5" fill="${fg}"/>`;
    if (op === '=') s += `<rect x="${S0 - 8}" y="${cy - 5.5}" width="16" height="3.5" rx="1.5" fill="${fg}"/><rect x="${S0 - 8}" y="${cy + 2}" width="16" height="3.5" rx="1.5" fill="${fg}"/>`;
    if (!op) s += `<circle cx="${S0}" cy="${cy}" r="5" fill="${fg}"/>`;
    return s;
  };
  let out = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H2}" viewBox="0 0 ${W} ${H2}" font-family="${FONTS.join(', ')}">`;
  out += `<rect width="${W}" height="${H2}" fill="${C.bg}"/>`;
  out += `<rect x="${rtl ? W - 32 - 46 : 32}" y="22" width="46" height="46" rx="23" fill="${C.brand}"/>`;
  out += `<text x="${rtl ? W - 32 - 23 : 55}" y="52" font-size="17" font-weight="700" fill="${C.bg}" text-anchor="middle">BG</text>`;
  const tx = rtl ? W - 32 - 62 : 32 + 62;
  out += t(tx, 44, 27, C.text, la, cut(spec.title, 34), 700);
  out += t(tx, 70, 17, C.soft, la, cut(String(spec.sub || 'Best Gas').replace(/\s*·\s*/g, '   ').replace(/\//g, '.'), 48));
  // the table
  out += `<rect x="24" y="${TOP - 8}" width="${W - 48}" height="${H2 - TOP - 12}" rx="16" fill="#FFFFFF"/>`;
  eq.forEach((r, i) => {
    const [op, label, value] = r, last = i === eq.length - 1;
    if (last) {
      const y0 = TOP - 8 + RH * i;
      out += `<rect x="24" y="${y0}" width="${W - 48}" height="${LAST}" rx="16" fill="${C.panel}"/><rect x="24" y="${y0}" width="${W - 48}" height="16" fill="${C.panel}"/>`;
      const cy = y0 + LAST / 2;
      out += sign(op, cy, '#FFFFFF', C.panel);
      out += t(LX, cy + 9, 25, C.text, la, cut(label, 30), 700);
      const v = cut(value, 16), w = Array.from(v).reduce((a, ch) => a + (/[.,]/.test(ch) ? 0.3 : 0.62), 0) * 36;
      out += num(VX, cy + 13, 36, C.text, v, 800);
      // the currency beside the figure, on the side away from the edge
      if (spec.unit) out += `<text x="${rtl ? VX + w + 10 : VX - w - 10}" y="${cy + 12}" font-size="19" fill="${C.soft}" text-anchor="${va}" direction="${dir}">${esc(spec.unit)}</text>`;
      return;
    }
    const y0 = TOP - 8 + RH * i, cy = y0 + RH / 2, sub = op === '=';
    if (sub) out += `<rect x="36" y="${y0 + 5}" width="${W - 72}" height="${RH - 10}" rx="10" fill="${BAND}"/>`;
    else if (i < eq.length - 2 && eq[i + 1][0] !== '=') out += `<rect x="44" y="${y0 + RH}" width="${W - 88}" height="1" fill="${RULE}"/>`;
    out += sign(op, cy, sub ? INK : (SIGN[op] || MUTED), '#FFFFFF');
    out += t(LX, cy + 7, sub ? 21 : 20, sub ? INK : MUTED, la, cut(label, 34), sub ? 700 : 500);
    out += num(VX, cy + 8, sub ? 24 : 22, op === '-' ? '#B3261E' : INK, cut(value, 16), sub ? 800 : 700);
  });
  out += '</svg>';
  return out;
}

// spec: { lang, title, sub, big, unit, bigLabel, rows: [[label, value], ...], bar: 0..1 | null, eq? }
export function cardSvg(spec) {
  if (spec && spec.page) return pageSvg(spec);
  if (Array.isArray(spec.eq) && spec.eq.length) return eqSvg(spec);
  const rtl = spec.lang === 'ar' || spec.lang === 'ur';
  const dir = rtl ? 'rtl' : 'ltr';
  const S = rtl ? W - 48 : 48, E = rtl ? 48 : W - 48;           // start and end edge of the reading direction
  const aS = 'end', aE = 'start';                                 // with direction=rtl, "start" is the right edge
  const anchorStart = rtl ? aS : 'start', anchorEnd = rtl ? aE : 'end';
  const rows = (spec.rows || []).slice(0, 4);
  const t = (x, y, size, fill, anchor, body, weight) =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" direction="${dir}"${weight ? ` font-weight="${weight}"` : ''}>${esc(body)}</text>`;
  // A figure and its unit are two texts: resvg's own bidi pass put "ريال" on the figure's right in
  // Arabic. resvg anchors plainly (start = left edge, end = right edge) whatever the direction. Arabic
  // reads the figure first (right), the unit to its left; English the figure, then the unit. The
  // figure's width is estimated from its characters (bold digits about 0.6 em). Rows carry no unit:
  // the big figure names it.
  const numW = (s, size) => Array.from(String(s)).reduce((w, ch) => w + (/[.,]/.test(ch) ? 0.3 : 0.62), 0) * size;
  const tm = (x, y, size, fill, edge, num, unit, weight) => {
    const w = weight ? ` font-weight="${weight}"` : '';
    let s = `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${edge}" direction="ltr"${w}>${esc(num)}</text>`;
    if (unit) {
      const gap = size * 0.25, nw = numW(num, size), us = Math.round(size * 0.55);
      const ux = edge === 'end' ? x - nw - gap : x + nw + gap;
      s += `<text x="${ux}" y="${y}" font-size="${us}" fill="${C.soft}" text-anchor="${edge}" direction="${dir}">${esc(unit)}</text>`;
    }
    return s;
  };
  // Layout (the owner, 2026-12-08: "clearer"): a green header with the title, a panel with the big figure,
  // then a white table of the rows, dark text on white, the last row (the result) on a tinted band.
  const INK = '#0B3B30', MUTED = '#4A6B62', RULE = '#D5E8E1', BAND = '#E1F5EE';
  let out = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONTS.join(', ')}">`;
  out += `<rect width="${W}" height="${H}" fill="${C.bg}"/>`;
  // brand mark and the title
  out += `<rect x="${rtl ? W - 32 - 46 : 32}" y="22" width="46" height="46" rx="23" fill="${C.brand}"/>`;
  out += `<text x="${rtl ? W - 32 - 23 : 55}" y="52" font-size="17" font-weight="700" fill="${C.bg}" text-anchor="middle">BG</text>`;
  const tx = rtl ? W - 32 - 62 : 32 + 62;
  out += t(tx, 44, 27, C.text, anchorStart, cut(spec.title, 34), 700);
  // the VM's Noto Arabic has no '·' or '/': plain spaces and dots, which every font draws
  out += t(tx, 68, 17, C.soft, anchorStart, cut(String(spec.sub || 'Best Gas').replace(/\s*·\s*/g, '   ').replace(/\//g, '.'), 48));
  const PS = rtl ? W - 52 : 52, PE = rtl ? 52 : W - 52;
  // the big figure on its own panel, its label above it
  let y = 84;
  if (spec.big != null && spec.big !== '') {
    out += `<rect x="24" y="${y}" width="${W - 48}" height="104" rx="16" fill="${C.panel}"/>`;
    if (spec.bigLabel) out += t(PS, y + 30, 19, C.soft, anchorStart, cut(spec.bigLabel, 52));
    out += tm(PS, y + 86, 50, C.text, rtl ? 'end' : 'start', cut(spec.big, 16), spec.unit, 700);
    if (typeof spec.bar === 'number' && spec.bar >= 0) {
      const f = Math.max(0, Math.min(1, spec.bar)), full = 180, w = Math.round(full * f), bx = rtl ? 52 : W - 52 - full;
      out += `<rect x="${bx}" y="${y + 74}" width="${full}" height="10" rx="5" fill="${C.bg}"/>`;
      if (w > 0) out += `<rect x="${rtl ? bx + full - w : bx}" y="${y + 74}" width="${w}" height="10" rx="5" fill="${C.bar}"/>`;
    }
    y += 116;
  }
  // the rows: a white table, label at the start edge, figure at the end edge
  if (rows.length) {
    const th = H - 16 - y, step = Math.floor(th / rows.length);
    out += `<rect x="24" y="${y}" width="${W - 48}" height="${th}" rx="16" fill="#FFFFFF"/>`;
    rows.forEach((r, i) => {
      const top = y + step * i, ry = top + Math.round(step / 2) + 8, last = i === rows.length - 1 && rows.length > 1;
      if (last) out += `<rect x="24" y="${top}" width="${W - 48}" height="${y + th - top}" rx="16" fill="${BAND}"/><rect x="24" y="${top}" width="${W - 48}" height="16" fill="${BAND}"/>`;
      else if (i < rows.length - 1) out += `<rect x="44" y="${top + step}" width="${W - 88}" height="1" fill="${RULE}"/>`;
      out += t(PS, ry, last ? 21 : 20, last ? INK : MUTED, anchorStart, cut(r[0], 36), last ? 700 : null);
      out += tm(PE, ry, last ? 24 : 22, INK, rtl ? 'start' : 'end', cut(r[1], 16), '', 700);
    });
  }
  out += '</svg>';
  return out;
}

// The full report as phone-size pages (the owner, 2026-12-15: "when I tap the picture it should fit the phone and
// start from the top"). WhatsApp shrinks a tall picture to fit the screen whole, so the page is cut into 1080x1920
// pictures (a phone screen's shape), each cut falling between two blocks; a block taller than a page is cut
// through. Pages after the first carry a slim band with the title and the page number.
const PH = 1920, BAND = 96;
// drawn at twice the size (2160 wide): WhatsApp re-compresses a picture, and at 1080 the small text went soft
const ZOOM = 2;
export function pagePngs(spec) {
  const meta = { cuts: [], H: 0 };
  const inner = pageSvg(spec, meta), H = meta.H || PH;
  const cuts = meta.cuts.filter((y) => y > 0 && y < H).concat([H]);
  const slices = [];
  let s = 0;
  while (s < H - 1) {
    const avail = PH - (slices.length ? BAND : 0);
    const fit = cuts.filter((y) => y > s + 200 && y - s <= avail);
    let e = fit.length ? fit[fit.length - 1] : Math.min(H, s + avail);
    if (H - s <= avail) e = H;
    slices.push([s, e]);
    s = e;
  }
  const n = slices.length, rtl = spec.lang === 'ar' || spec.lang === 'ur';
  const esc2 = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const opts = { fitTo: { mode: 'zoom', value: ZOOM }, font: { loadSystemFonts: true, fontDirs: FONT_DIRS, defaultFontFamily: 'Noto Sans Arabic' }, background: '#EDF4F1' };
  if (n === 1) return [new Resvg(inner, opts).render().asPng()];
  const full64 = Buffer.from(new Resvg(inner, opts).render().asPng()).toString('base64');
  return slices.map(([a, b], i) => {
    const top = i ? BAND : 0, h = b - a;
    let o = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1080" height="${PH}" viewBox="0 0 1080 ${PH}">`;
    o += `<rect width="1080" height="${PH}" fill="#EDF4F1"/>`;
    // the finished page is drawn once and each page shows its slice of that picture: resvg panics when a
    // shadowed card is cut by the edge of a smaller canvas. What falls outside the slice is painted over.
    o += `<image x="0" y="${top - a}" width="1080" height="${H}" xlink:href="data:image/png;base64,${full64}"/>`;
    o += `<rect x="0" y="${top + h}" width="1080" height="${PH - top - h}" fill="#EDF4F1"/>`;
    if (i) {
      o += '<defs><linearGradient id="bandG" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#063D31"/><stop offset="1" stop-color="#138A69"/></linearGradient></defs>';
      o += `<rect width="1080" height="${BAND}" fill="url(#bandG)"/><rect y="${BAND - 6}" width="1080" height="6" fill="#F4A11B"/>`;
      o += `<text x="${rtl ? 1040 : 40}" y="58" font-size="32" font-weight="700" fill="#FFFFFF" text-anchor="${rtl ? 'end' : 'start'}" direction="${rtl ? 'rtl' : 'ltr'}" font-family="Noto Sans Arabic, Noto Sans, Tahoma, sans-serif">${esc2(String(spec.title || '').slice(0, 40))}</text>`;
    }
    // the page number, bottom centre
    o += `<rect x="470" y="${PH - 64}" width="140" height="44" rx="22" fill="#0B3B30" fill-opacity="0.85"/><text x="540" y="${PH - 34}" font-size="24" font-weight="700" fill="#FFFFFF" text-anchor="middle" direction="ltr" font-family="Noto Sans, Tahoma, sans-serif">${i + 1} / ${n}</text>`;
    return new Resvg(o + '</svg>', opts).render().asPng();
  });
}

export function cardPng(spec) {
  if (spec && spec.page) return pagePngs(spec)[0];
  const r = new Resvg(cardSvg(spec), { fitTo: { mode: 'zoom', value: ZOOM }, font: { loadSystemFonts: true, fontDirs: FONT_DIRS, defaultFontFamily: 'Noto Sans Arabic' }, background: spec && spec.page ? '#EDF4F1' : C.bg });
  return r.render().asPng();
}
