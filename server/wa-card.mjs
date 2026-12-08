// The WhatsApp chatbot's picture card (WhatsApp.gs waCardUrl_ keeps the figures for 15 minutes; Meta
// fetches GET /wa-card/<id>.png and shows it above the answer and its buttons). An SVG drawn here,
// turned into a PNG by resvg. Arabic and Urdu need a font with those letters: the VM has fonts-noto-core
// (apt), a Windows machine its own Tahoma / Segoe UI.
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
// resvg's own system-font scan finds nothing on the VM (no fontconfig); name the font folders
const FONT_DIRS = ['/usr/share/fonts', '/usr/local/share/fonts'].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });

const W = 800, H = 418;
const C = { bg: '#085041', panel: '#0F6E56', line: '#1D9E75', soft: '#9FE1CB', text: '#FFFFFF', bar: '#5DCAA5', brand: '#E1F5EE' };
const FONTS = ['Noto Sans Arabic', 'Noto Naskh Arabic', 'Noto Sans', 'Tahoma', 'Segoe UI', 'DejaVu Sans', 'sans-serif'];

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cut = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// spec: { lang, title, sub, big, unit, bigLabel, rows: [[label, value], ...], bar: 0..1 | null }
export function cardSvg(spec) {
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
  const numW = (s, size) => Array.from(String(s)).reduce((w, ch) => w + (/[.,]/.test(ch) ? 0.28 : 0.56), 0) * size;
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
  let out = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONTS.join(', ')}">`;
  out += `<rect width="${W}" height="${H}" fill="${C.bg}"/>`;
  out += `<circle cx="${rtl ? 70 : W - 70}" cy="60" r="120" fill="${C.panel}" opacity="0.55"/>`;
  // brand mark and the title
  out += `<rect x="${rtl ? W - 48 - 44 : 48}" y="34" width="44" height="44" rx="22" fill="${C.brand}"/>`;
  out += `<text x="${rtl ? W - 48 - 22 : 70}" y="63" font-size="17" font-weight="700" fill="${C.bg}" text-anchor="middle">BG</text>`;
  const tx = rtl ? W - 48 - 60 : 48 + 60;
  out += t(tx, 52, 26, C.text, anchorStart, cut(spec.title, 34), 700);
  // the VM's Noto Arabic has no '·' or '/': plain spaces and dots, which every font draws
  out += t(tx, 78, 17, C.soft, anchorStart, cut(String(spec.sub || 'Best Gas').replace(/\s*·\s*/g, '   ').replace(/\//g, '.'), 48));
  // the big figure
  if (spec.big != null && spec.big !== '') {
    out += tm(S, 168, 58, C.text, rtl ? 'end' : 'start', cut(spec.big, 16), spec.unit, 700);
    if (spec.bigLabel) out += t(S, 200, 19, C.soft, anchorStart, cut(spec.bigLabel, 46));
  }
  // a progress bar (share of what is done), drawn from the start edge
  let y = 226;
  if (typeof spec.bar === 'number' && spec.bar >= 0) {
    const f = Math.max(0, Math.min(1, spec.bar)), full = W - 96, w = Math.round(full * f);
    out += `<rect x="48" y="${y}" width="${full}" height="10" rx="5" fill="${C.panel}"/>`;
    if (w > 0) out += `<rect x="${rtl ? 48 + full - w : 48}" y="${y}" width="${w}" height="10" rx="5" fill="${C.bar}"/>`;
    y += 30;
  } else y += 10;
  // the rows: label at the start edge, figure at the end edge, a hairline between
  const step = Math.min(42, Math.floor((H - 28 - y) / Math.max(1, rows.length)));
  rows.forEach((r, i) => {
    const ry = y + step * i + 26;
    out += t(S, ry, 20, C.soft, anchorStart, cut(r[0], 34));
    out += tm(E, ry, 21, C.text, rtl ? 'start' : 'end', cut(r[1], 16), '', 700);
    if (i < rows.length - 1) out += `<rect x="48" y="${ry + 13}" width="${W - 96}" height="1" fill="${C.line}" opacity="0.6"/>`;
  });
  out += '</svg>';
  return out;
}

export function cardPng(spec) {
  const r = new Resvg(cardSvg(spec), { fitTo: { mode: 'original' }, font: { loadSystemFonts: true, fontDirs: FONT_DIRS, defaultFontFamily: 'Noto Sans Arabic' }, background: C.bg });
  return r.render().asPng();
}
