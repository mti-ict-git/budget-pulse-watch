"""Pure parsers for Pronto PO M094 (Approve/Review Requisitions) screens.

No Playwright here, so the logic can be unit-tested offline against captured screen data.
Screens these parsers read (seen on Pronto Xi 2026-11-26, account itmt):
- Immediate Action Req'd list. Headers include Order No, Supplier, Whse, Due, User, Cost Category,
  Req Total, Currency, Local Value, Auth, Group, Type, Action, Buyer, Stock Group, Priority.
  Pronto shortens some headers when columns are narrow (e.g. "Order ...", "C...", "Au..."), so
  headers are matched by prefix.
- Next Action By card: Name, User, Hierarchy. "Requisition:" card field holds the order number.
- Approval Status card: Approval User, Date Time, Status, Comment (parsed by pronto_po_parse).
"""

import re
from typing import Dict, List, Optional, Sequence, Tuple

from pronto_po_parse import parse_number, parse_pronto_datetime

# (output key, accepted header names; the first one is the full Pronto header)
_QUEUE_COLUMNS = [
    ("orderNo", ["Order No"]),
    ("supplier", ["Supplier"]),
    ("warehouse", ["Whse"]),
    ("due", ["Due"]),
    ("requestUser", ["User"]),
    ("costCategory", ["Cost Category"]),
    ("reqTotal", ["Req Total"]),
    ("currency", ["Currency"]),
    ("localValue", ["Local Value"]),
    ("auth", ["Auth"]),
    ("group", ["Group"]),
    ("action", ["Action"]),
    ("buyer", ["Buyer"]),
    ("stockGroup", ["Stock Group"]),
    ("priority", ["Priority"]),
]


def _clean(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (value or "").replace("\xa0", " ")).strip()


def _header_candidates(header: str) -> List[str]:
    """Output keys a (possibly shortened) Pronto header can stand for; an exact name wins."""
    h = _clean(header)
    if not h:
        return []
    shortened = h.endswith("...") or h.endswith("…")
    stem = re.sub(r"(\.\.\.|…)$", "", h).strip().lower()
    exact = [key for key, names in _QUEUE_COLUMNS if any(stem == n.lower() for n in names)]
    if exact or not shortened or not stem:
        return exact
    return [key for key, names in _QUEUE_COLUMNS if any(n.lower().startswith(stem) for n in names)]


def _resolve_headers(headers: Sequence[str]) -> List[Optional[str]]:
    """Exact headers are mapped first; a shortened header (e.g. "C..." after "Cost Category")
    then takes the first column it can stand for that is still free."""
    candidates = [_header_candidates(h) for h in headers]
    keys: List[Optional[str]] = [None] * len(headers)
    used = set()
    for i, h in enumerate(headers):
        if candidates[i] and not re.search(r"(\.\.\.|…)$", _clean(h)) and candidates[i][0] not in used:
            keys[i] = candidates[i][0]
            used.add(keys[i])
    for i, h in enumerate(headers):
        if keys[i] is None:
            free = [k for k in candidates[i] if k not in used]
            if free:
                keys[i] = free[0]
                used.add(free[0])
    return keys


def parse_queue_rows(headers: Sequence[str], rows: Sequence[Sequence[str]]) -> List[Dict[str, object]]:
    """Immediate Action list rows -> queue entries. Rows without a numeric order number are skipped."""
    keys = _resolve_headers(headers)
    out: List[Dict[str, object]] = []
    seen = set()
    for row in rows:
        rec: Dict[str, object] = {}
        for i, raw in enumerate(row):
            key = keys[i] if i < len(keys) else None
            if key:
                rec[key] = _clean(raw)
        order_no = str(rec.get("orderNo") or "")
        if not order_no.isdigit() or order_no in seen:
            continue
        seen.add(order_no)
        for key in ("reqTotal", "localValue"):
            rec[key] = parse_number(str(rec.get(key) or "")) if rec.get(key) else None
        rec["dueDate"] = (parse_pronto_datetime(str(rec.get("due") or "")) or "")[:10] or None
        out.append(rec)
    return out


def parse_next_action_rows(headers: Sequence[str], rows: Sequence[Sequence[str]]) -> List[Dict[str, str]]:
    """Next Action By rows -> [{name, user, hierarchy}], empty rows skipped, duplicates removed."""
    idx = {_clean(h).lower(): i for i, h in enumerate(headers)}

    def cell(row: Sequence[str], name: str) -> str:
        i = idx.get(name)
        return _clean(row[i]) if i is not None and i < len(row) else ""

    out: List[Dict[str, str]] = []
    seen = set()
    for row in rows:
        entry = {"name": cell(row, "name"), "user": cell(row, "user"), "hierarchy": cell(row, "hierarchy")}
        if not (entry["name"] or entry["user"]):
            continue
        key = (entry["name"], entry["user"], entry["hierarchy"])
        if key in seen:
            continue
        seen.add(key)
        out.append(entry)
    return out


def card_value(fields: Dict[str, str], label: str) -> str:
    """Value of a card field by label, ignoring case and a trailing dot or colon."""
    want = label.strip().rstrip(":.").lower()
    for k, v in fields.items():
        if k.strip().rstrip(":.").lower() == want:
            return _clean(v)
    return ""


def label_value(fields: Sequence[Tuple[str, str, str]], label: str) -> str:
    """Value right of a bold "Label:" card field in the same row, for read-only labels that have
    no "sunken" class (e.g. PRAS User Information on PO M094: "User:" at x:5 then "itmt" at x:11)."""
    want = label.strip().rstrip(":").lower()
    parsed = []
    for name_attr, cls, text in fields:
        m = re.search(r"x:(\d+)\s*,\s*y:(\d+)", name_attr or "")
        if m:
            parsed.append((int(m.group(2)), int(m.group(1)), _clean(text)))
    for y, x, text in parsed:
        if text.endswith(":") and text.rstrip(":").strip().lower() == want:
            right = sorted((x2, t) for y2, x2, t in parsed if y2 == y and x2 > x)
            if right and not right[0][1].endswith(":"):
                return right[0][1]
    return ""


# --- Acknowledge guards (Phase 30) ---------------------------------------------------------------
# A stage of the approval workflow starts with these Approval Status entries; an acknowledge
# before the latest of them belongs to an earlier stage.
_STAGE_START = {"new order", "re-approved"}


def _dated(approvals: Sequence[Dict[str, object]]) -> List[Dict[str, object]]:
    rows = [a for a in approvals if a.get("action_at")]
    return sorted(rows, key=lambda a: (str(a.get("action_at")), int(a.get("line_no") or 0)))


def it_display_name(next_action_by: Sequence[Dict[str, str]], pronto_user: str) -> str:
    """Name Pronto uses for the queue account in Approval Status (e.g. "MTI IT" for itmt)."""
    for e in next_action_by:
        if (e.get("user") or "").lower() == (pronto_user or "").lower():
            return e.get("name") or ""
    return ""


def _base_blocker(
    approvals: Sequence[Dict[str, object]], next_action_by: Sequence[Dict[str, str]], pronto_user: str
) -> Optional[str]:
    name = it_display_name(next_action_by, pronto_user)
    if not name:
        return f"Next Action By does not list {pronto_user or 'the IT account'}"
    dated = _dated(approvals)
    if dated and "reject" in str(dated[-1].get("status") or "").lower():
        latest = dated[-1]
        return f"the latest action is {latest.get('status')} by {latest.get('approval_user')}"
    return None


def acknowledge_blocker(
    approvals: Sequence[Dict[str, object]], next_action_by: Sequence[Dict[str, str]], pronto_user: str
) -> Optional[str]:
    """Why an acknowledge must not be done now, or None when it may.

    - Next Action By must list the queue account (fresh read, not the stored snapshot).
    - The latest dated Approval Status entry must not be a rejection.
    - The account's own acknowledge must not be the last thing that happened in the current stage
      (after the latest "New Order" or "Re-Approved"): a retry or a double click never acknowledges
      twice. When someone else acted after it (e.g. 56047: MTI IT acknowledged, then Zorro Zhao
      acknowledged and the requisition came back to MTI IT), a new acknowledge is expected.
    """
    blocker = _base_blocker(approvals, next_action_by, pronto_user)
    if blocker:
        return blocker
    name = it_display_name(next_action_by, pronto_user)
    dated = _dated(approvals)
    start = 0
    for i, a in enumerate(dated):
        if str(a.get("status") or "").strip().lower() in _STAGE_START:
            start = i
    stage = dated[start:]
    last_own = None
    for i, a in enumerate(stage):
        if a.get("approval_user") == name and "acknowledge" in str(a.get("status") or "").lower():
            last_own = i
    if last_own is not None and not any(a.get("approval_user") != name for a in stage[last_own + 1 :]):
        a = stage[last_own]
        return f"{name} already acknowledged at {a.get('action_at_raw') or a.get('action_at')} and nobody acted after that"
    return None


def reject_blocker(
    approvals: Sequence[Dict[str, object]], next_action_by: Sequence[Dict[str, str]], pronto_user: str
) -> Optional[str]:
    """Why a "Reject for approval" must not be done now, or None when it may: Next Action By must
    list the queue account and the latest action must not already be a rejection."""
    return _base_blocker(approvals, next_action_by, pronto_user)


def new_entry(
    before: Sequence[Dict[str, object]], after: Sequence[Dict[str, object]], it_name: str, word: str
) -> Optional[Dict[str, object]]:
    """The entry by `it_name` whose status contains `word` and that is newer than everything in
    `before`, if any."""
    dated_before = _dated(before)
    floor = str(dated_before[-1].get("action_at")) if dated_before else ""
    for a in reversed(_dated(after)):
        if (
            a.get("approval_user") == it_name
            and word in str(a.get("status") or "").lower()
            and str(a.get("action_at")) > floor
        ):
            return a
    return None


def new_acknowledge(
    before: Sequence[Dict[str, object]], after: Sequence[Dict[str, object]], it_name: str
) -> Optional[Dict[str, object]]:
    """The acknowledge entry by `it_name` that is newer than everything in `before`, if any."""
    return new_entry(before, after, it_name, "acknowledge")
