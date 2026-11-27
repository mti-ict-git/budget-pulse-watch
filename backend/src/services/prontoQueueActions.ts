import { executeQuery } from '../config/database';
import { loadQueue } from './prontoActionQueue';

/**
 * Requests to act on a requisition in Pronto from the Immediate Action page: "Acknowledge for
 * approval" (Phase 30) and "Reject for approval" (Phase 31, with a reason).
 *
 * A POMON user (admin or doccon) asks for an action on a requisition that the Immediate Action page
 * shows as needing IT action. The request is stored here; the Pronto worker claims pending requests
 * one at a time and runs pronto_action_queue.py --acknowledge / --reject, which checks Pronto again
 * before it clicks anything and reports the outcome.
 *
 * Statuses: pending -> running -> done | skipped | failed | unverified.
 * - skipped: a check in Pronto said no (no longer waiting for IT, rejected, already acknowledged).
 * - failed: stopped before the menu click; nothing was changed in Pronto.
 * - unverified: the menu item was clicked, but the new Acknowledge entry could not be confirmed.
 */

export type ActionStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'unverified';
export type QueueAction = 'acknowledge' | 'reject';
/** Pronto Approve menu item for each action. */
export const ACTION_MENU_LABEL: Record<QueueAction, string> = {
  acknowledge: 'Acknowledge for approval',
  reject: 'Reject for approval',
};
export const REASON_MIN = 5;
export const REASON_MAX = 500;
export const FINAL_STATUSES: ActionStatus[] = ['done', 'skipped', 'failed', 'unverified'];
const OPEN_STATUSES: ActionStatus[] = ['pending', 'running'];
/** A request still "running" after this long lost its worker (the step timeout is 15 minutes). */
export const STALE_RUNNING_MINUTES = 30;

export interface ActionRequestRow {
  RequestID: number;
  OrderNo: string;
  Action: string;
  PRFID: number | null;
  RequestedByUserID: number | null;
  RequestedByName: string | null;
  RequestedAt: Date;
  Status: ActionStatus;
  Message: string | null;
  StartedAt: Date | null;
  FinishedAt: Date | null;
  Comment?: string | null;
}

export interface ActionRequestView {
  id: number;
  orderNo: string;
  action: string;
  prfId: number | null;
  requestedBy: string | null;
  requestedAt: string;
  status: ActionStatus;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Reason of a reject request. */
  comment: string | null;
}

export const toActionView = (r: ActionRequestRow): ActionRequestView => ({
  id: r.RequestID,
  orderNo: r.OrderNo,
  action: r.Action,
  prfId: r.PRFID,
  requestedBy: r.RequestedByName,
  requestedAt: r.RequestedAt.toISOString(),
  status: r.Status,
  message: r.Message,
  startedAt: r.StartedAt ? r.StartedAt.toISOString() : null,
  finishedAt: r.FinishedAt ? r.FinishedAt.toISOString() : null,
  comment: r.Comment ?? null,
});

export type RequestCheck =
  | { ok: true; prfId: number | null }
  | { ok: false; status: number; message: string };

/**
 * Whether `action` may be requested for `orderNo`, from the stored queue and open requests.
 * The worker checks Pronto again before acting; this only stops requests that cannot be right.
 * - Both: the requisition must wait for IT, with no other open request for it.
 * - acknowledge: when the last read saw the Approve menu, "Acknowledge for approval" must be enabled.
 * - reject: the last read must have seen "Reject for approval" enabled, and a reason is required.
 */
export const checkActionRequest = (
  orderNo: string,
  action: QueueAction,
  reason: string | null,
  queue: { items: Array<{ orderNo: string; category: string; prfId: number | null; menuActions?: string[] | null }> },
  openRequests: Array<{ OrderNo: string; Status: ActionStatus }>
): RequestCheck => {
  if (!/^\d+$/.test(orderNo)) return { ok: false, status: 400, message: 'orderNo must be numeric' };
  if (action === 'reject') {
    const r = (reason || '').trim();
    if (r.length < REASON_MIN || r.length > REASON_MAX) {
      return { ok: false, status: 400, message: `reason must be ${REASON_MIN} to ${REASON_MAX} characters` };
    }
  }
  const item = queue.items.find((i) => i.orderNo === orderNo);
  if (!item) {
    return { ok: false, status: 404, message: `${orderNo} is not in the Immediate Action queue for POMON PRFs` };
  }
  if (item.category !== 'it_action') {
    return {
      ok: false,
      status: 409,
      message: `${orderNo} is not waiting for IT (${item.category === 'rejected' ? 'it was rejected' : 'Next Action By is someone else'})`,
    };
  }
  const menu = item.menuActions ?? null;
  const label = ACTION_MENU_LABEL[action];
  if ((action === 'reject' || menu !== null) && !(menu || []).includes(label)) {
    return {
      ok: false,
      status: 409,
      message: `Pronto did not offer "${label}" for ${orderNo} at the last read`,
    };
  }
  if (openRequests.some((r) => r.OrderNo === orderNo && OPEN_STATUSES.includes(r.Status))) {
    return { ok: false, status: 409, message: `A request for ${orderNo} is already queued` };
  }
  return { ok: true, prfId: item.prfId };
};

/** Phase 30 name, kept for callers and tests. */
export const checkAcknowledgeRequest = (
  orderNo: string,
  queue: { items: Array<{ orderNo: string; category: string; prfId: number | null; menuActions?: string[] | null }> },
  openRequests: Array<{ OrderNo: string; Status: ActionStatus }>
): RequestCheck => checkActionRequest(orderNo, 'acknowledge', null, queue, openRequests);

const SELECT_COLUMNS = `RequestID, OrderNo, Action, PRFID, RequestedByUserID, RequestedByName, RequestedAt, Status,
  Message, StartedAt, FinishedAt, Comment`;
const OUTPUT_COLUMNS = `inserted.RequestID, inserted.OrderNo, inserted.Action, inserted.PRFID, inserted.RequestedByUserID,
            inserted.RequestedByName, inserted.RequestedAt, inserted.Status, inserted.Message, inserted.StartedAt,
            inserted.FinishedAt, inserted.Comment`;

const writeAudit = async (requestId: number, action: 'INSERT' | 'UPDATE', userId: number | null, values: object) => {
  // AuditLog.ChangedBy references Users; LDAP users and the worker may not have a row there, so
  // the request table stays the main record and a failed audit insert is only logged.
  if (!userId || userId < 1) return;
  try {
    await executeQuery(
      `INSERT INTO AuditLog (TableName, RecordID, Action, OldValues, NewValues, ChangedBy)
       VALUES ('ProntoQueueActionRequest', @RecordID, @Action, NULL, @NewValues, @ChangedBy)`,
      { RecordID: requestId, Action: action, NewValues: JSON.stringify(values), ChangedBy: userId }
    );
  } catch (error) {
    console.warn('Audit log entry for a Pronto acknowledge request was not written:', (error as Error).message);
  }
};

export const listOpenRequests = async (): Promise<Array<{ OrderNo: string; Status: ActionStatus }>> => {
  const result = await executeQuery<{ OrderNo: string; Status: ActionStatus }>(
    `SELECT OrderNo, Status FROM dbo.ProntoQueueActionRequest WHERE Status IN ('pending', 'running')`
  );
  return result.recordset;
};

export const createActionRequest = async (
  orderNo: string,
  action: QueueAction,
  reason: string | null,
  user: { UserID?: number; FirstName?: string; LastName?: string; Username?: string }
): Promise<{ ok: true; request: ActionRequestView } | { ok: false; status: number; message: string }> => {
  const [queue, open] = await Promise.all([loadQueue(), listOpenRequests()]);
  const check = checkActionRequest(orderNo, action, reason, queue, open);
  if (!check.ok) return check;
  const name = [user.FirstName, user.LastName].filter(Boolean).join(' ').trim() || user.Username || null;
  const comment = action === 'reject' ? (reason || '').trim() : null;
  const result = await executeQuery<ActionRequestRow>(
    `INSERT INTO dbo.ProntoQueueActionRequest (OrderNo, Action, PRFID, RequestedByUserID, RequestedByName, RequestedAt, Status, Comment)
     OUTPUT ${OUTPUT_COLUMNS}
     VALUES (@OrderNo, @Action, @PRFID, @UserID, @Name, @Now, 'pending', @Comment)`,
    { OrderNo: orderNo, Action: action, PRFID: check.prfId, UserID: user.UserID ?? null, Name: name, Now: new Date(), Comment: comment }
  );
  const row = result.recordset[0];
  await writeAudit(row.RequestID, 'INSERT', user.UserID ?? null, {
    action: `${ACTION_MENU_LABEL[action].toLowerCase()} (Pronto)`,
    orderNo,
    prfId: check.prfId,
    requestedBy: name,
    reason: comment,
    status: 'pending',
  });
  return { ok: true, request: toActionView(row) };
};

export const createAcknowledgeRequest = (
  orderNo: string,
  user: { UserID?: number; FirstName?: string; LastName?: string; Username?: string }
) => createActionRequest(orderNo, 'acknowledge', null, user);

/** Gives the worker the oldest pending request (marked running), after expiring lost runs. */
export const claimNextRequest = async (): Promise<ActionRequestView | null> => {
  const now = new Date();
  await executeQuery(
    `UPDATE dbo.ProntoQueueActionRequest
        SET Status = 'unverified', FinishedAt = @Now,
            Message = 'The worker stopped while running this request; check the requisition in Pronto.'
      WHERE Status = 'running' AND StartedAt < @StaleBefore`,
    { Now: now, StaleBefore: new Date(now.getTime() - STALE_RUNNING_MINUTES * 60 * 1000) }
  );
  const result = await executeQuery<ActionRequestRow>(
    `WITH next AS (
       SELECT TOP 1 * FROM dbo.ProntoQueueActionRequest WITH (UPDLOCK, READPAST, ROWLOCK)
        WHERE Status = 'pending'
        ORDER BY RequestedAt, RequestID
     )
     UPDATE next SET Status = 'running', StartedAt = @Now
     OUTPUT ${OUTPUT_COLUMNS}`,
    { Now: now }
  );
  const row = result.recordset[0];
  return row ? toActionView(row) : null;
};

export const validateActionResult = (
  body: unknown
): { ok: true; status: ActionStatus; message: string } | { ok: false; message: string } => {
  if (!body || typeof body !== 'object') return { ok: false, message: 'Body must be an object' };
  const raw = body as Record<string, unknown>;
  const status = typeof raw.status === 'string' ? (raw.status.trim() as ActionStatus) : null;
  if (!status || !FINAL_STATUSES.includes(status)) {
    return { ok: false, message: `status must be one of ${FINAL_STATUSES.join(', ')}` };
  }
  const message = typeof raw.message === 'string' ? raw.message.trim().slice(0, 1000) : '';
  return { ok: true, status, message };
};

/** Records the outcome of a running request; a request that is not running is left as it is. */
export const finishRequest = async (
  requestId: number,
  status: ActionStatus,
  message: string,
  auditUserId: number | null
): Promise<ActionRequestView | null> => {
  const result = await executeQuery<ActionRequestRow>(
    `UPDATE dbo.ProntoQueueActionRequest
        SET Status = @Status, Message = @Message, FinishedAt = @Now
     OUTPUT ${OUTPUT_COLUMNS}
      WHERE RequestID = @RequestID AND Status = 'running'`,
    { RequestID: requestId, Status: status, Message: message || null, Now: new Date() }
  );
  const row = result.recordset[0];
  if (!row) return null;
  await writeAudit(row.RequestID, 'UPDATE', auditUserId ?? row.RequestedByUserID, {
    action: `${(ACTION_MENU_LABEL[row.Action as QueueAction] || row.Action).toLowerCase()} (Pronto)`,
    orderNo: row.OrderNo,
    status,
    message,
  });
  return toActionView(row);
};

/** Recent requests for the Immediate Action page (newest first). */
export const listRecentRequests = async (days = 14, limit = 50): Promise<ActionRequestView[]> => {
  const result = await executeQuery<ActionRequestRow>(
    `SELECT TOP (@Limit) ${SELECT_COLUMNS}
       FROM dbo.ProntoQueueActionRequest
      WHERE RequestedAt >= @Since
      ORDER BY RequestedAt DESC, RequestID DESC`,
    { Limit: limit, Since: new Date(Date.now() - days * 24 * 60 * 60 * 1000) }
  );
  return result.recordset.map(toActionView);
};
