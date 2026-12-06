/**
 * Status groups for PRFs (dashboard pipeline, PRF Monitoring filter).
 *
 * PRF.Status holds the Pronto text ("Req. Approval Reqd", "On order", "Completed", ...). The
 * dashboard groups those texts into a fixed pipeline. The same rules exist in SQL (statusGroupSql)
 * and in TypeScript (statusGroupOf); src/lib/prfStatusGroups.ts mirrors them for the frontend.
 * Rules are checked in order; the first match wins.
 *
 * Pronto shows "Updated:<number>" (status code 70) when the goods are received in full and the
 * supplier invoice is not recorded yet; it becomes "Completed" (code 90) once invoiced. Product
 * owner, 2026-12-05: count it as completed.
 */

export const STATUS_GROUPS = [
  'waiting_approval',
  'approved',
  'on_order',
  'completed',
  'cancelled',
  'unknown',
] as const;

export type StatusGroup = (typeof STATUS_GROUPS)[number];

export const isStatusGroup = (value: unknown): value is StatusGroup =>
  typeof value === 'string' && (STATUS_GROUPS as readonly string[]).includes(value);

/** Lower-cased, trimmed status text -> group. */
export const statusGroupOf = (status: string | null | undefined): StatusGroup => {
  const s = (status || '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (s.includes('cancel') || s.includes('reject')) return 'cancelled';
  if (s.startsWith('complete') || s.startsWith('updated:')) return 'completed';
  if (s.includes('approval req')) return 'waiting_approval';
  if (s.includes('approved')) return 'approved';
  if (s === 'on order' || s.includes('transit') || s === 'intansit') return 'on_order';
  return 'unknown';
};

/** SQL CASE expression giving the status group of `column` (same rules as statusGroupOf). */
export const statusGroupSql = (column: string): string => {
  const s = `LOWER(LTRIM(RTRIM(COALESCE(${column}, ''))))`;
  return `CASE
    WHEN ${s} = '' THEN 'unknown'
    WHEN ${s} LIKE '%cancel%' OR ${s} LIKE '%reject%' THEN 'cancelled'
    WHEN ${s} LIKE 'complete%' OR ${s} LIKE 'updated:%' THEN 'completed'
    WHEN ${s} LIKE '%approval req%' THEN 'waiting_approval'
    WHEN ${s} LIKE '%approved%' THEN 'approved'
    WHEN ${s} = 'on order' OR ${s} LIKE '%transit%' OR ${s} = 'intansit' THEN 'on_order'
    ELSE 'unknown'
  END`;
};
