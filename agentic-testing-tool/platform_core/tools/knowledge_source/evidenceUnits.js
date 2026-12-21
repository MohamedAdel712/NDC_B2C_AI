'use strict';

// Evidence units: the smallest piece of a Markdown section that can carry its own classification.
//
//   paragraph · list-item · table-row · code · quote · comment
//
// Units are computed from the cached document text when an item is built, so the index, the cache and the
// approved definition are unchanged. Classification stays conservative:
//
//   - a unit carrying an unverified marker is an Assumption;
//   - so is a unit whose context marks it: the section heading, the sentence that introduces its list or table,
//     its table's header row, or its parent list item;
//   - so is a unit that cannot be separated from marked content: a code block, quote or comment in a section that
//     has a marker anywhere, or a paragraph that opens by referring back to a marked unit;
//   - every other unit is Documented — documented, never verified.
//
// A section with no marker anywhere is Documented as a whole, exactly as before.

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}/;
// A paragraph that opens with one of these refers back to what came before it, so it inherits a marked neighbour.
const BACK_REFERENCE_RE = /^(this|that|these|those|it|its|they|their|such|same|also|so|therefore|hence|otherwise|both|here)\b/i;

const hasMarker = (text, markers) => { const lower = String(text).toLowerCase(); return markers.some((m) => lower.includes(m)); };

/**
 * Splits a section into evidence units.
 * @param {string[]} lines   the section's lines, heading first when level > 0
 * @param {number} start     the absolute line number of lines[0]
 * @param {number} level     the heading level (0 = text before the first heading)
 * @returns {{heading: {line: number, text: string}|null, units: Array<{kind, start, end, text, indent?, leadIn?, header?, parent?}>}}
 */
function splitUnits(lines, start, level) {
  const units = [];
  let i = 0;
  const heading = level > 0 ? { line: start, text: lines[0] || '' } : null;
  if (heading) i = 1;
  let lastParagraph = null; // the paragraph just before a list or table, if it introduces it
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; } // a blank line keeps the last paragraph as a possible lead-in
    const abs = start + i;
    const fence = FENCE_RE.exec(line);
    if (fence) {
      let j = i + 1;
      while (j < lines.length && !(FENCE_RE.exec(lines[j]) && FENCE_RE.exec(lines[j])[1][0] === fence[1][0])) j += 1;
      const end = Math.min(j, lines.length - 1);
      units.push({ kind: 'code', start: abs, end: start + end, text: lines.slice(i, end + 1).join('\n') });
      i = end + 1; lastParagraph = null; continue;
    }
    if (/^\s*<!--/.test(line)) {
      let j = i;
      while (j < lines.length && !lines[j].includes('-->')) j += 1;
      const end = Math.min(j, lines.length - 1);
      units.push({ kind: 'comment', start: abs, end: start + end, text: lines.slice(i, end + 1).join('\n') });
      i = end + 1; continue;
    }
    if (/^\s*>/.test(line)) {
      let j = i;
      while (j + 1 < lines.length && /^\s*>/.test(lines[j + 1])) j += 1;
      units.push({ kind: 'quote', start: abs, end: start + j, text: lines.slice(i, j + 1).join('\n') });
      i = j + 1; lastParagraph = null; continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]) && /\|/.test(lines[i + 1])) {
      const header = { start: abs, end: abs + 1, text: `${line}\n${lines[i + 1]}` };
      const leadIn = lastParagraph && /:\s*$/.test(lastParagraph.text.trim()) ? lastParagraph : null;
      let j = i + 2;
      while (j < lines.length && /^\s*\|/.test(lines[j])) {
        units.push({ kind: 'table-row', start: start + j, end: start + j, text: lines[j], header, leadIn });
        j += 1;
      }
      i = j; lastParagraph = null; continue;
    }
    const list = LIST_RE.exec(line);
    if (list) {
      const leadIn = lastParagraph && /:\s*$/.test(lastParagraph.text.trim()) ? lastParagraph : null;
      const block = [];
      let j = i;
      while (j < lines.length && lines[j].trim()) {
        const m = LIST_RE.exec(lines[j]);
        if (m) {
          const indent = m[1].replace(/\t/g, '    ').length;
          let parent = null;
          for (let k = block.length - 1; k >= 0; k -= 1) if (block[k].indent < indent) { parent = block[k]; break; }
          block.push({ kind: 'list-item', start: start + j, end: start + j, text: lines[j], indent, leadIn, parent });
        } else if (block.length) {
          const last = block[block.length - 1]; last.end = start + j; last.text += `\n${lines[j]}`; // continuation line
        }
        j += 1;
      }
      units.push(...block);
      i = j; lastParagraph = null; continue;
    }
    let j = i;
    while (j + 1 < lines.length && lines[j + 1].trim() && !LIST_RE.test(lines[j + 1]) && !FENCE_RE.test(lines[j + 1]) && !/^\s*[|>]/.test(lines[j + 1]) && !/^\s{0,3}#{1,6}\s/.test(lines[j + 1])) j += 1;
    const p = { kind: 'paragraph', start: abs, end: start + j, text: lines.slice(i, j + 1).join('\n') };
    units.push(p);
    lastParagraph = p;
    i = j + 1;
  }
  // The whole section text is kept: a marker in a table header or anywhere else that is not itself a unit must
  // still count when deciding whether the section holds unverified content.
  return { heading, units, text: lines.join('\n') };
}

/**
 * Classifies one unit of a section, conservatively.
 * @returns {{classification: 'Documented'|'Assumption', reason: string}}
 */
function classifyUnit(unit, split, markers) {
  if (!markers.length || !hasMarker(split.text, markers)) return { classification: 'Documented', reason: 'the section carries no unverified marker; documented, not verified' };
  if (split.heading && hasMarker(split.heading.text, markers)) return { classification: 'Assumption', reason: 'the section heading carries an unverified marker, which applies to the whole section' };
  if (hasMarker(unit.text, markers)) return { classification: 'Assumption', reason: 'the statement itself carries an unverified marker' };
  if (unit.header && hasMarker(unit.header.text, markers)) return { classification: 'Assumption', reason: 'its table header carries an unverified marker' };
  if (unit.leadIn && hasMarker(unit.leadIn.text, markers)) return { classification: 'Assumption', reason: 'the sentence introducing it carries an unverified marker' };
  for (let p = unit.parent; p; p = p.parent) if (hasMarker(p.text, markers)) return { classification: 'Assumption', reason: 'its parent list item carries an unverified marker' };
  if (['code', 'quote', 'comment'].includes(unit.kind)) return { classification: 'Assumption', reason: `a ${unit.kind} block in a section that has unverified content cannot be separated from it` };
  const idx = split.units.indexOf(unit);
  const prev = idx > 0 ? split.units[idx - 1] : null;
  // Leading emphasis or punctuation ("**Also …**", "_This …_") must not hide a back-reference.
  const opening = unit.text.trim().replace(/^[\s*_`>~"'([{-]+/, '');
  if (['paragraph', 'list-item'].includes(unit.kind) && prev && hasMarker(prev.text, markers) && BACK_REFERENCE_RE.test(opening.replace(/^([-*+]|\d+[.)])\s+[*_`]*/, ''))) return { classification: 'Assumption', reason: 'it refers back to a statement marked unverified' };
  return { classification: 'Documented', reason: 'unmarked statement in a section that also holds unverified statements; documented, not verified' };
}

/** The unit holding an absolute line, or null when the line is the heading, blank, or outside the section. */
function unitAt(split, line) {
  if (!Number.isInteger(line)) return null;
  return split.units.find((u) => u.kind !== 'comment' && u.start <= line && line <= u.end) || null;
}

module.exports = { splitUnits, classifyUnit, unitAt, hasMarker, BACK_REFERENCE_RE };
