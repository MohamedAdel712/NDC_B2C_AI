// Minimal, dependency-free XLSX (SpreadsheetML) writer.
//
// This exists because `platform_core/` must run on a clean `npm install` with zero runtime
// dependencies (package.json declares only an OPTIONAL playwright devDependency). The Stage 3
// experiment that first produced these workbooks used the npm `xlsx` package via a run-scoped
// throwaway script; promoting that behaviour into permanent platform tooling means it cannot
// carry a new hard dependency along with it.
//
// Scope is deliberately narrow — exactly what a test suite workbook needs and nothing more:
// one sheet, a header row, inline (shared-string) text cells, and per-column widths. It is not a
// general-purpose spreadsheet library and must not grow into one; anything needing charts,
// formulas, or multiple sheet types wants a real library and a dependency conversation first.
//
// An .xlsx file is a ZIP of XML parts. We emit the ZIP with STORED (uncompressed) entries, which
// is valid per the ZIP spec and readable by Excel, LibreOffice, Google Sheets, and the npm `xlsx`
// package alike — so no compression library is needed either.

'use strict';

const { crc32 } = require('./crc32');

/** Cell references: 0 -> A, 25 -> Z, 26 -> AA. */
function columnName(index) {
  let name = '';
  let n = index;
  for (;;) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
    if (n < 0) break;
  }
  return name;
}

/**
 * XML text escaping, plus removal of characters XML 1.0 forbids outright.
 *
 * Test case content is authored prose — it legitimately contains `&`, `<`, and quotes, and can pick
 * up a stray control character when copied from a terminal or a browser. An unescaped `&` produces a
 * workbook Excel refuses to open, so this is a correctness requirement, not defensive polish.
 */
function escapeXml(value) {
  return String(value === null || value === undefined ? '' : value)
    // Strip C0 controls XML 1.0 disallows; keep tab (09), LF (0A), CR (0D).
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Sheet names Excel will accept: <=31 chars, and none of : \ / ? * [ ]
 * A rejected name makes the whole workbook unopenable, so sanitize rather than trust the caller.
 */
function sanitizeSheetName(name) {
  const cleaned = String(name || 'Sheet1').replace(/[:\\/?*[\]]/g, '_').trim();
  return (cleaned || 'Sheet1').slice(0, 31);
}

function sheetXml(rows, columnWidths) {
  const cols = columnWidths && columnWidths.length
    ? '<cols>' + columnWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('') + '</cols>'
    : '';

  const body = rows.map((row, r) => {
    const cells = row.map((value, c) => {
      const text = value === null || value === undefined ? '' : String(value);
      if (text === '') return '';
      // t="inlineStr" keeps every value a literal string. Test Case IDs, priorities like "P1", and
      // step text must never be coerced to numbers or dates by the reader — an ID silently becoming
      // a number is a traceability break, which matters more here than cell-type fidelity.
      return `<c r="${columnName(c)}${r + 1}" t="inlineStr"${r === 0 ? ' s="1"' : ' s="2"'}`
        + `><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');

  const lastCol = columnName(Math.max(0, rows.reduce((m, r) => Math.max(m, r.length), 0) - 1));
  const dimension = `<dimension ref="A1:${lastCol}${Math.max(1, rows.length)}"/>`;

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + dimension
    // Freeze the header row: these sheets are read by scrolling through dozens of cases, and a
    // header that scrolls away makes a 10-column row unreadable.
    + '<sheetViews><sheetView workbookViewId="0">'
    + '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    + '</sheetView></sheetViews>'
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + cols
    + `<sheetData>${body}</sheetData>`
    + '</worksheet>';
}

const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="2">'
  + '<font><sz val="11"/><name val="Calibri"/></font>'
  + '<font><b/><sz val="11"/><name val="Calibri"/></font>'
  + '</fonts>'
  + '<fills count="3">'
  + '<fill><patternFill patternType="none"/></fill>'
  + '<fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/><bgColor indexed="64"/></patternFill></fill>'
  + '</fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  // s="0" default, s="1" header (bold, filled, wrapped), s="2" body (top-aligned, wrapped).
  // Wrapping matters: Steps and Expected Result are multi-sentence, and an unwrapped cell hides
  // content that the reader has no reason to suspect is there.
  + '<cellXfs count="3">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'
  + '<alignment vertical="center" wrapText="1"/></xf>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">'
  + '<alignment vertical="top" wrapText="1"/></xf>'
  + '</cellXfs>'
  + '</styleSheet>';

const CONTENT_TYPES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
  + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
  + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
  + '</Types>';

const ROOT_RELS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + '</Relationships>';

const WORKBOOK_RELS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  + '</Relationships>';

// Extra sheets (e.g. Shared Definitions) are numbered sheet2.xml… with relationship IDs from rId3, so
// the first sheet's part, its rId1 and the styles' rId2 never move — readWorkbook.js reads sheet 1 only,
// and a workbook with no extra sheets stays byte-identical to the single-sheet form.
const extraSheetPart = (i) => `worksheets/sheet${i + 2}.xml`;

function contentTypesXml(extraCount) {
  if (!extraCount) return CONTENT_TYPES_XML;
  const overrides = Array.from({ length: extraCount }, (_, i) => `<Override PartName="/xl/${extraSheetPart(i)}"`
    + ' ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('');
  return CONTENT_TYPES_XML.replace('</Types>', `${overrides}</Types>`);
}

function workbookRelsXml(extraCount) {
  if (!extraCount) return WORKBOOK_RELS_XML;
  const rels = Array.from({ length: extraCount }, (_, i) => `<Relationship Id="rId${i + 3}"`
    + ` Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${extraSheetPart(i)}"/>`).join('');
  return WORKBOOK_RELS_XML.replace('</Relationships>', `${rels}</Relationships>`);
}

function workbookXml(sheetName, extraNames = []) {
  const extra = extraNames.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 2}" r:id="rId${i + 3}"/>`).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/>${extra}</sheets>`
    + '</workbook>';
}

// ---------------------------------------------------------------------------
// ZIP container (STORED entries only)
// ---------------------------------------------------------------------------

/**
 * DOS date/time, as the ZIP format stores it.
 *
 * Defaults to a FIXED timestamp (1980-01-01, the ZIP epoch) rather than "now" so the same test suite
 * renders to a byte-identical workbook every time. That makes a regenerated .xlsx a no-op in git
 * unless the test cases themselves actually changed — a real-content diff instead of a timestamp
 * diff on every Stage 3 re-run. Callers wanting wall-clock times can pass their own Date.
 */
function dosDateTime(date) {
  if (!date) return { time: 0, date: 33 }; // 33 = 1980-01-01
  const time = (Math.floor(date.getSeconds() / 2))
    | (date.getMinutes() << 5)
    | (date.getHours() << 11);
  const dt = (date.getDate())
    | ((date.getMonth() + 1) << 5)
    | ((date.getFullYear() - 1980) << 9);
  return { time, date: dt };
}

function zipStored(entries, modified) {
  const { time, date } = dosDateTime(modified);
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);  // local file header signature
    local.writeUInt16LE(20, 4);          // version needed (2.0)
    local.writeUInt16LE(0x0800, 6);      // flags: bit 11 = UTF-8 names
    local.writeUInt16LE(0, 8);           // method 0 = stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);          // extra field length
    locals.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory signature
    central.writeUInt16LE(20, 4);         // version made by
    central.writeUInt16LE(20, 6);         // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);         // extra
    central.writeUInt16LE(0, 32);         // comment
    central.writeUInt16LE(0, 34);         // disk number
    central.writeUInt16LE(0, 36);         // internal attrs
    central.writeUInt32LE(0, 38);         // external attrs
    central.writeUInt32LE(offset, 42);    // relative offset of local header
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([Buffer.concat(locals), centralBuf, end]);
}

/**
 * Build an .xlsx as a Buffer — one sheet, plus any `extraSheets` after it.
 *
 * @param {object}   spec
 * @param {string}   spec.sheetName      Sheet tab name (sanitized to Excel's rules).
 * @param {string[][]} spec.rows         Row 0 is the header; every row is written as text.
 * @param {number[]} [spec.columnWidths] Per-column widths in Excel character units.
 * @param {Date}     [spec.modified]     Omit for a byte-reproducible workbook (see dosDateTime).
 * @param {Array<{sheetName: string, rows: string[][], columnWidths?: number[]}>} [spec.extraSheets]
 *                                       Further sheets, written after the first. The first sheet stays
 *                                       the one readWorkbook.js reads.
 * @returns {Buffer}
 */
function buildWorkbook(spec) {
  const rows = spec.rows || [];
  if (!rows.length) throw new Error('buildWorkbook: rows must contain at least a header row');
  const sheetName = sanitizeSheetName(spec.sheetName);
  const extra = (spec.extraSheets || []).filter((x) => x && x.rows && x.rows.length);
  const used = new Set([sheetName.toLowerCase()]);
  const extraNames = extra.map((x) => {
    const base = sanitizeSheetName(x.sheetName);
    let n = base;
    for (let k = 2; used.has(n.toLowerCase()); k += 1) n = sanitizeSheetName(`${base.slice(0, 26)} (${k})`);
    used.add(n.toLowerCase());
    return n;
  });

  return zipStored([
    { name: '[Content_Types].xml', data: contentTypesXml(extra.length) },
    { name: '_rels/.rels', data: ROOT_RELS_XML },
    { name: 'xl/workbook.xml', data: workbookXml(sheetName, extraNames) },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml(extra.length) },
    { name: 'xl/styles.xml', data: STYLES_XML },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml(rows, spec.columnWidths) },
    ...extra.map((x, i) => ({ name: `xl/${extraSheetPart(i)}`, data: sheetXml(x.rows, x.columnWidths) })),
  ], spec.modified);
}

module.exports = { buildWorkbook, columnName, escapeXml, sanitizeSheetName };
