import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, History, Loader2, Undo2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { authService } from "@/services/authService";

interface FollowUpReason {
  code: "approval_waiting" | "past_required_date" | "requisition_approved_idle";
  days: number;
  label: string;
}

interface FollowUpItem {
  prfId: number;
  prfNo: string;
  title: string | null;
  status: string | null;
  requiredDate: string | null;
  requiredAsap?: boolean;
  allocatedBuyer: string | null;
  nextActionBy: string[];
  reasons: FollowUpReason[];
  maxDays: number;
  followUp?: FollowUpMark | null;
  hidden?: boolean;
}

interface FollowUpMark {
  noteId: number;
  note: string;
  by: string | null;
  at: string;
  hiddenUntil: string;
}

interface FollowUpNote extends FollowUpMark {
  prfId: number;
  cancelledAt: string | null;
  cancelledBy: string | null;
}

const NOTE_MIN = 5;
const NOTE_MAX = 1000;

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

const SNOOZE_KEY = "pomon-followup-snoozed"; // sessionStorage: "Remind me later" (until the next login)
const DISMISS_KEY = "pomon-followup-dismissed"; // localStorage: "Don't show again today", per user

// Tabs opened from the modal carry this flag; a new tab has its own sessionStorage, so the snooze does not reach it.
const FROM_FLAG = "from=follow-up";

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local date

const read = (storage: () => Storage, key: string): string | null => {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
};

const write = (storage: () => Storage, key: string, value: string): void => {
  try {
    storage().setItem(key, value);
  } catch {
    /* storage unavailable: the modal simply shows again next time */
  }
};

const REASON_STYLE: Record<FollowUpReason["code"], string> = {
  approval_waiting: "bg-amber-100 text-amber-900 border-amber-200",
  past_required_date: "bg-red-100 text-red-900 border-red-200",
  requisition_approved_idle: "bg-blue-100 text-blue-900 border-blue-200",
};

const REASON_FILTERS: { code: FollowUpReason["code"]; label: string }[] = [
  { code: "approval_waiting", label: "Waiting approval" },
  { code: "past_required_date", label: "Past Required Date" },
  { code: "requisition_approved_idle", label: "Approved, no PO" },
];

type SortKey = "priority" | "longest" | "required" | "prf";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "priority", label: "Priority (approvals first)" },
  { key: "longest", label: "Longest delay first" },
  { key: "required", label: "Required Date, oldest first" },
  { key: "prf", label: "PRF No" },
];

const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

const sortItems = (list: FollowUpItem[], key: SortKey): FollowUpItem[] => {
  const out = [...list];
  if (key === "longest") return out.sort((a, b) => b.maxDays - a.maxDays);
  if (key === "required")
    return out.sort((a, b) => (a.requiredDate ?? "9999").localeCompare(b.requiredDate ?? "9999"));
  if (key === "prf") return out.sort((a, b) => a.prfNo.localeCompare(b.prfNo, undefined, { numeric: true }));
  return out; // the API already returns priority order
};

interface FollowUpData {
  items: FollowUpItem[];
  loading: boolean;
  reload: () => Promise<FollowUpItem[]>;
}

/** Loads GET /api/prfs/follow-up (rules plus the latest follow-up mark per PRF). */
export function useFollowUps(autoLoad = true): FollowUpData {
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/prfs/follow-up", { headers: authService.getAuthHeaders() });
      const result = await response.json();
      const list: FollowUpItem[] = response.ok && result.success ? result.data?.items ?? [] : [];
      setItems(list);
      return list;
    } catch {
      return []; /* the follow-up list is a convenience; never block the app */
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (autoLoad) void reload();
  }, [autoLoad, reload]);
  return { items, loading, reload };
}

const postJson = async (url: string, body: object) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...authService.getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.message || `Request failed (${response.status})`);
  return result.data;
};

/** Note dialog: marks a PRF as followed up; it leaves the active list for 3 days. */
function MarkFollowUpDialog({ item, onClose, onSaved }: { item: FollowUpItem | null; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();
  useEffect(() => setNote(""), [item]);
  const length = note.trim().length;
  const save = async () => {
    if (!item) return;
    setSaving(true);
    try {
      await postJson(`/api/prfs/${item.prfId}/follow-up-notes`, { note: note.trim() });
      toast({ title: `PRF ${item.prfNo} marked as followed up`, description: "Hidden from the list for 3 days." });
      onSaved();
      onClose();
    } catch (error) {
      toast({ title: "Could not save the follow-up", description: (error as Error).message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={!!item} onOpenChange={(next) => (!next && !saving ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Mark PRF {item?.prfNo} as followed up</DialogTitle>
          <DialogDescription>
            Write what you did (who you contacted, what they said). The PRF leaves the list for 3 days and shows again
            if it still needs follow-up. Everyone sees this note.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          rows={4}
          maxLength={NOTE_MAX}
          placeholder="e.g. Sent WhatsApp to Pak Zorro, he will approve tomorrow"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="text-right text-xs text-muted-foreground">
          {length < NOTE_MIN ? `At least ${NOTE_MIN} characters` : `${length}/${NOTE_MAX}`}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving || length < NOTE_MIN}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save follow-up
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** All follow-up notes of one PRF (newest first), with Undo for the active mark. */
function FollowUpHistoryDialog({ item, onClose, onChanged }: { item: FollowUpItem | null; onClose: () => void; onChanged: () => void }) {
  const [notes, setNotes] = useState<FollowUpNote[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const { toast } = useToast();
  const load = useCallback(async (prfId: number) => {
    setNotes(null);
    setError(null);
    try {
      const response = await fetch(`/api/prfs/${prfId}/follow-up-notes`, { headers: authService.getAuthHeaders() });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Failed to load");
      setNotes(result.data as FollowUpNote[]);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    if (item) void load(item.prfId);
  }, [item, load]);
  const undo = async (note: FollowUpNote) => {
    if (!item) return;
    setBusy(note.noteId);
    try {
      await postJson(`/api/prfs/${item.prfId}/follow-up-notes/${note.noteId}/cancel`, {});
      toast({ title: `Follow-up on PRF ${item.prfNo} undone` });
      onChanged();
      await load(item.prfId);
    } catch (e) {
      toast({ title: "Could not undo", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };
  const activeId = item?.followUp?.noteId;
  return (
    <Dialog open={!!item} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Follow-up history · PRF {item?.prfNo}</DialogTitle>
          <DialogDescription>{item?.title || "Newest first. Undone marks stay in the history."}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-2 overflow-y-auto">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!error && notes === null && <p className="text-sm text-muted-foreground">Loading…</p>}
          {notes?.length === 0 && <p className="text-sm text-muted-foreground">No follow-up yet.</p>}
          {notes?.map((n) => (
            <div key={n.noteId} className={`rounded-md border p-3 text-sm ${n.cancelledAt ? "opacity-60" : ""}`}>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{n.by || "Unknown user"}</span>
                <span>{formatDateTime(n.at)}</span>
                {n.cancelledAt ? (
                  <Badge variant="outline" className="font-normal">
                    Undone {formatDateTime(n.cancelledAt)}
                    {n.cancelledBy ? ` by ${n.cancelledBy}` : ""}
                  </Badge>
                ) : (
                  n.noteId === activeId &&
                  new Date(n.hiddenUntil) > new Date() && (
                    <Badge variant="outline" className="border-green-200 bg-green-50 font-normal text-green-900">
                      Hidden until {formatDateTime(n.hiddenUntil)}
                    </Badge>
                  )
                )}
                {!n.cancelledAt && n.noteId === activeId && (
                  <Button size="sm" variant="ghost" className="ml-auto h-7" disabled={busy !== null} onClick={() => undo(n)}>
                    {busy === n.noteId ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1 h-3.5 w-3.5" />}
                    Undo
                  </Button>
                )}
              </div>
              <p className={`mt-1 whitespace-pre-wrap ${n.cancelledAt ? "line-through" : ""}`}>{n.note}</p>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type View = "active" | "followed";

interface FollowUpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: FollowUpData;
  footer: ReactNode;
}

/** The follow-up list: active PRFs to chase, and PRFs already followed up (hidden for 3 days). */
export function FollowUpDialog({ open, onOpenChange, data, footer }: FollowUpDialogProps) {
  const { items, loading, reload } = data;
  const [view, setView] = useState<View>("active");
  const [reason, setReason] = useState<FollowUpReason["code"] | "all">("all");
  const [buyer, setBuyer] = useState("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("priority");
  const [marking, setMarking] = useState<FollowUpItem | null>(null);
  const [history, setHistory] = useState<FollowUpItem | null>(null);
  const refresh = () => void reload();

  // Opens in a new tab so the list stays here for the next PRF.
  const openPrf = (prfNo: string) => {
    window.open(`/prf?search=${encodeURIComponent(prfNo)}&${FROM_FLAG}`, "_blank", "noopener,noreferrer");
  };

  const active = useMemo(() => items.filter((i) => !i.hidden), [items]);
  const followed = useMemo(() => items.filter((i) => i.hidden), [items]);
  const scope = view === "active" ? active : followed;

  const countBy = (code: FollowUpReason["code"]) => scope.filter((i) => i.reasons.some((r) => r.code === code)).length;
  const waiting = active.filter((i) => i.reasons.some((r) => r.code === "approval_waiting")).length;
  const buyers = useMemo(
    () => [...new Set(items.map((i) => i.allocatedBuyer).filter((b): b is string => !!b))].sort(),
    [items]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = scope.filter((i) => {
      if (reason !== "all" && !i.reasons.some((r) => r.code === reason)) return false;
      if (buyer === "none" ? !!i.allocatedBuyer : buyer !== "all" && i.allocatedBuyer !== buyer) return false;
      if (!q) return true;
      return [i.prfNo, i.title, i.status, i.allocatedBuyer, i.followUp?.note, i.followUp?.by, ...i.nextActionBy]
        .some((v) => (v ?? "").toLowerCase().includes(q));
    });
    return sortItems(filtered, sort);
  }, [scope, reason, buyer, query, sort]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-7xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-600" />
            Need Follow-up ({active.length} PRF{active.length === 1 ? "" : "s"})
            {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </DialogTitle>
          <DialogDescription>
            {waiting} waiting for an approver for more than 3 days. Data from the latest Pronto sync. A PRF marked as
            followed up leaves this list for 3 days.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 border-b pb-2">
          <Button size="sm" variant={view === "active" ? "secondary" : "ghost"} onClick={() => { setView("active"); setReason("all"); }}>
            To follow up ({active.length})
          </Button>
          <Button size="sm" variant={view === "followed" ? "secondary" : "ghost"} onClick={() => { setView("followed"); setReason("all"); }}>
            <CheckCircle2 className="mr-1 h-4 w-4 text-green-600" />
            Followed up ({followed.length})
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={reason === "all" ? "default" : "outline"} onClick={() => setReason("all")}>
            All ({scope.length})
          </Button>
          {REASON_FILTERS.map((f) => {
            const n = countBy(f.code);
            if (n === 0) return null;
            return (
              <Button key={f.code} size="sm" variant={reason === f.code ? "default" : "outline"} onClick={() => setReason(f.code)}>
                {f.label} ({n})
              </Button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="h-9 w-full sm:w-64"
            placeholder="Search PRF, title, approver, buyer, note"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select aria-label="Buyer" className={SELECT_CLASS} value={buyer} onChange={(e) => setBuyer(e.target.value)}>
            <option value="all">All buyers</option>
            {buyers.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
            <option value="none">No buyer</option>
          </select>
          <select aria-label="Sort" className={SELECT_CLASS} value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            {SORTS.map((o) => (
              <option key={o.key} value={o.key}>
                Sort: {o.label}
              </option>
            ))}
          </select>
          <span className="ml-auto text-xs text-muted-foreground">
            Showing {visible.length} of {scope.length}
          </span>
        </div>
        <div className="max-h-[55vh] overflow-y-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                <th className="px-3 py-2 font-medium">PRF</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Next Action By</th>
                <th className="px-3 py-2 font-medium">Buyer</th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">Required Date</th>
                <th className="px-3 py-2 font-medium">{view === "active" ? "Why" : "Follow-up"}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                    {view === "followed" && followed.length === 0
                      ? "No PRF is marked as followed up right now."
                      : "No PRF matches these filters."}
                  </td>
                </tr>
              )}
              {visible.map((i) => (
                <tr key={i.prfId} className="border-t align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium">{i.prfNo}</div>
                    <div className="max-w-[220px] truncate text-xs text-muted-foreground" title={i.title ?? ""}>
                      {i.title || "-"}
                    </div>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{i.status || "-"}</td>
                  <td className="px-3 py-2">{i.nextActionBy.length ? i.nextActionBy.join(", ") : "-"}</td>
                  <td className="px-3 py-2">{i.allocatedBuyer || "-"}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {i.requiredAsap ? (i.requiredDate ? `ASAP · ${i.requiredDate}` : "ASAP") : i.requiredDate ?? "-"}
                  </td>
                  <td className="px-3 py-2">
                    {view === "followed" && i.followUp ? (
                      <div className="max-w-[320px] space-y-1">
                        <div className="text-xs text-muted-foreground">
                          {i.followUp.by || "Unknown user"} · {formatDateTime(i.followUp.at)} · shows again{" "}
                          {formatDateTime(i.followUp.hiddenUntil)}
                        </div>
                        <p className="line-clamp-3 whitespace-pre-wrap" title={i.followUp.note}>
                          {i.followUp.note}
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {i.reasons.map((r) => (
                          <Badge key={r.code} variant="outline" className={`w-fit max-w-[300px] font-normal ${REASON_STYLE[r.code]}`}>
                            {r.label}
                          </Badge>
                        ))}
                        {i.followUp && (
                          <span className="max-w-[260px] truncate text-xs text-muted-foreground" title={i.followUp.note}>
                            Last follow-up {formatDateTime(i.followUp.at)}: {i.followUp.note}
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="flex justify-end gap-1">
                      {view === "active" && (
                        <Button size="sm" onClick={() => setMarking(i)} title="Mark as followed up with a note">
                          <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                          Followed up
                        </Button>
                      )}
                      {i.followUp && (
                        <Button size="sm" variant="ghost" onClick={() => setHistory(i)} title="Follow-up history">
                          <History className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => openPrf(i.prfNo)} title="Open in a new tab">
                        Open
                        <ExternalLink className="ml-1 h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">{footer}</DialogFooter>
        <MarkFollowUpDialog item={marking} onClose={() => setMarking(null)} onSaved={refresh} />
        <FollowUpHistoryDialog item={history} onClose={() => setHistory(null)} onChanged={refresh} />
      </DialogContent>
    </Dialog>
  );
}

/** After login, opens the follow-up list once when there is something to chase (rules: GET /api/prfs/follow-up). */
export function FollowUpModal() {
  const [open, setOpen] = useState(false);
  const data = useFollowUps(false);
  const { reload } = data;
  const user = authService.getCurrentUser();
  const dismissKey = `${DISMISS_KEY}:${user?.id ?? "anon"}`;

  useEffect(() => {
    if (window.location.search.includes(FROM_FLAG)) {
      write(() => sessionStorage, SNOOZE_KEY, "1");
      return;
    }
    if (read(() => sessionStorage, SNOOZE_KEY) === "1") return;
    if (read(() => localStorage, dismissKey) === today()) return;
    let cancelled = false;
    void reload().then((list) => {
      if (!cancelled && list.some((i) => !i.hidden)) setOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [dismissKey, reload]);

  const snooze = () => {
    write(() => sessionStorage, SNOOZE_KEY, "1");
    setOpen(false);
  };

  const dismissToday = () => {
    write(() => localStorage, dismissKey, today());
    setOpen(false);
  };

  return (
    <FollowUpDialog
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : snooze())}
      data={data}
      footer={
        <>
          <Button variant="ghost" onClick={dismissToday}>
            Don't show again today
          </Button>
          <Button onClick={snooze}>Remind me later</Button>
        </>
      }
    />
  );
}

/** "Need Follow-up (n)" button (PRF Monitoring): opens the same list at any time. */
export function FollowUpButton() {
  const [open, setOpen] = useState(false);
  const data = useFollowUps(true);
  const activeCount = data.items.filter((i) => !i.hidden).length;
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true);
          void data.reload();
        }}
        title="PRFs that need follow-up"
      >
        <AlertTriangle className="mr-2 h-4 w-4 text-amber-600" />
        Need Follow-up{data.items.length > 0 || !data.loading ? ` (${activeCount})` : ""}
      </Button>
      <FollowUpDialog
        open={open}
        onOpenChange={setOpen}
        data={data}
        footer={
          <Button variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
        }
      />
    </>
  );
}
