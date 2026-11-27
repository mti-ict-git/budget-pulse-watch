import os
import random
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Deque, List, Optional, Tuple

import requests


@dataclass(frozen=True)
class Step:
    name: str
    args: List[str]
    enabled: bool
    script: str = "prf_pronto_sync.py"


@dataclass(frozen=True)
class SyncConfig:
    enabled: bool
    header_enabled: bool
    items_enabled: bool
    replace_item: bool
    add_missing_item: bool
    sync_item_description: bool
    budget_year: int
    interval_minutes: int
    apply: bool
    max_prfs: Optional[int]
    limit: int
    log_every: int
    headless: bool
    capture_screenshots: bool
    write_per_po_json: bool


def _parse_bool(raw: Optional[str], default: bool) -> bool:
    if raw is None:
        return default
    v = raw.strip().lower()
    if v in {"1", "true", "yes", "y", "on"}:
        return True
    if v in {"0", "false", "no", "n", "off"}:
        return False
    return default


def _parse_int(raw: Optional[str], default: int) -> int:
    if raw is None:
        return default
    s = raw.strip()
    if not s:
        return default
    try:
        return int(s)
    except ValueError:
        return default


def _sleep_seconds(seconds: int, *, stop_flag: List[bool]) -> None:
    remaining = max(0, int(seconds))
    while remaining > 0 and not stop_flag[0]:
        step = 5 if remaining > 5 else remaining
        time.sleep(step)
        remaining -= step


def _load_env_file(path: str, *, override: bool) -> None:
    if not path:
        return
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = f.read().splitlines()
    except OSError:
        return

    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        key = k.strip()
        value = v.strip()
        if not key:
            continue
        if not override and key in os.environ:
            continue
        if len(value) >= 2 and ((value[0] == value[-1] == "'") or (value[0] == value[-1] == '"')):
            value = value[1:-1]
        os.environ[key] = value


def _resolve_default_env_file() -> str:
    explicit = str(os.getenv("PRONTO_ENV_FILE") or "").strip()
    if explicit:
        return explicit
    if os.path.isfile("/app/.env"):
        return "/app/.env"
    if os.path.isfile("/app/backend/.env"):
        return "/app/backend/.env"
    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.abspath(os.path.join(here, "..", ".."))
    candidate = os.path.join(repo_root, "backend", ".env")
    if os.path.isfile(candidate):
        return candidate
    return ""


def _resolve_scripts_dir() -> str:
    explicit = str(os.getenv("PRONTO_SYNC_SCRIPTS_DIR") or "").strip()
    if explicit:
        return explicit
    if os.path.isdir("/app/scripts"):
        return "/app/scripts"
    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.abspath(os.path.join(here, "..", ".."))
    candidate = os.path.join(repo_root, "backend", "scripts")
    if os.path.isdir(candidate):
        return candidate
    return "/app/scripts"


# Exit code used when a step is killed for running past its time limit (as GNU timeout does).
STEP_TIMEOUT_EXIT_CODE = 124


@dataclass(frozen=True)
class StepResult:
    exit_code: int
    error: Optional[str]


def _error_from_output(lines: List[str]) -> Optional[str]:
    """The most useful line of a failed step's output: its last error line, else its last line."""
    meaningful = [line.strip() for line in lines if line.strip()]
    for line in reversed(meaningful):
        if "Error" in line or "error" in line or "failed" in line.lower():
            return line[:500]
    return meaningful[-1][:500] if meaningful else None


def _kill_process_group(proc: "subprocess.Popen[str]") -> None:
    """Stop the step and every process it started (the headless browser included)."""
    for sig, wait in ((signal.SIGTERM, 15), (signal.SIGKILL, 5)):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            return
        try:
            proc.wait(timeout=wait)
            return
        except subprocess.TimeoutExpired:
            continue


def _run_step(step: Step, *, timeout_seconds: int, stop_flag: List[bool]) -> StepResult:
    scripts_dir = _resolve_scripts_dir()
    script_path = os.path.join(scripts_dir, step.script)
    cmd = [sys.executable, script_path, *step.args]
    print(f"[pronto-sync] step={step.name} start timeout_seconds={timeout_seconds} cmd={' '.join(cmd)}", flush=True)
    t0 = time.monotonic()
    # Own process group, so a timeout or shutdown also ends the browser the step started.
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, start_new_session=True
    )
    tail: Deque[str] = deque(maxlen=40)

    def _pump() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            tail.append(line)
            sys.stdout.write(line)
            sys.stdout.flush()

    reader = threading.Thread(target=_pump, daemon=True)
    reader.start()
    timed_out = False
    while proc.poll() is None:
        if stop_flag[0]:
            _kill_process_group(proc)
            break
        if timeout_seconds > 0 and time.monotonic() - t0 > timeout_seconds:
            timed_out = True
            _kill_process_group(proc)
            break
        time.sleep(1)
    proc.wait()
    reader.join(timeout=10)
    dt = int((time.monotonic() - t0) * 1000)
    if timed_out:
        code = STEP_TIMEOUT_EXIT_CODE
        error = f"Step {step.name} was stopped after {timeout_seconds // 60} minutes (Pronto or the browser stopped responding)"
    else:
        code = int(proc.returncode)
        error = None if code == 0 else _error_from_output(list(tail))
    print(f"[pronto-sync] step={step.name} exit_code={code} duration_ms={dt}", flush=True)
    return StepResult(exit_code=code, error=None if code == 0 else f"{step.name}: {error or f'exit code {code}'}")


def _default_config_from_env() -> SyncConfig:
    now_year = time.gmtime().tm_year
    budget_year = _parse_int(os.getenv("PRONTO_SYNC_BUDGET_YEAR"), now_year)
    interval_minutes = _parse_int(os.getenv("PRONTO_SYNC_INTERVAL_MINUTES"), 60)
    limit = _parse_int(os.getenv("PRONTO_SYNC_LIMIT"), 1000)
    log_every = _parse_int(os.getenv("PRONTO_SYNC_LOG_EVERY"), 25)
    max_prfs_raw = os.getenv("PRONTO_SYNC_MAX_PRFS")
    max_prfs = _parse_int(max_prfs_raw, 0) if max_prfs_raw is not None else 0
    apply_changes = _parse_bool(os.getenv("PRONTO_SYNC_APPLY"), False)
    return SyncConfig(
        enabled=_parse_bool(os.getenv("PRONTO_SYNC_ENABLED_DEFAULT"), False),
        header_enabled=True,
        items_enabled=True,
        replace_item=_parse_bool(os.getenv("PRONTO_SYNC_REPLACE_ITEM"), False),
        add_missing_item=_parse_bool(os.getenv("PRONTO_SYNC_ADD_MISSING_ITEM"), False),
        sync_item_description=_parse_bool(os.getenv("PRONTO_SYNC_SYNC_ITEM_DESCRIPTION"), False),
        budget_year=budget_year,
        interval_minutes=interval_minutes if interval_minutes > 0 else 60,
        apply=apply_changes,
        max_prfs=max_prfs if max_prfs > 0 else None,
        limit=limit if limit > 0 else 1000,
        log_every=log_every if log_every > 0 else 25,
        headless=_parse_bool(os.getenv("PRONTO_HEADLESS"), True),
        capture_screenshots=_parse_bool(os.getenv("PRONTO_CAPTURE_SCREENSHOTS"), False),
        write_per_po_json=_parse_bool(os.getenv("PRONTO_WRITE_PER_PO_JSON"), False),
    )


def _coerce_int(value: object) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.strip().lstrip("-").isdigit():
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _coerce_bool(value: object) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        v = value.strip().lower()
        if v in {"1", "true", "yes", "y", "on"}:
            return True
        if v in {"0", "false", "no", "n", "off"}:
            return False
    return None


def _merge_config(payload: object, fallback: SyncConfig) -> SyncConfig:
    if not isinstance(payload, dict):
        return fallback

    enabled = _coerce_bool(payload.get("enabled")) if "enabled" in payload else None
    header_enabled = _coerce_bool(payload.get("headerEnabled")) if "headerEnabled" in payload else None
    items_enabled = _coerce_bool(payload.get("itemsEnabled")) if "itemsEnabled" in payload else None
    budget_year_raw = payload.get("budgetYear") if "budgetYear" in payload else None
    budget_year = _coerce_int(budget_year_raw) if budget_year_raw is not None else None
    interval_minutes = _coerce_int(payload.get("intervalMinutes")) if "intervalMinutes" in payload else None
    apply_changes = _coerce_bool(payload.get("apply")) if "apply" in payload else None
    max_prfs_raw = payload.get("maxPrfs") if "maxPrfs" in payload else None
    max_prfs = _coerce_int(max_prfs_raw) if max_prfs_raw is not None else None
    limit = _coerce_int(payload.get("limit")) if "limit" in payload else None
    log_every = _coerce_int(payload.get("logEvery")) if "logEvery" in payload else None
    headless = _coerce_bool(payload.get("headless")) if "headless" in payload else None
    capture_screenshots = _coerce_bool(payload.get("captureScreenshots")) if "captureScreenshots" in payload else None
    write_per_po_json = _coerce_bool(payload.get("writePerPoJson")) if "writePerPoJson" in payload else None
    replace_item = _coerce_bool(payload.get("replaceItem")) if "replaceItem" in payload else None
    add_missing_item = _coerce_bool(payload.get("addMissingItem")) if "addMissingItem" in payload else None
    sync_item_description = _coerce_bool(payload.get("syncItemDescription")) if "syncItemDescription" in payload else None

    out_budget_year = budget_year if isinstance(budget_year, int) and budget_year > 2000 else fallback.budget_year
    out_interval = interval_minutes if isinstance(interval_minutes, int) and interval_minutes > 0 else fallback.interval_minutes
    out_limit = limit if isinstance(limit, int) and limit > 0 else fallback.limit
    out_log_every = log_every if isinstance(log_every, int) and log_every > 0 else fallback.log_every
    out_max_prfs = max_prfs if isinstance(max_prfs, int) and max_prfs > 0 else None

    return SyncConfig(
        enabled=enabled if enabled is not None else fallback.enabled,
        header_enabled=header_enabled if header_enabled is not None else fallback.header_enabled,
        items_enabled=items_enabled if items_enabled is not None else fallback.items_enabled,
        replace_item=replace_item if replace_item is not None else fallback.replace_item,
        add_missing_item=add_missing_item if add_missing_item is not None else fallback.add_missing_item,
        sync_item_description=sync_item_description if sync_item_description is not None else fallback.sync_item_description,
        budget_year=out_budget_year,
        interval_minutes=out_interval,
        apply=apply_changes if apply_changes is not None else fallback.apply,
        max_prfs=out_max_prfs,
        limit=out_limit,
        log_every=out_log_every,
        headless=headless if headless is not None else fallback.headless,
        capture_screenshots=capture_screenshots if capture_screenshots is not None else fallback.capture_screenshots,
        write_per_po_json=write_per_po_json if write_per_po_json is not None else fallback.write_per_po_json,
    )


def _fetch_config(*, base_url: str, api_key: str, fallback: SyncConfig) -> Tuple[SyncConfig, Optional[dict], bool]:
    if not base_url or not api_key:
        return fallback, None, False
    url = base_url.rstrip("/") + "/api/settings/pronto-sync"
    headers = {"x-api-key": api_key, "accept": "application/json"}
    try:
        resp = requests.get(url, headers=headers, timeout=20)
        if resp.status_code != 200:
            return fallback, None, False
        payload = resp.json()
        merged = _merge_config(payload, fallback)
        if isinstance(payload, dict):
            return merged, payload, True
        return merged, None, True
    except Exception:
        return fallback, None, False


def _parse_iso_ms(value: object) -> Optional[int]:
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not s:
        return None
    try:
        iso = s.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def _extract_run_request_ms(payload: Optional[dict]) -> Optional[int]:
    if not payload:
        return None
    return _parse_iso_ms(payload.get("runNowRequestedAt"))


def _extract_run_request_prf_no(payload: Optional[dict]) -> Optional[str]:
    if not payload:
        return None
    raw = payload.get("runNowPrfNo")
    if isinstance(raw, str):
        s = raw.strip()
        return s if s else None
    return None


def _extract_run_request_prf_nos(payload: Optional[dict]) -> Optional[List[str]]:
    if not payload:
        return None
    raw = payload.get("runNowPrfNos")
    if not isinstance(raw, list):
        return None
    out: List[str] = []
    for v in raw:
        if not isinstance(v, str):
            continue
        s = v.strip()
        if s:
            out.append(s)
    return out if out else None


def _report_run_complete(
    *,
    base_url: str,
    api_key: str,
    exit_code: int,
    started_at: str,
    finished_at: str,
    error: Optional[str] = None,
    kind: str = "run-now",
) -> bool:
    """Record a finished run. kind "run-now" also clears the run-now request; "scheduled" does not."""
    if not base_url or not api_key:
        return False
    url = base_url.rstrip("/") + "/api/settings/pronto-sync/run-now/complete"
    headers = {"x-api-key": api_key, "accept": "application/json", "content-type": "application/json"}
    try:
        resp = requests.post(
            url,
            headers=headers,
            json={
                "exitCode": int(exit_code),
                "startedAt": started_at,
                "finishedAt": finished_at,
                "error": error,
                "kind": kind,
            },
            timeout=20,
        )
        return resp.status_code == 200
    except Exception:
        return False


def _build_steps(config: SyncConfig, *, run_now_prf_no: Optional[str]) -> List[Step]:
    base_args = ["--budget-year", str(config.budget_year)]
    if run_now_prf_no:
        base_args += ["--prfno", run_now_prf_no, "--max-prfs", "1"]
    elif config.max_prfs is not None and config.max_prfs > 0:
        base_args += ["--max-prfs", str(config.max_prfs)]
    if config.limit > 0:
        base_args += ["--limit", str(config.limit)]
    if config.log_every > 0:
        base_args += ["--log-every", str(config.log_every)]

    if config.apply:
        base_args.append("--apply")
    else:
        base_args.append("--dry-run")

    headless_arg = "--pronto-headless" if config.headless else "--no-pronto-headless"
    screenshots_arg = "--pronto-screenshots" if config.capture_screenshots else "--no-pronto-screenshots"
    per_po_arg = "--pronto-per-po-json" if config.write_per_po_json else "--no-pronto-per-po-json"

    header_args = [*base_args, headless_arg, screenshots_arg, per_po_arg]
    item_flags: List[str] = []
    if config.sync_item_description:
        item_flags.append("--sync-item-description")
    if config.replace_item:
        item_flags.append("--replace-item")
    elif config.add_missing_item:
        item_flags.append("--add-missing-item")

    items_args = ["--sync-prf-items", *base_args, headless_arg, screenshots_arg, per_po_arg, *item_flags]

    return [
        Step(name="header", args=header_args, enabled=config.header_enabled),
        Step(name="items", args=items_args, enabled=config.items_enabled),
    ]


def _queue_step(config: SyncConfig) -> Step:
    """Read the Pronto Immediate Action queue (PO M094); the script reports to POMON itself."""
    headless_arg = "--pronto-headless" if config.headless else "--no-pronto-headless"
    return Step(name="queue", args=[headless_arg], enabled=True, script="pronto_action_queue.py")


def _report_queue_failure(*, base_url: str, api_key: str, error: str) -> bool:
    """Record a failed queue read without touching the last good snapshot (rows: null)."""
    if not base_url or not api_key:
        return False
    url = base_url.rstrip("/") + "/api/pronto-queue/snapshot"
    try:
        resp = requests.post(
            url,
            headers={"x-api-key": api_key, "accept": "application/json", "content-type": "application/json"},
            json={
                "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
                "error": error[:900],
                "rows": None,
            },
            timeout=20,
        )
        return resp.status_code == 200
    except Exception:
        return False


def _claim_action(*, base_url: str, api_key: str) -> Optional[dict]:
    """Oldest pending acknowledge/reject request from POMON (marked running), or None."""
    if not base_url or not api_key:
        return None
    url = base_url.rstrip("/") + "/api/pronto-queue/actions/claim"
    try:
        resp = requests.post(url, headers={"x-api-key": api_key, "accept": "application/json"}, timeout=20)
        if resp.status_code != 200:
            return None
        data = resp.json().get("data")
        return data if isinstance(data, dict) and data.get("id") and data.get("orderNo") else None
    except Exception:
        return None


def _report_action_fallback(*, base_url: str, api_key: str, request_id: int, status: str, message: str) -> None:
    """Record an outcome when the script could not; POMON ignores it if the script already did."""
    url = base_url.rstrip("/") + f"/api/pronto-queue/actions/{request_id}/result"
    try:
        requests.post(
            url,
            headers={"x-api-key": api_key, "accept": "application/json", "content-type": "application/json"},
            json={"status": status, "message": message[:1000]},
            timeout=20,
        )
    except Exception:
        return


def _action_step(config: SyncConfig, order_no: str, request_id: int, action: str = "acknowledge", comment: str = "") -> Step:
    """Step for one Immediate Action request: "acknowledge" or "reject" (with the POMON reason)."""
    headless_arg = "--pronto-headless" if config.headless else "--no-pronto-headless"
    if action == "reject":
        args = [headless_arg, "--reject", order_no, "--comment", comment, "--request-id", str(request_id)]
    else:
        args = [headless_arg, "--acknowledge", order_no, "--request-id", str(request_id)]
    return Step(name=action, args=args, enabled=True, script="pronto_action_queue.py")


def _acknowledge_step(config: SyncConfig, order_no: str, request_id: int) -> Step:
    return _action_step(config, order_no, request_id, "acknowledge")


def _queue_next_wait(exit_code: int, interval_seconds: int, retry_seconds: int) -> int:
    """Seconds until the next queue read: the normal interval, or the shorter retry after a failure."""
    return interval_seconds if exit_code == 0 else min(retry_seconds, interval_seconds)


def main() -> int:
    stop_flag: List[bool] = [False]

    env_file = _resolve_default_env_file()
    env_override = _parse_bool(os.getenv("PRONTO_ENV_OVERRIDE"), False)
    if env_file:
        _load_env_file(env_file, override=env_override)

    def _handle(_sig: int, _frame) -> None:
        stop_flag[0] = True

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)

    run_once = _parse_bool(os.getenv("PRONTO_SYNC_RUN_ONCE"), False)

    jitter_seconds = max(0, _parse_int(os.getenv("PRONTO_SYNC_JITTER_SECONDS"), 30))
    initial_delay_seconds = max(0, _parse_int(os.getenv("PRONTO_SYNC_INITIAL_DELAY_SECONDS"), 5))

    enable_worker = _parse_bool(os.getenv("PRONTO_SYNC_ENABLED"), True)
    base_url = str(os.getenv("POMON_BASE_URL") or "").strip()
    api_key = str(os.getenv("POMON_API_KEY") or "").strip()
    env_fallback = _default_config_from_env()
    last_config: Optional[SyncConfig] = None

    if not enable_worker:
        print("[pronto-sync] disabled (PRONTO_SYNC_ENABLED=false)", flush=True)
        _sleep_seconds(365 * 24 * 3600, stop_flag=stop_flag)
        return 0

    if initial_delay_seconds:
        print(f"[pronto-sync] initial_delay_seconds={initial_delay_seconds}", flush=True)
        _sleep_seconds(initial_delay_seconds, stop_flag=stop_flag)

    loop = 0
    last_handled_request_ms: Optional[int] = None
    pending_report: Optional[Tuple[int, int, str, str, Optional[str]]] = None
    poll_seconds = max(5, _parse_int(os.getenv("PRONTO_SYNC_POLL_SECONDS"), 15))
    # A step that runs longer than this is treated as hung and stopped (default 90 minutes).
    step_timeout_seconds = max(0, _parse_int(os.getenv("PRONTO_SYNC_STEP_TIMEOUT_SECONDS"), 5400))
    # After a failed scheduled cycle, try again sooner than the normal interval, a few times.
    retry_seconds = max(60, _parse_int(os.getenv("PRONTO_SYNC_RETRY_MINUTES"), 30) * 60)
    max_retries = max(0, _parse_int(os.getenv("PRONTO_SYNC_MAX_RETRIES"), 3))
    failed_cycles = 0
    # The Immediate Action queue is read on its own, shorter schedule, between sync cycles.
    queue_enabled = _parse_bool(os.getenv("PRONTO_QUEUE_ENABLED"), True)
    queue_interval_seconds = max(300, _parse_int(os.getenv("PRONTO_QUEUE_INTERVAL_MINUTES"), 60) * 60)
    queue_timeout_seconds = max(60, _parse_int(os.getenv("PRONTO_QUEUE_TIMEOUT_SECONDS"), 900))
    # A failed read is tried again sooner than the normal interval.
    queue_retry_seconds = max(60, _parse_int(os.getenv("PRONTO_QUEUE_RETRY_MINUTES"), 10) * 60)
    last_queue_mono = 0.0
    next_queue_mono: Optional[float] = None

    def _maybe_run_queue(current: SyncConfig) -> None:
        nonlocal last_queue_mono, next_queue_mono
        if not queue_enabled or not current.enabled or stop_flag[0]:
            return
        now = time.monotonic()
        if next_queue_mono is not None and now < next_queue_mono:
            return
        last_queue_mono = now
        result = _run_step(_queue_step(current), timeout_seconds=queue_timeout_seconds, stop_flag=stop_flag)
        wait = _queue_next_wait(result.exit_code, queue_interval_seconds, queue_retry_seconds)
        next_queue_mono = last_queue_mono + wait
        print(f"[pronto-sync] queue_done exit_code={result.exit_code} next_in_seconds={wait}", flush=True)
        if result.exit_code == STEP_TIMEOUT_EXIT_CODE:
            # The script was killed before it could report; tell POMON so the page shows it.
            _report_queue_failure(base_url=base_url, api_key=api_key, error=result.error or "queue: timed out")

    def _maybe_run_actions(current: SyncConfig) -> None:
        """Run acknowledge and reject requests from the Immediate Action page, one at a time."""
        nonlocal next_queue_mono
        if not queue_enabled or not current.enabled:
            return
        for _ in range(10):
            if stop_flag[0]:
                return
            claimed = _claim_action(base_url=base_url, api_key=api_key)
            if not claimed:
                return
            request_id = int(claimed["id"])
            order_no = str(claimed["orderNo"])
            action = str(claimed.get("action") or "acknowledge")
            if action not in ("acknowledge", "reject"):
                _report_action_fallback(
                    base_url=base_url, api_key=api_key, request_id=request_id, status="failed",
                    message=f"Unknown action {action!r}; nothing was done.",
                )
                continue
            comment = str(claimed.get("comment") or "")
            print(f"[pronto-sync] action_claimed request_id={request_id} action={action} order_no={order_no}", flush=True)
            result = _run_step(
                _action_step(current, order_no, request_id, action, comment),
                timeout_seconds=queue_timeout_seconds,
                stop_flag=stop_flag,
            )
            if result.exit_code != 0:
                timed_out = result.exit_code == STEP_TIMEOUT_EXIT_CODE
                _report_action_fallback(
                    base_url=base_url,
                    api_key=api_key,
                    request_id=request_id,
                    status="unverified",
                    message=(
                        f"The {action} step was stopped after its time limit"
                        if timed_out
                        else f"The {action} step ended without a result ({result.error or 'no error text'})"
                    )
                    + f"; check {order_no} in Pronto.",
                )
            # The action run also refreshed the queue snapshot.
            next_queue_mono = time.monotonic() + queue_interval_seconds
            print(f"[pronto-sync] action_done request_id={request_id} action={action} exit_code={result.exit_code}", flush=True)

    while not stop_flag[0]:
        loop += 1
        fallback = last_config if last_config is not None else env_fallback
        config, payload, loaded = _fetch_config(base_url=base_url, api_key=api_key, fallback=fallback)
        last_config = config

        interval_seconds = max(60, int(config.interval_minutes) * 60)
        requested_ms = _extract_run_request_ms(payload)
        requested_now = requested_ms is not None and (last_handled_request_ms is None or requested_ms > last_handled_request_ms)
        if pending_report is not None and requested_ms is not None and requested_ms == pending_report[0]:
            requested_now = False
        requested_prf_no = _extract_run_request_prf_no(payload) if requested_now else None
        requested_prf_nos = _extract_run_request_prf_nos(payload) if requested_now else None
        print(
            f"[pronto-sync] cycle_start loop={loop} loaded_from_api={loaded} enabled={config.enabled} requested_now={requested_now} requested_prf_no={requested_prf_no} requested_prf_nos={len(requested_prf_nos) if requested_prf_nos else None} budget_year={config.budget_year} apply={config.apply} interval_seconds={interval_seconds}",
            flush=True,
        )

        if pending_report is not None:
            ok = _report_run_complete(
                base_url=base_url,
                api_key=api_key,
                exit_code=pending_report[1],
                started_at=pending_report[2],
                finished_at=pending_report[3],
                error=pending_report[4],
            )
            print(f"[pronto-sync] run_now_complete_retry reported={ok} exit_code={pending_report[1]}", flush=True)
            if ok:
                pending_report = None

        # Read the short Immediate Action queue before a long sync cycle when it is due, so a
        # restart or a 12-hour cycle does not hold it back for the length of the sync.
        if not requested_now:
            _maybe_run_actions(config)
            _maybe_run_queue(config)

        any_enabled = False
        worst_exit = 0
        errors: List[str] = []
        started_at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
        if requested_now and requested_prf_nos:
            for idx2, prf_no in enumerate(requested_prf_nos, start=1):
                if stop_flag[0]:
                    break
                steps = _build_steps(config, run_now_prf_no=prf_no)
                print(f"[pronto-sync] run_now_batch {idx2}/{len(requested_prf_nos)} prfNo={prf_no}", flush=True)
                for step in steps:
                    if stop_flag[0]:
                        break
                    if not step.enabled:
                        continue
                    any_enabled = True
                    result = _run_step(step, timeout_seconds=step_timeout_seconds, stop_flag=stop_flag)
                    if result.exit_code != 0:
                        worst_exit = result.exit_code
                        errors.append(f"PRF {prf_no} {result.error}")
        else:
            steps = _build_steps(config, run_now_prf_no=requested_prf_no)
            for step in steps:
                if stop_flag[0]:
                    break
                if not config.enabled and not requested_now:
                    break
                if not step.enabled:
                    continue
                any_enabled = True
                result = _run_step(step, timeout_seconds=step_timeout_seconds, stop_flag=stop_flag)
                if result.exit_code != 0:
                    worst_exit = result.exit_code
                    if result.error:
                        errors.append(result.error)
        finished_at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())

        if not any_enabled:
            print("[pronto-sync] no steps enabled; sleeping", flush=True)

        error_text = " | ".join(errors)[:1000] if errors else None
        if requested_now:
            last_handled_request_ms = requested_ms
            pending_report = (requested_ms if requested_ms is not None else 0, worst_exit, started_at, finished_at, error_text)
            ok = _report_run_complete(
                base_url=base_url,
                api_key=api_key,
                exit_code=worst_exit,
                started_at=started_at,
                finished_at=finished_at,
                error=error_text,
            )
            print(f"[pronto-sync] run_now_complete reported={ok} exit_code={worst_exit}", flush=True)
            if ok:
                pending_report = None

        elif any_enabled and not stop_flag[0]:
            ok = _report_run_complete(
                base_url=base_url,
                api_key=api_key,
                exit_code=worst_exit,
                started_at=started_at,
                finished_at=finished_at,
                error=error_text,
                kind="scheduled",
            )
            print(f"[pronto-sync] cycle_reported reported={ok} exit_code={worst_exit}", flush=True)

        if run_once:
            return worst_exit

        sleep_for = interval_seconds
        if any_enabled and not requested_now:
            failed_cycles = failed_cycles + 1 if worst_exit != 0 else 0
            if 0 < failed_cycles <= max_retries:
                sleep_for = min(interval_seconds, retry_seconds)
                print(f"[pronto-sync] retry_scheduled attempt={failed_cycles}/{max_retries} in_seconds={sleep_for}", flush=True)
        if jitter_seconds:
            sleep_for += random.randint(0, jitter_seconds)
        print(f"[pronto-sync] cycle_end loop={loop} sleep_seconds={sleep_for}", flush=True)
        remaining = int(sleep_for)
        while remaining > 0 and not stop_flag[0]:
            chunk = poll_seconds if remaining > poll_seconds else remaining
            _sleep_seconds(chunk, stop_flag=stop_flag)
            remaining -= chunk
            if stop_flag[0]:
                break
            if pending_report is not None:
                ok = _report_run_complete(
                    base_url=base_url,
                    api_key=api_key,
                    exit_code=pending_report[1],
                    started_at=pending_report[2],
                    finished_at=pending_report[3],
                    error=pending_report[4],
                )
                print(f"[pronto-sync] run_now_complete_retry reported={ok} exit_code={pending_report[1]}", flush=True)
                if ok:
                    pending_report = None
                    continue
            fallback2 = last_config if last_config is not None else env_fallback
            config2, payload2, loaded2 = _fetch_config(base_url=base_url, api_key=api_key, fallback=fallback2)
            last_config = config2
            requested2_ms = _extract_run_request_ms(payload2)
            requested2_now = requested2_ms is not None and (last_handled_request_ms is None or requested2_ms > last_handled_request_ms)
            if requested2_now:
                print(f"[pronto-sync] wake_for_run_now loaded_from_api={loaded2}", flush=True)
                break
            before = time.monotonic()
            _maybe_run_actions(config2)
            _maybe_run_queue(config2)
            # Time spent reading the queue counts toward the sleep before the next sync cycle.
            remaining -= int(time.monotonic() - before)

    print("[pronto-sync] stopped", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
