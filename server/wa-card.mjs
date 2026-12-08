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

export function cardPng(spec) {
  const r = new Resvg(cardSvg(spec), { fitTo: { mode: 'original' }, font: { loadSystemFonts: true, fontDirs: FONT_DIRS, defaultFontFamily: 'Noto Sans Arabic' }, background: C.bg });
  return r.render().asPng();
}
