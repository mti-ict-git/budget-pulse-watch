// Offline tests for the PRF follow-up rules (no database access).
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFollowUps } = require('../dist/services/prfFollowUp');

// 2026-11-16 10:00 WITA = 02:00 UTC. Approval times are Pronto wall-clock time stored as UTC.
const NOW = new Date('2026-11-16T02:00:00Z');
const wall = (s) => new Date(`${s}Z`);
const prf = (over = {}) => ({
  PRFID: 1,
  PRFNo: '53956',
  Title: 'Software warranty support',
  Status: 'Req. Approval Reqd',
  RequiredDate: null,
  AllocatedBuyer: 'dittag',
  ...over
});
const step = (over = {}) => ({ PRFID: 1, PONumber: '53956', ApprovalUser: 'MTI IT', ActionAt: wall('2026-11-10T08:00:00'), Status: 'Acknowledge', ...over });
const pending = (user) => step({ ApprovalUser: user, ActionAt: null, Status: '' });

test('approval waiting longer than 3 days is listed with the approver', () => {
  const [item, ...rest] = buildFollowUps([prf()], [pending('William Liem'), step()], NOW);
  assert.equal(rest.length, 0);
  assert.deepEqual(item.nextActionBy, ['William Liem']);
  assert.equal(item.reasons[0].code, 'approval_waiting');
  assert.equal(item.reasons[0].days, 6);
  assert.equal(item.lastActionAt, '2026-11-10T08:00:00');
});

test('approval waiting 3 days or less is not listed', () => {
  const items = buildFollowUps([prf()], [pending('William Liem'), step({ ActionAt: wall('2026-11-13T09:00:00') })], NOW);
  assert.equal(items.length, 0);
});

test('past Required Date is listed even without approvals', () => {
  const [item] = buildFollowUps([prf({ Status: 'On order', RequiredDate: new Date('2026-11-01T00:00:00Z') })], [], NOW);
  assert.equal(item.reasons[0].code, 'past_required_date');
  assert.equal(item.reasons[0].days, 15);
});

test('past Required Date older than 90 days is left out; 90 days is kept', () => {
  const old = buildFollowUps([prf({ Status: 'On order', RequiredDate: new Date('2026-08-17T00:00:00Z') })], [], NOW);
  assert.equal(old.length, 0); // 91 days
  const edge = buildFollowUps([prf({ Status: 'On order', RequiredDate: new Date('2026-08-18T00:00:00Z') })], [], NOW);
  assert.equal(edge[0].reasons[0].days, 90);
});

test('Req. Approved without a step for more than 7 days is listed; 7 days or less is not', () => {
  const old = buildFollowUps([prf({ Status: 'Req. Approved' })], [step({ ActionAt: wall('2026-11-01T08:00:00') })], NOW);
  assert.equal(old[0].reasons[0].code, 'requisition_approved_idle');
  const recent = buildFollowUps([prf({ Status: 'Req. Approved' })], [step({ ActionAt: wall('2026-11-12T08:00:00') })], NOW);
  assert.equal(recent.length, 0);
});

test('closed PRFs are never listed', () => {
  for (const Status of ['Completed', 'cancelled', 'Rejected']) {
    assert.equal(buildFollowUps([prf({ Status, RequiredDate: new Date('2026-01-01T00:00:00Z') })], [], NOW).length, 0);
  }
});

test('approvals waiting come first, then the longest delay', () => {
  const items = buildFollowUps(
    [
      prf({ PRFID: 1, PRFNo: 'A', Status: 'On order', RequiredDate: new Date('2026-10-01T00:00:00Z') }),
      prf({ PRFID: 2, PRFNo: 'B' })
    ],
    [step({ PRFID: 2 }), pending('X')].map((e, i) => (i === 1 ? { ...e, PRFID: 2 } : e)),
    NOW
  );
  assert.deepEqual(items.map((i) => i.prfNo), ['B', 'A']);
});

// Follow-up marks (Phase 33): latest mark that was not undone; hidden while HiddenUntil is ahead.
const { applyFollowUpNotes, validateFollowUpNote } = require('../dist/services/prfFollowUp');
const item = (prfId) => ({ prfId, prfNo: String(prfId), title: null, status: 'Req. Approval Reqd', requiredDate: null, requiredAsap: false, allocatedBuyer: null, nextActionBy: [], lastActionAt: null, reasons: [], maxDays: 0 });
const note = (over = {}) => ({
  NoteID: 1, PRFID: 1, Note: 'Called the approver', CreatedByUserID: 7, CreatedByName: 'Widji Santoso',
  CreatedAt: new Date('2026-11-15T02:00:00Z'), HiddenUntil: new Date('2026-11-18T02:00:00Z'), CancelledAt: null, CancelledByName: null, ...over
});

test('a recent mark hides the PRF and carries the note', () => {
  const [a, b] = applyFollowUpNotes([item(1), item(2)], [note()], NOW);
  assert.equal(a.hidden, true);
  assert.equal(a.followUp.note, 'Called the approver');
  assert.equal(a.followUp.by, 'Widji Santoso');
  assert.equal(a.followUp.hiddenUntil, '2026-11-18T02:00:00.000Z');
  assert.equal(b.hidden, false);
  assert.equal(b.followUp, null);
});

test('an expired mark shows the PRF again but keeps the last note', () => {
  const [a] = applyFollowUpNotes([item(1)], [note({ HiddenUntil: new Date('2026-11-16T01:59:00Z') })], NOW);
  assert.equal(a.hidden, false);
  assert.equal(a.followUp.noteId, 1);
});

test('the newest mark wins and undone marks are ignored', () => {
  const older = note({ NoteID: 1, CreatedAt: new Date('2026-11-10T00:00:00Z'), HiddenUntil: new Date('2026-11-13T00:00:00Z') });
  const newer = note({ NoteID: 2, Note: 'Second reminder', CreatedAt: new Date('2026-11-15T00:00:00Z') });
  assert.equal(applyFollowUpNotes([item(1)], [older, newer], NOW)[0].followUp.noteId, 2);
  const undone = { ...newer, CancelledAt: new Date('2026-11-15T03:00:00Z') };
  const [a] = applyFollowUpNotes([item(1)], [older, undone], NOW);
  assert.equal(a.followUp.noteId, 1);
  assert.equal(a.hidden, false);
});

test('follow-up note validation trims and bounds the length', () => {
  assert.deepEqual(validateFollowUpNote('  WA sent to approver  '), { ok: true, note: 'WA sent to approver' });
  assert.equal(validateFollowUpNote('ok').ok, false);
  assert.equal(validateFollowUpNote(undefined).ok, false);
  assert.equal(validateFollowUpNote('x'.repeat(1001)).ok, false);
});
