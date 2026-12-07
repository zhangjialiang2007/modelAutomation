"""Task status timeline for img2thingjs preview HUD."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

SCHEMA = "img2thingjs.task-status.v1"
STATUS_NAME = "task-status.json"

PASS_LABELS: dict[str, str] = {
    "blockout": "体块",
    "structural-pass": "结构",
    "form-refinement": "造型",
    "material-pass": "材质",
    "surface-pass": "表面",
    "lighting-pass": "光照",
    "interaction-pass": "交互",
    "optimization-pass": "优化",
    "complete": "完成",
}

VALID_STATES = frozenset(
    {
        "building",
        "built",
        "modifying",
        "camera_aligning",
        "reviewing",
        "review_failed",
        "review_passed",
    }
)

STATE_LABELS: dict[str, str] = {
    "building": "建模中",
    "built": "完成",
    "modifying": "修改中",
    "camera_aligning": "相机对齐中",
    "reviewing": "评审中",
    "review_failed": "评审不通过",
    "review_passed": "评审通过",
}


def pass_label(pass_id: str) -> str:
    return PASS_LABELS.get(pass_id, pass_id)


def default_label(*, state: str, pass_id: str, round_num: int) -> str:
    pl = pass_label(pass_id)
    if state == "camera_aligning":
        return f"第{round_num}轮相机对齐中 · EXT冻结"
    if state in ("reviewing", "review_failed", "review_passed"):
        return STATE_LABELS[state]
    prefix = f"第{round_num}轮{pl}"
    if state == "building":
        return f"{prefix}建模中"
    if state == "modifying":
        return f"{prefix}修改中"
    if state == "built":
        return f"{prefix}完成"
    return STATE_LABELS.get(state, state)


def empty_status(case_name: str) -> dict[str, Any]:
    return {
        "schema": SCHEMA,
        "caseName": case_name,
        "updatedAt": None,
        "current": None,
        "timeline": [],
        "messages": [],
    }


def status_path(workspace: Path) -> Path:
    return workspace.expanduser().resolve() / STATUS_NAME


def load_status(workspace: Path) -> dict[str, Any]:
    path = status_path(workspace)
    if not path.exists():
        return empty_status(workspace.expanduser().resolve().name)
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"task status is not an object: {path}")
    data.setdefault("schema", SCHEMA)
    data.setdefault("caseName", workspace.expanduser().resolve().name)
    data.setdefault("timeline", [])
    data.setdefault("messages", [])
    return data


def append_message(
    data: dict[str, Any],
    *,
    body: str,
    kind: str = "note",
    title: str | None = None,
) -> dict[str, Any]:
    """Append a scrollable agent message for the preview HUD.

    kinds: diagnosis | action | note
    """
    text = (body or "").strip()
    if not text:
        raise ValueError("message body is empty")
    k = (kind or "note").strip().lower()
    if k not in ("diagnosis", "action", "note"):
        k = "note"
    msg: dict[str, Any] = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "kind": k,
        "body": text,
    }
    if title:
        msg["title"] = title.strip()
    messages = data.setdefault("messages", [])
    messages.append(msg)
    # Keep preview responsive — last 80 messages
    if len(messages) > 80:
        del messages[:-80]
    data["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    return data


def write_agent_message(
    *,
    workspace: Path,
    body: str,
    kind: str = "note",
    title: str | None = None,
) -> dict[str, Any]:
    ws = workspace.expanduser().resolve()
    data = load_status(ws)
    append_message(data, body=body, kind=kind, title=title)
    data["caseName"] = ws.name
    path = status_path(ws)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return data


def append_event(
    data: dict[str, Any],
    *,
    state: str,
    pass_id: str,
    round_num: int,
    label: str | None = None,
    score: float | None = None,
    note: str | None = None,
    dedupe: bool = True,
) -> dict[str, Any]:
    if state not in VALID_STATES:
        raise ValueError(f"invalid state {state!r}; expected one of {sorted(VALID_STATES)}")

    text = label or default_label(state=state, pass_id=pass_id, round_num=round_num)
    event: dict[str, Any] = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "state": state,
        "passId": pass_id,
        "round": round_num,
        "label": text,
    }
    if score is not None:
        event["score"] = round(float(score), 3)
    if note:
        event["note"] = note

    timeline = data.setdefault("timeline", [])
    if dedupe and timeline:
        prev = timeline[-1]
        if (
            prev.get("state") == event["state"]
            and prev.get("passId") == event["passId"]
            and prev.get("round") == event["round"]
            and prev.get("label") == event["label"]
        ):
            data["current"] = {**event}
            return data

    timeline.append(event)
    data["current"] = {**event}
    return data


def write_task_status(
    *,
    workspace: Path,
    state: str,
    pass_id: str | None = None,
    round_num: int | None = None,
    label: str | None = None,
    score: float | None = None,
    note: str | None = None,
    dedupe: bool = True,
) -> dict[str, Any]:
    ws = workspace.expanduser().resolve()
    data = load_status(ws)

    cur = data.get("current") if isinstance(data.get("current"), dict) else None
    pid = pass_id or (cur.get("passId") if cur else "blockout")
    rnd = round_num
    if rnd is None:
        rnd = int(cur.get("round") or 1) if cur else 1

    append_event(
        data,
        state=state,
        pass_id=str(pid),
        round_num=int(rnd),
        label=label,
        score=score,
        note=note,
        dedupe=dedupe,
    )
    data["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    data["caseName"] = ws.name
    path = status_path(ws)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return data


def infer_round_from_ledger(workspace: Path, pass_id: str) -> int:
    ledger_file = workspace / "reviews" / "iterations.json"
    if not ledger_file.exists():
        return 1
    try:
        ledger = json.loads(ledger_file.read_text(encoding="utf-8"))
    except Exception:
        return 1
    series = ledger.get("series", {}).get(pass_id, {})
    versions = series.get("versions") or []
    return max(1, len(versions) + 1)


def sync_from_qc(
    *,
    workspace: Path,
    pass_id: str,
    verdict: str,
    action: str,
    score: float | None,
    ledger_accepted: bool | None,
    red_box: str | None = None,
) -> dict[str, Any] | None:
    """Update task status after a QC report is written.

    Ledger ``accepted`` only means the score version was kept — **not** human
    likeness OK. Preview HUD ``评审通过`` requires verdict PASS (and red-box ok
    when provided). HOLD / pending / FAIL must not read as 评审通过.
    """
    rb = (red_box or "").strip().lower()

    if ledger_accepted is False or action == "revert" or verdict == "FAIL" or rb == "fail":
        return write_task_status(
            workspace=workspace,
            state="review_failed",
            pass_id=pass_id,
            score=score,
        )

    # Human red-box still open, or QC HOLD → not passed (even if ledger kept the file)
    if verdict == "HOLD" or rb == "pending" or action == "request-input":
        return write_task_status(
            workspace=workspace,
            state="reviewing",
            pass_id=pass_id,
            score=score,
            label="待人眼红框" if rb == "pending" else "评审中",
        )

    if verdict == "PASS" and (rb in ("", "ok") or rb is None):
        return write_task_status(
            workspace=workspace,
            state="review_passed",
            pass_id=pass_id,
            score=score,
        )

    # Ledger kept a refine version under non-PASS → stay reviewing / do not claim 通过
    if ledger_accepted is True:
        return write_task_status(
            workspace=workspace,
            state="reviewing",
            pass_id=pass_id,
            score=score,
            label="已记分·待确认",
        )
    return None
