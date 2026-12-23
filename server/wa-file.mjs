// Excel (xlsx) and PDF files the WhatsApp assistant sends on request (WhatsApp.gs send_file / waFileDoc_).
// doc = { title, lang, summaryName, itemWord, valueWord, summary: [[label, value]], sheets: [{ name, columns, rows }] }
// No extra packages: the xlsx is a small zip written here (zlib deflate + crc32); the PDF is the tables drawn as SVG,
// rendered by resvg (already used for the report pictures) and placed one picture a page.
import zlib from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';
import { videoFontOpts } from './wa-video.mjs';

// ---------- zip ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files) {
  const parts = [], central = []; let off = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8'), comp = zlib.deflateRawSync(data), nm = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(0, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, comp); central.push(ch, nm);
    off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------- xlsx ----------
const x = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colName = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const sheetName = (n, used) => { let b = String(n || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 28) || 'Sheet', s = b, k = 2; while (used.has(s.toLowerCase())) s = b.slice(0, 25) + ' ' + k++; used.add(s.toLowerCase()); return s; };
function sheetXml(rows, rtl, widths) {
  const cell = (v, r, c, st) => {
    const ref = colName(c) + (r + 1);
    if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}" s="${st === 1 ? 1 : 2}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${st ? ` s="${st}"` : ''}><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  };
  const body = rows.map((r, i) => `<row r="${i + 1}">${r.cells.map((v, c) => cell(v, i, c, r.style || 0)).join('')}</row>`).join('');
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(10, w)).toFixed(1)}" customWidth="1"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body}</sheetData></worksheet>`;
}
export function xlsxOf(doc) {
  const rtl = doc.lang === 'ar' || doc.lang === 'ur', used = new Set(), tabs = [];
  const widthOf = (rows) => { const w = []; rows.forEach((r) => r.cells.forEach((v, i) => { w[i] = Math.max(w[i] || 0, String(v == null ? '' : typeof v === 'number' ? v.toFixed(2) : v).length * 1.15 + 2); })); return w; };
  // style 3 = title, 1 = header, 2 = number with thousands and two decimals
  if ((doc.summary || []).length) {
    const rows = [{ cells: [doc.title || doc.summaryName], style: 3 }, { cells: [doc.itemWord, doc.valueWord], style: 1 }].concat(doc.summary.map((r) => ({ cells: r })));
    tabs.push([sheetName(doc.summaryName, used), sheetXml(rows, rtl, widthOf(rows.slice(1)))]);
  }
  for (const sh of doc.sheets || []) {
    const rows = [{ cells: [sh.name], style: 3 }, { cells: sh.columns, style: 1 }].concat((sh.rows || []).map((r) => ({ cells: r })));
    tabs.push([sheetName(sh.name, used), sheetXml(rows, rtl, widthOf(rows.slice(1)))]);
  }
  if (!tabs.length) tabs.push(['Sheet1', sheetXml([{ cells: [doc.title || ''] }], rtl, [])]);
  const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>' +
    '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF085041"/><name val="Calibri"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF085041"/></patternFill></fill></fills>' +
    '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>' +
    '<cellXfs count="4"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf fontId="2" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      tabs.map((t, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${tabs.map((t, i) => `<sheet name="${x(t[0])}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tabs.map((t, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${tabs.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styles],
  ].concat(tabs.map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, t[1]]));
  return zip(files);
}

// ---------- pdf ----------
const PW = 1123, PH = 794, SC = 1.5;   // A4 landscape at 96 dpi, drawn at 1.5x for sharp text
const fmt = (v) => typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v == null ? '' : v);
const cutTxt = (s, n) => { const a = Array.from(String(s)); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
function pagesSvg(doc) {
  const rtl = doc.lang === 'ar' || doc.lang === 'ur', dir = rtl ? 'rtl' : 'ltr', M = 40, RH = 26, TOP = 120;
  const tables = [];
  if ((doc.summary || []).length) tables.push({ name: doc.summaryName, columns: [doc.itemWord, doc.valueWord], rows: doc.summary });
  for (const sh of doc.sheets || []) tables.push(sh);
  const per = Math.floor((PH - TOP - 50) / RH), pages = [];
  tables.forEach((tb) => { const rows = tb.rows || []; for (let i = 0; i < Math.max(1, rows.length); i += per) pages.push({ tb, rows: rows.slice(i, i + per), part: i ? Math.floor(i / per) + 1 : 0 }); });
  const stamp = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Riyadh' });
  return pages.map((p, pi) => {
    const cols = p.tb.columns || [], n = Math.max(1, cols.length), W = PW - 2 * M;
    // column widths from the longest text in each column
    const len = cols.map((c, i) => Math.max(String(c).length, ...p.rows.map((r) => fmt(r[i]).length), 3));
    const tot = len.reduce((a, b) => a + Math.min(b, 40), 0), cw = len.map((l) => W * Math.min(l, 40) / tot);
    const colX = (i) => { let s = 0; for (let k = 0; k < i; k++) s += cw[k]; return rtl ? PW - M - s - cw[i] : M + s; };
    const T = (xx, y, size, fill, body, anchor, w, d) => `<text x="${xx.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" direction="${d || dir}"${w ? ` font-weight="${w}"` : ''}>${x(body)}</text>`;
    let o = `<svg xmlns="http://www.w3.org/2000/svg" width="${PW * SC}" height="${PH * SC}" viewBox="0 0 ${PW} ${PH}"><rect width="${PW}" height="${PH}" fill="#FFFFFF"/>`;
    o += `<rect width="${PW}" height="78" fill="#085041"/><rect y="78" width="${PW}" height="4" fill="#F4A11B"/>`;
    o += T(rtl ? PW - M : M, 46, 24, '#FFFFFF', cutTxt(doc.title || '', 70), rtl ? 'end' : 'start', 800);
    o += T(rtl ? M : PW - M, 46, 18, '#9FE1CB', 'BEST GAS', rtl ? 'start' : 'end', 800, 'ltr');
    o += T(rtl ? PW - M : M, 108, 17, '#0B3B30', cutTxt(p.tb.name + (p.part ? ' (' + p.part + ')' : ''), 90), rtl ? 'end' : 'start', 700);
    const y0 = TOP;
    o += `<rect x="${M}" y="${y0}" width="${W}" height="${RH}" fill="#085041"/>`;
    cols.forEach((c, i) => { o += T(colX(i) + cw[i] / 2, y0 + 18, 12, '#FFFFFF', cutTxt(c, Math.max(4, Math.floor(cw[i] / 7))), 'middle', 700); });
    p.rows.forEach((r, ri) => {
      const y = y0 + RH * (ri + 1);
      if (ri % 2) o += `<rect x="${M}" y="${y}" width="${W}" height="${RH}" fill="#F1F8F5"/>`;
      o += `<rect x="${M}" y="${(y + RH - 0.5).toFixed(1)}" width="${W}" height="0.5" fill="#D5E8E1"/>`;
      cols.forEach((c, i) => {
        const v = r[i], isN = typeof v === 'number', mx = Math.max(4, Math.floor(cw[i] / 6.6));
        o += isN ? T(colX(i) + cw[i] / 2, y + 17.5, 12, '#0B3B30', fmt(v), 'middle', 600, 'ltr') : T(colX(i) + cw[i] / 2, y + 17.5, 12, '#0B3B30', cutTxt(fmt(v), mx), 'middle');
      });
    });
    o += T(PW / 2, PH - 20, 11, '#4A6B62', `${pi + 1} / ${pages.length}   ·   ${stamp}`, 'middle', 0, 'ltr');
    return o + '</svg>';
  });
}
export function pdfOf(doc) {
  const imgs = pagesSvg(doc).map((svg) => {
    const r = new Resvg(svg, { fitTo: { mode: 'original' }, font: videoFontOpts(), background: '#FFFFFF' }).render();
    const w = r.width, h = r.height, px = r.pixels, rgb = Buffer.alloc(w * h * 3);
    for (let i = 0, j = 0; i < px.length; i += 4, j += 3) { rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2]; }
    return { w, h, data: zlib.deflateSync(rgb, { level: 6 }) };
  });
  return pdfPages(imgs);
}
export function FONT_OPTS() { return videoFontOpts(); }
// a plain PDF 1.4: one page per picture, each picture fills its page (A4 landscape unless it names pw x ph points);
// up: the rows carry PNG filter bytes (wa-pdf.mjs)
export function pdfPages(imgs) {
  const objs = [], add = (b) => { objs.push(b); return objs.length; };
  const catalog = add(null), pagesId = add(null), kids = [];
  for (const im of imgs) {
    const imgId = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode${im.up ? ` /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${im.w} >>` : ''} /Length ${im.data.length} >>\nstream\n`), im.data, Buffer.from('\nendstream')]));
    const pw = im.pw || 842, ph = im.ph || 595, cs = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    const csId = add(Buffer.from(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
    kids.push(add(Buffer.from(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${csId} 0 R >>`)));
  }
  objs[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  objs[pagesId - 1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`);
  const out = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')], offs = []; let pos = out[0].length;
  objs.forEach((b, i) => { offs.push(pos); const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), b, Buffer.from('\nendobj\n')]); out.push(chunk); pos += chunk.length; });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out.push(Buffer.from(xref + `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
  return Buffer.concat(out);
}
export function fileOf(job) { return job && job.format === 'pdf' ? pdfOf(job.doc || {}) : xlsxOf(job.doc || {}); }
