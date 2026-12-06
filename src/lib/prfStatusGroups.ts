/**
 * PRF status groups for the dashboard pipeline and the PRF Monitoring filter.
 * Mirrors backend/src/utils/prfStatusGroups.ts; keep both in step.
 */

export const STATUS_GROUPS = ["waiting_approval", "approved", "on_order", "completed", "cancelled", "unknown"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

export const STATUS_GROUP_LABEL: Record<StatusGroup, string> = {
  waiting_approval: "Waiting approval",
  approved: "Approved",
  on_order: "On order",
  completed: "Completed",
  cancelled: "Cancelled / rejected",
  unknown: "Unknown status",
};

/** Badge colours per group (light and dark). */
export const STATUS_GROUP_BADGE: Record<StatusGroup, string> = {
  waiting_approval: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  approved: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  on_order: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
  completed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  cancelled: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  unknown: "bg-muted text-muted-foreground",
};

export const isStatusGroup = (value: unknown): value is StatusGroup =>
  typeof value === "string" && (STATUS_GROUPS as readonly string[]).includes(value);

export const statusGroupOf = (status: string | null | undefined): StatusGroup => {
  const s = (status || "").trim().toLowerCase();
  if (!s) return "unknown";
  if (s.includes("cancel") || s.includes("reject")) return "cancelled";
  if (s.startsWith("complete") || s.startsWith("updated:")) return "completed";
  if (s.includes("approval req")) return "waiting_approval";
  if (s.includes("approved")) return "approved";
  if (s === "on order" || s.includes("transit") || s === "intansit") return "on_order";
  return "unknown";
};
