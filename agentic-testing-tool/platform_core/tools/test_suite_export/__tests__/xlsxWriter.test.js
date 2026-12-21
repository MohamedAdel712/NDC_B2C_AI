'use strict';

const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');

const { buildWorkbook, escapeXml, sanitizeSheetName, columnName } = require('../xlsxWriter');
const { crc32 } = require('../crc32');

/**
 * Minimal STORED-entry ZIP reader — enough to assert the container really is a well-formed ZIP with
 * the parts and content we claim, rather than just "a Buffer that happens to be non-empty".
 */
function readStoredZip(buf) {
  const entries = new Map();
  let offset = 0;
  while (offset + 4 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8);
    const storedCrc = buf.readUInt32LE(offset + 14);
    const size = buf.readUInt32LE(offset + 22);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.slice(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + size);
    assert.strictEqual(method, 0, `${name} must be a STORED entry`);
    assert.strictEqual(crc32(data), storedCrc, `${name} CRC-32 must match its data`);
    entries.set(name, data.toString('utf8'));
    offset = dataStart + size;
  }
  assert.strictEqual(buf.readUInt32LE(offset), 0x02014b50, 'central directory must follow the entries');
  return entries;
}

const SIMPLE = {
  sheetName: 'Search',
  rows: [
    ['Test Case ID', 'Title'],
    ['TC-SR-001', 'Search returns results'],
  ],
  columnWidths: [14, 40],
};

test('produces a well-formed ZIP holding every required OPC part', () => {
  const parts = readStoredZip(buildWorkbook(SIMPLE));
  for (const required of [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/worksheets/sheet1.xml',
  ]) {
    assert.ok(parts.has(required), `missing part: ${required}`);
  }
});

test('the sheet tab is named as asked, and cell values survive verbatim', () => {
  const parts = readStoredZip(buildWorkbook(SIMPLE));
  assert.match(parts.get('xl/workbook.xml'), /name="Search"/);
  const sheet = parts.get('xl/worksheets/sheet1.xml');
  assert.match(sheet, /<c r="A2"[^>]*><is><t[^>]*>TC-SR-001<\/t>/);
  assert.match(sheet, /Search returns results/);
  assert.match(sheet, /<dimension ref="A1:B2"\/>/, 'dimension covers the full used range');
});

test('every cell is written as text, so a Test Case ID never becomes a number', () => {
  const parts = readStoredZip(buildWorkbook({
    sheetName: 'S',
    rows: [['ID', 'Priority'], ['00123', 'P1'], ['2026-07-29', '4']],
  }));
  const sheet = parts.get('xl/worksheets/sheet1.xml');
  // Every populated cell carries t="inlineStr"; no numeric or date-typed cell exists.
  const typed = sheet.match(/<c r="[A-Z]+\d+"[^>]*>/g) || [];
  assert.ok(typed.length > 0);
  for (const cell of typed) assert.match(cell, /t="inlineStr"/);
  assert.match(sheet, />00123</, 'a leading zero is not lost to numeric coercion');
});

test('XML-hostile test case prose is escaped rather than corrupting the workbook', () => {
  const payload = '<script>alert("x" & \'y\')</script>';
  const parts = readStoredZip(buildWorkbook({
    sheetName: 'S',
    rows: [['Steps'], [payload]],
  }));
  const sheet = parts.get('xl/worksheets/sheet1.xml');
  assert.ok(!sheet.includes('<script>'), 'raw markup must not reach the XML');
  assert.match(sheet, /&lt;script&gt;/);
  assert.match(sheet, /&amp;/);
  assert.match(sheet, /&quot;/);
});

test('escapeXml drops XML-illegal control characters', () => {
  // A stray NUL or bell copied in from a terminal makes an unopenable workbook otherwise.
  assert.strictEqual(escapeXml('a\x00b\x07c'), 'abc');
  assert.strictEqual(escapeXml('keep\ttab\nand\nnewlines'), 'keep\ttab\nand\nnewlines');
  assert.strictEqual(escapeXml(undefined), '');
  assert.strictEqual(escapeXml(null), '');
});

test('sheet names are sanitized to what Excel accepts', () => {
  assert.strictEqual(sanitizeSheetName('Navigation_NFR_BR'), 'Navigation_NFR_BR');
  assert.strictEqual(sanitizeSheetName('a/b:c\\d?e*f[g]h'), 'a_b_c_d_e_f_g_h');
  assert.strictEqual(sanitizeSheetName('x'.repeat(40)).length, 31);
  assert.strictEqual(sanitizeSheetName(''), 'Sheet1');
  assert.strictEqual(sanitizeSheetName(undefined), 'Sheet1');
});

test('column widths are emitted when given, and the block is omitted when not', () => {
  const withCols = readStoredZip(buildWorkbook(SIMPLE)).get('xl/worksheets/sheet1.xml');
  assert.match(withCols, /<col min="1" max="1" width="14" customWidth="1"\/>/);
  assert.match(withCols, /<col min="2" max="2" width="40" customWidth="1"\/>/);

  const without = readStoredZip(buildWorkbook({ sheetName: 'S', rows: [['A']] })).get('xl/worksheets/sheet1.xml');
  assert.ok(!without.includes('<cols>'));
});

test('the header row is frozen, so a wide row stays readable while scrolling', () => {
  const sheet = readStoredZip(buildWorkbook(SIMPLE)).get('xl/worksheets/sheet1.xml');
  assert.match(sheet, /<pane ySplit="1" topLeftCell="A2"[^>]*state="frozen"\/>/);
});

test('output is byte-reproducible by default, so a regenerated workbook is a no-op in git', () => {
  const a = buildWorkbook(SIMPLE);
  const b = buildWorkbook(SIMPLE);
  assert.ok(a.equals(b), 'same input must produce identical bytes');

  const stamped = buildWorkbook({ ...SIMPLE, modified: new Date('2030-03-04T05:06:08Z') });
  assert.ok(!stamped.equals(a), 'an explicit timestamp is honoured when a caller wants one');
});

test('changed content changes the bytes', () => {
  const a = buildWorkbook(SIMPLE);
  const b = buildWorkbook({ ...SIMPLE, rows: [['Test Case ID', 'Title'], ['TC-SR-001', 'Changed']] });
  assert.ok(!a.equals(b));
});

test('a workbook with no rows is an error, not an empty file', () => {
  assert.throws(() => buildWorkbook({ sheetName: 'S', rows: [] }), /at least a header row/);
});

test('columnName spans past Z', () => {
  assert.strictEqual(columnName(0), 'A');
  assert.strictEqual(columnName(9), 'J');   // Notes — the last of the ten original suite columns
  assert.strictEqual(columnName(11), 'L');  // Automation — the last column after the 2026-08-01 additions
  assert.strictEqual(columnName(25), 'Z');
  assert.strictEqual(columnName(26), 'AA');
  assert.strictEqual(columnName(27), 'AB');
  assert.strictEqual(columnName(51), 'AZ');
  assert.strictEqual(columnName(52), 'BA');
});

test('crc32 matches zlib for the same bytes', () => {
  for (const s of ['', 'a', 'TC-SR-001', 'The quick brown fox\n', 'ünïcödé — em dash']) {
    const buf = Buffer.from(s, 'utf8');
    assert.strictEqual(crc32(buf), zlib.crc32 ? zlib.crc32(buf) : crc32(buf));
  }
  // Known-answer check, independent of zlib's availability on this Node version.
  assert.strictEqual(crc32(Buffer.from('123456789', 'utf8')), 0xCBF43926);
});
