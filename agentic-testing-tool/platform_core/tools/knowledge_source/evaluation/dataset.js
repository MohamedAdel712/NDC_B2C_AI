'use strict';

// Evaluation dataset for knowledge retrieval: the checks that make a gap dataset reproducible.
//
// A dataset lists knowledge gaps, what each retrieval pass concluded about them, the exact citations behind the
// conclusion, and a PROPOSED gold label with its human-review status. This module holds no project term: the
// gaps, paths and queries are data in the dataset file, which lives in the project's data root.
//
//   validateDataset   structure, statuses, citation shape, review-status rules, internal consistency of the counts
//   summarize         counts by status for each pass and for the proposed gold labels
//   verifyCitations   re-reads every cited line range through the supported `read` operation and checks that the
//                     recorded anchor text is there, at the recorded commit, with the recorded classification
//   replayQueries     re-runs the recorded first-pass queries and reports what they return now
//
// Nothing here approves a label. A gold label is human-approved only by a named person other than its proposer,
// recorded in the dataset itself; this code only refuses a dataset that claims otherwise.

const ks = require('../index');

const SCHEMA = 'knowledge-gap-evaluation/1';
const GAP_STATUSES = Object.freeze(['Resolved', 'Partially Resolved', 'Unresolved', 'Contradicted']);
const NEW_STATUS = 'New Gap Discovered';
const REVIEW_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'revised']);
const CLASSIFICATIONS = Object.freeze(['Documented', 'Assumption']);
const CITATION_RE = /^([a-z0-9][a-z0-9-]+):(.+):(\d+)-(\d+)@([0-9a-f]{12})$/;

/** `source-id:path:start-end@commit12` → parts, or null. */
function parseCitation(citation) {
  const m = CITATION_RE.exec(String(citation));
  if (!m) return null;
  return { sourceId: m[1], path: m[2], start: Number(m[3]), end: Number(m[4]), commit12: m[5] };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

function validateEntry(entry, { kind, statusOf, problems, ids, sourceId, commit12 }) {
  const at = (m) => problems.push(`${entry && entry.id ? entry.id : '(no id)'}: ${m}`);
  if (!isObject(entry)) { problems.push(`a ${kind} entry is not an object`); return; }
  if (!isText(entry.id)) at('id is required');
  else if (ids.has(entry.id)) at('duplicate id');
  else ids.add(entry.id);
  for (const k of ['area', 'definition']) if (!isText(entry[k])) at(`${k} is required`);
  if (!Array.isArray(entry.prdRefs) || !entry.prdRefs.every(isText)) at('prdRefs must be a list of references');
  if (kind === 'gap') {
    if (!isObject(entry.original) || !GAP_STATUSES.includes(entry.original.status)) at(`original.status must be one of ${GAP_STATUSES.join(', ')}`);
  }
  if (!isObject(entry.secondPass) || !statusOf.includes(entry.secondPass.status)) at(`secondPass.status must be one of ${statusOf.join(', ')}`);
  else if (!isText(entry.secondPass.rationale)) at('secondPass.rationale is required');

  if (!Array.isArray(entry.evidence)) at('evidence must be a list (empty when nothing was located)');
  else {
    const evIds = new Set();
    for (const ev of entry.evidence) {
      if (!isObject(ev) || !isText(ev.id) || evIds.has(ev.id)) { at('each evidence entry needs a unique id'); continue; }
      evIds.add(ev.id);
      const c = parseCitation(ev.citation);
      if (!c) { at(`${ev.id}: citation is not source:path:start-end@commit12`); continue; }
      if (c.sourceId !== sourceId) at(`${ev.id}: citation names another source`);
      if (c.commit12 !== commit12) at(`${ev.id}: citation is at another commit than the dataset's`);
      if (c.end < c.start) at(`${ev.id}: citation range ends before it starts`);
      if (!CLASSIFICATIONS.includes(ev.classification)) at(`${ev.id}: classification must be Documented or Assumption`);
      if (!isText(ev.anchor)) at(`${ev.id}: anchor text is required so the citation can be re-verified`);
      if (!isText(ev.supports)) at(`${ev.id}: say what the evidence supports`);
    }
  }

  const gold = entry.proposedGold;
  if (!isObject(gold) || !statusOf.includes(gold.label) || !isText(gold.rationale) || !isText(gold.proposedBy)) at(`proposedGold needs label (${statusOf.join(' | ')}), rationale and proposedBy`);
  const review = entry.humanReview;
  if (!isObject(review) || !REVIEW_STATUSES.includes(review.status)) at(`humanReview.status must be one of ${REVIEW_STATUSES.join(', ')}`);
  else if (review.status === 'pending') {
    if (review.reviewer !== null || review.reviewedAt !== null) at('a pending review has no reviewer and no date');
  } else {
    if (!isText(review.reviewer) || !isText(review.reviewedAt)) at('a reviewed label names its reviewer and date');
    if (isText(review.reviewer) && isObject(gold) && review.reviewer.trim().toLowerCase() === String(gold.proposedBy).trim().toLowerCase()) at('a label cannot be approved by the person or agent who proposed it');
  }
  if (!Array.isArray(entry.uncertainties)) at('uncertainties must be a list');
  if (typeof entry.businessConfirmationRequired !== 'boolean') at('businessConfirmationRequired must be true or false');
  if (isObject(entry.secondPass) && entry.secondPass.status === 'Resolved') {
    if (Array.isArray(entry.evidence) && !entry.evidence.some((e) => e && e.classification === 'Documented')) at('a Resolved status needs at least one Documented evidence entry');
    if (Array.isArray(entry.evidence) && entry.evidence.every((e) => e && e.classification === 'Assumption')) at('a Resolved status cannot rest on Assumption evidence alone');
  }
}

/**
 * @returns {{valid: boolean, problems: string[]}}
 */
function validateDataset(d) {
  const problems = [];
  if (!isObject(d)) return { valid: false, problems: ['The dataset is not an object.'] };
  if (d.schema !== SCHEMA) problems.push(`schema must be "${SCHEMA}".`);
  if (!isObject(d.dataset) || !isText(d.dataset.id) || !isText(d.dataset.module)) problems.push('dataset.id and dataset.module are required.');
  const src = isObject(d.source) ? d.source : {};
  if (!isText(src.id) || !/^[0-9a-f]{40}$/.test(String(src.commit || '')) || !isText(src.definitionSha256)) problems.push('source needs id, a 40-character commit and definitionSha256.');
  const commit12 = String(src.commit || '').slice(0, 12);

  const fp = d.firstPass;
  if (!isObject(fp) || !Array.isArray(fp.queries) || !fp.queries.length) problems.push('firstPass.queries must list the recorded queries.');
  else {
    const ids = new Set();
    for (const q of fp.queries) {
      if (!isObject(q) || !isText(q.id) || ids.has(q.id) || !['search', 'context'].includes(q.command) || !isObject(q.request) || !Number.isInteger(q.returned)) problems.push(`firstPass query ${q && q.id ? q.id : '(no id)'} needs a unique id, command search|context, a request and the count it returned.`);
      else ids.add(q.id);
    }
    if (isObject(fp.totals) && Number.isInteger(fp.totals.returned) && fp.queries.every((q) => Number.isInteger(q.returned)) && fp.queries.reduce((n, q) => n + q.returned, 0) !== fp.totals.returned) problems.push('firstPass.totals.returned does not equal the sum of its queries.');
  }
  for (const pass of ['firstPass', 'secondPass']) {
    const c = d[pass] && d[pass].cost;
    if (!isObject(c) || typeof c.instrumented !== 'boolean' || !isText(c.note)) problems.push(`${pass}.cost needs instrumented (true|false) and a note saying how it was measured. Unmeasured values are null, never estimated.`);
  }

  const ids = new Set();
  if (!Array.isArray(d.gaps) || !d.gaps.length) problems.push('gaps must be a non-empty list.');
  else for (const g of d.gaps) validateEntry(g, { kind: 'gap', statusOf: GAP_STATUSES, problems, ids, sourceId: src.id, commit12 });
  const nd = d.newDiscoveries === undefined ? [] : d.newDiscoveries;
  if (!Array.isArray(nd)) problems.push('newDiscoveries must be a list.');
  else for (const g of nd) validateEntry(g, { kind: 'new', statusOf: [NEW_STATUS], problems, ids, sourceId: src.id, commit12 });
  if (Array.isArray(d.gaps) && d.gaps.some((g) => g && /^N-/.test(String(g.id)))) problems.push('A new discovery is not a baseline gap: keep N- entries in newDiscoveries.');
  return { valid: problems.length === 0, problems };
}

const countBy = (items, pick, keys) => Object.fromEntries(keys.map((k) => [k, items.filter((i) => pick(i) === k).length]));

function summarize(d) {
  const gaps = d.gaps;
  const total = gaps.length;
  const pass = (name, pick) => {
    const counts = countBy(gaps, pick, GAP_STATUSES);
    return { ...counts, resolvedPercent: total ? Math.round((counts.Resolved / total) * 1000) / 10 : 0 };
  };
  const covered = (g) => g.evidence.length > 0;
  const review = countBy([...gaps, ...(d.newDiscoveries || [])], (g) => g.humanReview.status, REVIEW_STATUSES);
  return {
    dataset: d.dataset.id,
    totalGaps: total,
    original: pass('original', (g) => g.original.status),
    secondPass: pass('secondPass', (g) => g.secondPass.status),
    proposedGold: pass('gold', (g) => g.proposedGold.label),
    newDiscoveries: (d.newDiscoveries || []).length,
    coverage: { gapsWithEvidence: gaps.filter(covered).length, gapsWithAnsweringEvidence: gaps.filter((g) => ['Resolved', 'Partially Resolved'].includes(g.secondPass.status)).length, of: total },
    statusChanges: gaps.filter((g) => g.original.status !== g.secondPass.status).length,
    goldDiffersFromSecondPass: gaps.filter((g) => g.proposedGold.label !== g.secondPass.status).map((g) => g.id),
    humanReview: review,
    humanApproved: review.approved,
  };
}

/**
 * Re-reads every evidence entry through `read` and checks it. Never writes. A withheld or failed read is reported as
 * such, never counted as verified.
 */
function verifyCitations(d, roots, { env, now } = {}) {
  const all = [...d.gaps, ...(d.newDiscoveries || [])].flatMap((g) => g.evidence.map((ev) => ({ gap: g.id, ev })));
  const results = all.map(({ gap, ev }) => {
    const c = parseCitation(ev.citation);
    const base = { gap, evidence: ev.id, citation: ev.citation };
    try {
      const r = ks.read(roots, d.source.id, { path: c.path, lines: `${c.start}-${c.end}`, maxLines: Math.max(1, c.end - c.start + 1) }, { env, now });
      if (r.source.commit !== d.source.commit) return { ...base, ok: false, problem: 'the cache is at another commit than the dataset' };
      if (r.text === null) return { ...base, ok: false, problem: 'text withheld by the sensitive-content scan' };
      if (r.citation !== ev.citation) return { ...base, ok: false, problem: `the returned citation is ${r.citation}` };
      if (!r.text.includes(ev.anchor)) return { ...base, ok: false, problem: 'the anchor text is not in the cited lines' };
      if (r.classification !== ev.classification) return { ...base, ok: false, problem: `the tool classifies the range as ${r.classification}, the dataset says ${ev.classification}` };
      return { ...base, ok: true };
    } catch (err) { return { ...base, ok: false, problem: `${err.code || 'ERROR'}` }; }
  });
  return { checked: results.length, verified: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), results };
}

/** Re-runs the recorded first-pass queries against the current cache. */
function replayQueries(d, roots, { env, now } = {}) {
  const out = [];
  const citations = [];
  for (const q of d.firstPass.queries) {
    let r;
    if (q.command === 'search') r = ks.search(roots, d.source.id, q.request, { env, now });
    else r = ks.context(roots, d.source.id, q.request, { env, now });
    const items = q.command === 'search' ? r.items : [...r.documentedContext, ...r.unverifiedStatements];
    items.forEach((i) => citations.push(i.citation));
    out.push({ id: q.id, recorded: q.returned, returnedNow: items.length, same: items.length === q.returned });
  }
  return { queries: out, returned: citations.length, distinctCitations: new Set(citations).size, commit: d.source.commit };
}

module.exports = { SCHEMA, GAP_STATUSES, NEW_STATUS, REVIEW_STATUSES, parseCitation, validateDataset, summarize, verifyCitations, replayQueries };
