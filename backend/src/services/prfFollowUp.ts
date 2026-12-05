import { executeQuery } from '../config/database';

/** Thresholds agreed with the product owner on 2026-11-16. */
export const FOLLOW_UP_THRESHOLDS = {
  approvalWaitingDays: 3,
  requisitionApprovedIdleDays: 7,
  /** Older overdue PRFs are left out (product owner, 2026-11-16): they are usually closed in practice. */
  pastRequiredDateMaxDays: 90,
  /** A PRF marked as followed up stays off the active list this long (product owner, 2026-12-02). */
  followedUpHideDays: 3,
};

export const FOLLOW_UP_NOTE_MIN = 5;
export const FOLLOW_UP_NOTE_MAX = 1000;

/** Pronto site time zone (WITA, UTC+8). Approval times are stored as Pronto wall-clock time. */
const SITE_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED_STATUSES = new Set(['completed', 'cancelled', 'rejected']);

export interface FollowUpPrfRow {
  PRFID: number;
  PRFNo: string;
  Title: string | null;
  Status: string | null;
  RequiredDate: Date | null;
  RequiredASAP?: boolean | null;
  AllocatedBuyer: string | null;
}

export interface FollowUpApprovalRow {
  PRFID: number;
  PONumber: string;
  ApprovalUser: string;
  ActionAt: Date | null;
  Status: string;
}

export type FollowUpReasonCode = 'approval_waiting' | 'past_required_date' | 'requisition_approved_idle';

export interface FollowUpReason {
  code: FollowUpReasonCode;
  days: number;
  label: string;
}

export interface FollowUpItem {
  prfId: number;
  prfNo: string;
  title: string | null;
  status: string | null;
  requiredDate: string | null;
  /** Date Required written as ASAP on the PRF. */
  requiredAsap: boolean;
  allocatedBuyer: string | null;
  nextActionBy: string[];
  lastActionAt: string | null;
  reasons: FollowUpReason[];
  maxDays: number;
  /** Latest follow-up mark that was not undone, shared by all users. */
  followUp?: FollowUpMark | null;
  /** True while the latest mark hides the PRF from the active list. */
  hidden?: boolean;
}

export interface FollowUpNoteRow {
  NoteID: number;
  PRFID: number;
  Note: string;
  CreatedByUserID: number | null;
  CreatedByName: string | null;
  CreatedAt: Date;
  HiddenUntil: Date;
  CancelledAt: Date | null;
  CancelledByName: string | null;
}

export interface FollowUpMark {
  noteId: number;
  note: string;
  by: string | null;
  at: string;
  hiddenUntil: string;
}

export interface FollowUpNote extends FollowUpMark {
  prfId: number;
  byUserId: number | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
}

const toNote = (r: FollowUpNoteRow): FollowUpNote => ({
  noteId: r.NoteID,
  prfId: r.PRFID,
  note: r.Note,
  by: r.CreatedByName,
  byUserId: r.CreatedByUserID,
  at: r.CreatedAt.toISOString(),
  hiddenUntil: r.HiddenUntil.toISOString(),
  cancelledAt: r.CancelledAt ? r.CancelledAt.toISOString() : null,
  cancelledBy: r.CancelledByName,
});

/**
 * Pure: attaches the latest mark that was not undone to each item. An item is hidden while that
 * mark's HiddenUntil is in the future; after that it shows again (it still matches a rule, or it
 * would not be in the list).
 */
export const applyFollowUpNotes = (items: FollowUpItem[], notes: FollowUpNoteRow[], now: Date): FollowUpItem[] => {
  const latest = new Map<number, FollowUpNoteRow>();
  for (const n of notes) {
    if (n.CancelledAt) continue;
    const current = latest.get(n.PRFID);
    if (!current || n.CreatedAt > current.CreatedAt || (n.CreatedAt.getTime() === current.CreatedAt.getTime() && n.NoteID > current.NoteID)) {
      latest.set(n.PRFID, n);
    }
  }
  return items.map((item) => {
    const n = latest.get(item.prfId);
    if (!n) return { ...item, followUp: null, hidden: false };
    const mark: FollowUpMark = {
      noteId: n.NoteID,
      note: n.Note,
      by: n.CreatedByName,
      at: n.CreatedAt.toISOString(),
      hiddenUntil: n.HiddenUntil.toISOString(),
    };
    return { ...item, followUp: mark, hidden: n.HiddenUntil.getTime() > now.getTime() };
  });
};

const wallDays = (fromWall: Date, nowWall: number): number => Math.floor((nowWall - fromWall.getTime()) / DAY_MS);

/**
 * Pure rules: which active PRFs need follow-up and why. A PRF is listed when any rule matches:
 * - approval_waiting: Pronto lists an approver who has not acted yet, and the last approval step is
 *   older than `approvalWaitingDays`;
 * - past_required_date: the Required Date has passed, at most `pastRequiredDateMaxDays` ago;
 * - requisition_approved_idle: status "Req. Approved" (the buyer still has to convert it into a PO)
 *   and no approval step for more than `requisitionApprovedIdleDays`.
 */
export const buildFollowUps = (
  prfs: FollowUpPrfRow[],
  approvals: FollowUpApprovalRow[],
  now: Date,
  thresholds = FOLLOW_UP_THRESHOLDS
): FollowUpItem[] => {
  const nowWall = now.getTime() + SITE_UTC_OFFSET_MS;
  const today = new Date(nowWall).toISOString().slice(0, 10);
  const byPrf = new Map<number, FollowUpApprovalRow[]>();
  for (const a of approvals) {
    const list = byPrf.get(a.PRFID) ?? [];
    list.push(a);
    byPrf.set(a.PRFID, list);
  }

  const out: FollowUpItem[] = [];
  for (const p of prfs) {
    const status = (p.Status || '').trim();
    if (CLOSED_STATUSES.has(status.toLowerCase())) continue;
    const entries = byPrf.get(p.PRFID) ?? [];
    const pending = [...new Set(entries.filter((e) => !e.Status && !e.ActionAt).map((e) => e.ApprovalUser))];
    const lastActionAt = entries.reduce<Date | null>(
      (acc, e) => (e.ActionAt && (!acc || e.ActionAt > acc) ? e.ActionAt : acc),
      null
    );
    const idleDays = lastActionAt ? wallDays(lastActionAt, nowWall) : null;
    const reasons: FollowUpReason[] = [];

    if (pending.length > 0 && idleDays !== null && idleDays > thresholds.approvalWaitingDays) {
      reasons.push({ code: 'approval_waiting', days: idleDays, label: `Waiting for ${pending.join(', ')} for ${idleDays} days` });
    }
    if (p.RequiredDate) {
      const required = p.RequiredDate.toISOString().slice(0, 10);
      if (required < today) {
        const days = Math.floor((Date.parse(today) - Date.parse(required)) / DAY_MS);
        if (days <= thresholds.pastRequiredDateMaxDays) reasons.push({ code: 'past_required_date', days, label: `Required Date passed ${days} days ago` });
      }
    }
    if (
      status.toLowerCase() === 'req. approved' &&
      pending.length === 0 &&
      idleDays !== null &&
      idleDays > thresholds.requisitionApprovedIdleDays
    ) {
      reasons.push({ code: 'requisition_approved_idle', days: idleDays, label: `Approved, no PO yet for ${idleDays} days` });
    }
    if (reasons.length === 0) continue;

    out.push({
      prfId: p.PRFID,
      prfNo: p.PRFNo,
      title: p.Title,
      status: p.Status,
      requiredDate: p.RequiredDate ? p.RequiredDate.toISOString().slice(0, 10) : null,
      requiredAsap: p.RequiredASAP === true,
      allocatedBuyer: p.AllocatedBuyer,
      nextActionBy: pending,
      lastActionAt: lastActionAt ? lastActionAt.toISOString().slice(0, 19) : null,
      reasons,
      maxDays: Math.max(...reasons.map((r) => r.days)),
    });
  }
  // Approvals waiting first (someone can act now), then the longest delay.
  const rank = (i: FollowUpItem) => (i.reasons.some((r) => r.code === 'approval_waiting') ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || b.maxDays - a.maxDays);
};

/** Loads the active PRFs of one budget year with their Pronto approval history and applies the rules. */
export const listFollowUps = async (budgetYear: number, now = new Date()): Promise<FollowUpItem[]> => {
  const prfs = await executeQuery<FollowUpPrfRow>(
    `SELECT PRFID, PRFNo, Title, Status, RequiredDate, RequiredASAP, AllocatedBuyer
       FROM dbo.PRF
      WHERE BudgetYear = @BudgetYear
        AND LOWER(LTRIM(RTRIM(ISNULL(Status, '')))) NOT IN ('completed', 'cancelled', 'rejected')`,
    { BudgetYear: budgetYear }
  );
  const approvals = await executeQuery<FollowUpApprovalRow>(
    `SELECT h.PRFID, h.PONumber, h.ApprovalUser, h.ActionAt, h.Status
       FROM dbo.PRFProntoApprovalHistory h
       INNER JOIN dbo.PRF p ON p.PRFID = h.PRFID
      WHERE p.BudgetYear = @BudgetYear`,
    { BudgetYear: budgetYear }
  );
  const items = buildFollowUps(prfs.recordset, approvals.recordset, now);
  const notes = await executeQuery<FollowUpNoteRow>(
    `SELECT n.NoteID, n.PRFID, n.Note, n.CreatedByUserID, n.CreatedByName, n.CreatedAt, n.HiddenUntil, n.CancelledAt, n.CancelledByName
       FROM dbo.PRFFollowUpNote n
       INNER JOIN dbo.PRF p ON p.PRFID = n.PRFID
      WHERE p.BudgetYear = @BudgetYear AND n.CancelledAt IS NULL`,
    { BudgetYear: budgetYear }
  );
  return applyFollowUpNotes(items, notes.recordset, now);
};

type NoteUser = { UserID?: number; FirstName?: string; LastName?: string; Username?: string; Role?: string };

const userName = (user: NoteUser): string | null =>
  [user.FirstName, user.LastName].filter(Boolean).join(' ').trim() || user.Username || null;

const NOTE_COLUMNS = 'NoteID, PRFID, Note, CreatedByUserID, CreatedByName, CreatedAt, HiddenUntil, CancelledAt, CancelledByName';

/** Validates a follow-up note: trimmed, FOLLOW_UP_NOTE_MIN..FOLLOW_UP_NOTE_MAX characters. */
export const validateFollowUpNote = (raw: unknown): { ok: true; note: string } | { ok: false; message: string } => {
  const note = typeof raw === 'string' ? raw.trim() : '';
  if (note.length < FOLLOW_UP_NOTE_MIN) return { ok: false, message: `note must be at least ${FOLLOW_UP_NOTE_MIN} characters` };
  if (note.length > FOLLOW_UP_NOTE_MAX) return { ok: false, message: `note must be at most ${FOLLOW_UP_NOTE_MAX} characters` };
  return { ok: true, note };
};

/** All follow-up notes of one PRF, newest first, including undone ones. */
export const listFollowUpNotes = async (prfId: number): Promise<FollowUpNote[]> => {
  const result = await executeQuery<FollowUpNoteRow>(
    `SELECT ${NOTE_COLUMNS} FROM dbo.PRFFollowUpNote WHERE PRFID = @PRFID ORDER BY CreatedAt DESC, NoteID DESC`,
    { PRFID: prfId }
  );
  return result.recordset.map(toNote);
};

/** Marks a PRF as followed up; it is hidden from the active list for `followedUpHideDays`. Null if the PRF does not exist. */
export const addFollowUpNote = async (prfId: number, note: string, user: NoteUser, now = new Date()): Promise<FollowUpNote | null> => {
  const exists = await executeQuery<{ PRFID: number }>('SELECT PRFID FROM dbo.PRF WHERE PRFID = @PRFID', { PRFID: prfId });
  if (exists.recordset.length === 0) return null;
  const hiddenUntil = new Date(now.getTime() + FOLLOW_UP_THRESHOLDS.followedUpHideDays * DAY_MS);
  const result = await executeQuery<FollowUpNoteRow>(
    `INSERT INTO dbo.PRFFollowUpNote (PRFID, Note, CreatedByUserID, CreatedByName, CreatedAt, HiddenUntil)
     OUTPUT ${NOTE_COLUMNS.split(', ').map((c) => `inserted.${c}`).join(', ')}
     VALUES (@PRFID, @Note, @UserID, @Name, @Now, @HiddenUntil)`,
    { PRFID: prfId, Note: note, UserID: user.UserID && user.UserID > 0 ? user.UserID : null, Name: userName(user), Now: now, HiddenUntil: hiddenUntil }
  );
  return toNote(result.recordset[0]);
};

export type CancelResult =
  | { ok: true; note: FollowUpNote }
  | { ok: false; status: 403 | 404 | 409; message: string };

/** Undoes a mark (kept in the history with CancelledAt). Allowed for the author and for admins/doccon. */
export const cancelFollowUpNote = async (
  prfId: number,
  noteId: number,
  user: NoteUser,
  canManage: boolean,
  now = new Date()
): Promise<CancelResult> => {
  const found = await executeQuery<FollowUpNoteRow>(
    `SELECT ${NOTE_COLUMNS} FROM dbo.PRFFollowUpNote WHERE NoteID = @NoteID AND PRFID = @PRFID`,
    { NoteID: noteId, PRFID: prfId }
  );
  const row = found.recordset[0];
  if (!row) return { ok: false, status: 404, message: 'Follow-up note not found' };
  if (row.CancelledAt) return { ok: false, status: 409, message: 'This follow-up was already undone' };
  const isAuthor = !!user.UserID && user.UserID > 0 && row.CreatedByUserID === user.UserID;
  if (!isAuthor && !canManage) return { ok: false, status: 403, message: 'Only the author or an admin can undo this follow-up' };
  const result = await executeQuery<FollowUpNoteRow>(
    `UPDATE dbo.PRFFollowUpNote SET CancelledAt = @Now, CancelledByName = @Name
     OUTPUT ${NOTE_COLUMNS.split(', ').map((c) => `inserted.${c}`).join(', ')}
     WHERE NoteID = @NoteID AND CancelledAt IS NULL`,
    { NoteID: noteId, Now: now, Name: userName(user) }
  );
  if (!result.recordset[0]) return { ok: false, status: 409, message: 'This follow-up was already undone' };
  return { ok: true, note: toNote(result.recordset[0]) };
};
