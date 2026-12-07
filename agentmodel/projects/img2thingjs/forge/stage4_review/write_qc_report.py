#!/usr/bin/env python3
"""Archive a per-pass quality-control report (self-check + gates).

Chat tables are not the archive. Every stage / refine that captures a comparison
sheet must write:

  workspace/<case>/reviews/qc-<passId>-<stamp>.md
  workspace/<case>/reviews/qc-<passId>-<stamp>.json
  workspace/<case>/reviews/qc-<passId>-latest.md   (copy of the newest)

Usage:
  python forge/stage4_review/write_qc_report.py \\
    --workspace workspace/<case> --pass-id blockout \\
    --run-gates --landmark-side +1 --red-box pending \\
    --verdict HOLD --fidelity 0.62 --ai-vision-score 0.62 \\
    --action request-input --checklist checklist.json \\
    --commit-iteration --knob camera
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from iteration_ledger import VALID_KNOBS, commit_iteration  # noqa: E402
from camera_lock_state import (  # noqa: E402
    check_ext_frozen,
    is_camera_unlocked,
    sync_pipeline_camera_locked,
    write_lock,
)
from task_status import sync_from_qc, write_task_status  # noqa: E402

VALID_VERDICTS = {"PASS", "HOLD", "FAIL"}
VALID_STATUS = {"pass", "fail", "hold", "na", "override"}
VALID_ACTIONS = {"continue", "refine-spec", "refine-code", "request-input", "stop", "revert"}


def _load_json(path: Path | None) -> Any:
    if path is None:
        return None
    return json.loads(path.expanduser().resolve().read_text(encoding="utf-8"))


def resolve_case(workspace: Path) -> dict[str, Path]:
    ws = workspace.expanduser().resolve()
    return {
        "workspace": ws,
        "reference": ws / "reference.png",
        "factory": ws / "src" / "createThingModel.js",
        "spec": ws / "object-sculpt-spec.json",
        "preview": ws / "preview.html",
        "exportGlb": ws / "src" / "exportGlb.js",
        "stageWatch": ws / "src" / "stageWatch.js",
        "reviews": ws / "reviews",
    }


def render_path(ws: Path, pass_id: str, explicit: Path | None) -> Path:
    if explicit:
        return explicit.expanduser().resolve()
    p = ws / "renders" / f"{pass_id}.png"
    if p.exists():
        return p
    return ws / "renders" / "blockout.png"


def cmp_path(ws: Path, pass_id: str, explicit: Path | None) -> Path:
    if explicit:
        return explicit.expanduser().resolve()
    p = ws / "renders" / f"cmp_{pass_id}.png"
    if p.exists():
        return p
    return ws / "renders" / "cmp_blockout.png"


def run_camera_gate(
    *,
    reference: Path,
    render: Path,
    factory: Path,
    landmark_side: int | None,
) -> dict[str, Any]:
    from check_camera_family import (  # noqa: WPS433
        analyze_side_family,
        compare,
        parse_factory_side,
    )

    ref = analyze_side_family(reference, mode="ref")
    ren = analyze_side_family(render, mode="render")
    if landmark_side in (-1, 1):
        ref = {
            **ref,
            "sidePred": landmark_side,
            "sideLabel": {1: "front-right", -1: "front-left"}[landmark_side],
            "landmarkOverride": True,
        }
    factory_side = parse_factory_side(factory)
    result = compare(ref, ren, factory_side=factory_side)
    result["reference"] = ref
    result["render"] = ren
    result["gate"] = "camera-family"
    return result


def run_proportion_gate(
    *,
    reference: Path,
    render: Path,
    factory: Path,
    spec: Path,
) -> dict[str, Any]:
    from check_proportion_contract import (  # noqa: WPS433
        compare,
        measure_screen_proportions,
        parse_contract_from_factory,
        parse_contract_from_spec,
        parse_factory_ext,
    )

    ref = measure_screen_proportions(reference, mode="ref")
    ren = measure_screen_proportions(render, mode="render")
    ext = parse_factory_ext(factory)
    contract = parse_contract_from_spec(spec) or parse_contract_from_factory(factory)
    result = compare(ref, ren, ext=ext, contract=contract, tol_front=0.20, tol_end=0.28, tol_annex=0.05)
    result["reference"] = ref
    result["render"] = ren
    result["gate"] = "proportion-contract"
    return result


def run_hygiene_gate(factory: Path) -> dict[str, Any]:
    from check_geometry_hygiene import analyze_factory_source  # noqa: WPS433

    source = factory.read_text(encoding="utf-8")
    result = analyze_factory_source(source, path=str(factory))
    result["gate"] = "geometry-hygiene"
    return result


def preview_contract(paths: dict[str, Path]) -> dict[str, Any]:
    preview = paths["preview"]
    text = preview.read_text(encoding="utf-8") if preview.exists() else ""
    checks = {
        "preview.html": preview.exists(),
        "exportGlb.js": paths["exportGlb"].exists(),
        "stageWatch.js": paths["stageWatch"].exists(),
        "导出 GLB": "导出 GLB" in text,
        "原图参考": "原图参考" in text,
        "reference.png": paths["reference"].exists(),
    }
    missing = [k for k, ok in checks.items() if not ok]
    return {"pass": not missing, "checks": checks, "missing": missing, "gate": "preview-contract"}


def normalize_checklist(raw: Any) -> list[dict[str, Any]]:
    if raw is None:
        return []
    if isinstance(raw, dict) and isinstance(raw.get("items"), list):
        raw = raw["items"]
    if not isinstance(raw, list):
        raise ValueError("checklist must be a list of {id,status,evidence,notes}")
    out: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        status = str(item.get("status") or "hold").strip().lower()
        aliases = {"ok": "pass", "pending": "hold", "yes": "pass", "no": "fail"}
        status = aliases.get(status, status)
        if status not in VALID_STATUS:
            status = "hold"
        out.append(
            {
                "id": str(item.get("id") or "unnamed"),
                "status": status,
                "evidence": str(item.get("evidence") or ""),
                "notes": str(item.get("notes") or ""),
            }
        )
    return out


def run_ext_frozen_gate(*, workspace: Path, factory: Path) -> dict[str, Any]:
    result = check_ext_frozen(workspace, factory)
    return {
        "gate": "ext-frozen",
        "pass": result["pass"],
        "passed": result["pass"],
        "locked": result["locked"],
        "reasons": result["reasons"],
        "advice": result.get("advice", ""),
    }


def sync_camera_lock_from_qc(
    *,
    workspace: Path,
    pass_id: str,
    verdict: str,
    red_box: str,
    camera: dict[str, Any] | None,
    qc_stem: str,
    relock: bool = False,
    force_unlock: bool = False,
) -> dict[str, Any]:
    """Update reviews/camera-lock.json and pipeline-status cameraLocked flag."""
    ws = workspace.expanduser().resolve()
    cam_ok = True
    if camera is not None:
        cam_ok = bool(camera.get("pass")) or bool(
            (camera.get("reference") or {}).get("landmarkOverride")
        )
    if relock:
        data = write_lock(ws, unlocked=False, reason="QC camera restart / gate FAIL", qc_ref=qc_stem)
    elif force_unlock or (
        pass_id == "blockout"
        and verdict == "PASS"
        and red_box == "ok"
        and cam_ok
    ):
        side = None
        ref = (camera or {}).get("reference") or {}
        if ref.get("requiredSide") is not None:
            side = int(ref["requiredSide"])
        data = write_lock(
            ws,
            unlocked=True,
            reason="blockout camera line PASS + red-box ok",
            qc_ref=qc_stem,
            side=side,
        )
    else:
        data = {"unlocked": is_camera_unlocked(ws), "reason": "unchanged"}

    pipeline_path = ws / "pipeline-status.json"
    if pipeline_path.exists():
        try:
            pipeline = json.loads(pipeline_path.read_text(encoding="utf-8"))
        except Exception:
            pipeline = {}
        pipeline["cameraLocked"] = sync_pipeline_camera_locked(ws)
        pipeline["updatedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
        pipeline_path.write_text(
            json.dumps(pipeline, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
    return data


def derive_verdict(
    *,
    requested: str | None,
    camera: dict[str, Any] | None,
    proportion: dict[str, Any] | None,
    hygiene: dict[str, Any] | None,
    ext_frozen: dict[str, Any] | None,
    preview: dict[str, Any] | None,
    checklist: list[dict[str, Any]],
    red_box: str,
) -> str:
    if requested in VALID_VERDICTS:
        return requested
    if ext_frozen is not None and not ext_frozen.get("pass", True):
        return "FAIL"
    if hygiene is not None and not hygiene.get("passed", True):
        return "FAIL"
    if preview is not None and not preview.get("pass", True):
        return "FAIL"
    if any(i["status"] == "fail" for i in checklist):
        return "FAIL"
    cam_ok = True
    if camera is not None:
        cam_ok = bool(camera.get("pass")) or bool(
            (camera.get("reference") or {}).get("landmarkOverride")
        )
    if camera is not None and not cam_ok:
        return "FAIL"
    if red_box != "ok":
        return "HOLD"
    if proportion is not None and not proportion.get("pass", True) and red_box != "ok":
        return "HOLD"
    return "PASS"


def markdown_report(payload: dict[str, Any]) -> str:
    lines = [
        f"# 质检报告 — {payload['caseName']} / {payload['passId']}",
        "",
        f"- 时间：`{payload['createdAt']}`",
        f"- 结论：**{payload['verdict']}**",
        f"- 动作：`{payload['action']}`",
        f"- 保真度：{payload.get('fidelity')}",
        f"- AI vision：{payload.get('aiVisionScore')}",
        f"- 人眼红框：`{payload.get('redBox')}`",
        f"- 可否解锁下一阶段：**{'是' if payload.get('unlockNext') else '否'}**",
    ]
    it = payload.get("iteration")
    if isinstance(it, dict):
        ver = it.get("version") or {}
        lines.append(
            f"- 迭代账本：**{it.get('status')}** v{ver.get('v')} "
            f"score={ver.get('score')} / best v{it.get('bestVersion')} @ {it.get('bestScore')}"
        )
    lines += [
        "",
        "## 门禁",
        "",
        "| Gate | Result | Notes |",
        "| --- | --- | --- |",
    ]
    for gate in payload.get("gates") or []:
        name = gate.get("gate") or gate.get("rule") or "?"
        if "passed" in gate:
            result = "PASS" if gate["passed"] else "FAIL"
        elif "pass" in gate:
            result = "PASS" if gate["pass"] else "FAIL"
        else:
            result = "?"
        if gate.get("reference", {}).get("landmarkOverride"):
            result = f"{result}/OVERRIDE"
        notes = "; ".join(gate.get("reasons") or gate.get("notes") or gate.get("missing") or [])
        if gate.get("advice"):
            notes = (notes + " — " if notes else "") + str(gate["advice"])
        lines.append(f"| `{name}` | {result} | {notes.replace('|', '/')} |")
    lines += ["", "## 阶段规则自检", "", "| Rule | Status | Evidence | Notes |", "| --- | --- | --- | --- |"]
    for item in payload.get("checklist") or []:
        lines.append(
            f"| {item['id']} | {item['status']} | {item.get('evidence','')} | {item.get('notes','')} |"
        )
    ev = payload.get("evidence") or {}
    lines += [
        "",
        "## 证据",
        "",
        f"- 参考图：`{ev.get('reference', '')}`",
        f"- 渲染：`{ev.get('render', '')}`",
        f"- 对比图：`{ev.get('comparison', '')}`",
        f"- 工厂：`{ev.get('factory', '')}`",
    ]
    glb = payload.get("glbMeasure") or ev.get("glbMeasure")
    if isinstance(glb, dict) and glb.get("path"):
        size = glb.get("size") or []
        size_s = "×".join(str(x) for x in size) if size else "?"
        lines.append(
            f"- GLB 白模测量：`{glb.get('path')}` AABB `{size_s}` "
            f"(EXT prior={'yes' if glb.get('usedForExt') else 'see measure JSON'})"
        )
    lines += [
        "",
        "## 未关闭问题",
        "",
    ]
    open_issues = payload.get("openIssues") or []
    if open_issues:
        for issue in open_issues:
            lines.append(f"- {issue}")
    else:
        lines.append("- （无）")
    summary = payload.get("summary") or ""
    if summary:
        lines += ["", "## 摘要", "", summary, ""]
    else:
        lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument("--pass-id", required=True)
    p.add_argument("--render", type=Path)
    p.add_argument("--comparison", type=Path)
    p.add_argument("--run-gates", action="store_true")
    p.add_argument("--landmark-side", type=int, choices=(-1, 1))
    p.add_argument("--red-box", choices=("ok", "fail", "pending"), default="pending")
    p.add_argument("--verdict", choices=sorted(VALID_VERDICTS))
    p.add_argument("--action", choices=sorted(VALID_ACTIONS), default="request-input")
    p.add_argument("--fidelity", type=float)
    p.add_argument("--ai-vision-score", type=float)
    p.add_argument("--checklist", type=Path, help="JSON list or {items:[...]}")
    p.add_argument("--summary", default="")
    p.add_argument("--open-issue", action="append", default=[], help="Repeatable open-issue line")
    p.add_argument("--unlock-next", action="store_true")
    p.add_argument(
        "--commit-iteration",
        action="store_true",
        help="record this capture in the monotonic iteration ledger (required after every score)",
    )
    p.add_argument("--knob", choices=sorted(VALID_KNOBS), default="other")
    p.add_argument("--series", default=None, help="ledger series; defaults to --pass-id")
    p.add_argument(
        "--force-keep",
        action="store_true",
        help="keep a non-improving score (human override only)",
    )
    p.add_argument(
        "--force-knob",
        action="store_true",
        help="bypass camera lock for massing iteration knobs (human override)",
    )
    p.add_argument(
        "--relock-camera",
        action="store_true",
        help="set camera-lock.json unlocked=false after this QC (camera restart)",
    )
    p.add_argument(
        "--unlock-camera",
        action="store_true",
        help="force camera unlock after QC (human override; still prefer PASS+red-box ok)",
    )
    p.add_argument(
        "--skip-task-status",
        action="store_true",
        help="do not update workspace task-status.json for preview HUD",
    )
    args = p.parse_args(argv)

    paths = resolve_case(args.workspace)
    ws = paths["workspace"]
    if not ws.is_dir():
        print(f"FAIL missing workspace {ws}", file=sys.stderr)
        return 2

    if not args.skip_task_status:
        write_task_status(workspace=ws, state="reviewing", pass_id=args.pass_id)

    render = render_path(ws, args.pass_id, args.render)
    comparison = cmp_path(ws, args.pass_id, args.comparison)
    checklist = normalize_checklist(_load_json(args.checklist))

    gates: list[dict[str, Any]] = []
    camera = proportion = hygiene = None
    ext_frozen = None
    if args.run_gates:
        if not paths["reference"].exists() or not render.exists():
            print("FAIL --run-gates needs reference.png and a render", file=sys.stderr)
            return 2
        camera = run_camera_gate(
            reference=paths["reference"],
            render=render,
            factory=paths["factory"],
            landmark_side=args.landmark_side,
        )
        gates.append(camera)
        proportion = run_proportion_gate(
            reference=paths["reference"],
            render=render,
            factory=paths["factory"],
            spec=paths["spec"],
        )
        gates.append(proportion)
        hygiene = run_hygiene_gate(paths["factory"])
        gates.append(hygiene)
    if paths["factory"].exists():
        ext_frozen = run_ext_frozen_gate(workspace=ws, factory=paths["factory"])
        gates.append(ext_frozen)
    preview = preview_contract(paths)
    gates.append(preview)

    verdict = derive_verdict(
        requested=args.verdict,
        camera=camera,
        proportion=proportion,
        hygiene=hygiene,
        ext_frozen=ext_frozen,
        preview=preview,
        checklist=checklist,
        red_box=args.red_box,
    )
    unlock = bool(args.unlock_next) and verdict == "PASS"
    if args.unlock_next and verdict != "PASS":
        unlock = False

    ledger_result: dict[str, Any] | None = None
    action = args.action
    if args.commit_iteration:
        score = args.ai_vision_score if args.ai_vision_score is not None else args.fidelity
        if score is None:
            print("FAIL --commit-iteration needs --ai-vision-score or --fidelity", file=sys.stderr)
            return 2
        try:
            ledger_result = commit_iteration(
                workspace=ws,
                pass_id=args.pass_id,
                score=score,
                knob=args.knob,
                summary=args.summary,
                render=str(render),
                comparison=str(comparison),
                series=args.series,
                force_keep=args.force_keep,
                force_knob=args.force_knob,
            )
        except (OSError, ValueError, FileNotFoundError) as exc:
            print(f"FAIL iteration ledger: {exc}", file=sys.stderr)
            return 2
        if not ledger_result.get("accepted"):
            unlock = False
            action = "revert"
            print(
                f"REJECT iteration v{ledger_result['version']['v']} "
                f"{ledger_result['reason']}; factory restored to "
                f"v{ledger_result['version'].get('restoredTo')}",
                file=sys.stderr,
            )

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    glb_path = ws / "reviews" / "glb-massing-measure.json"
    glb_measure: dict[str, Any] | None = None
    if glb_path.is_file():
        raw_glb = _load_json(glb_path) or {}
        aabb = raw_glb.get("aabb") or {}
        glb_measure = {
            "path": str(glb_path.relative_to(ws)).replace("\\", "/"),
            "size": aabb.get("size") or raw_glb.get("size"),
            "center": aabb.get("center") or raw_glb.get("center"),
            "usedForExt": bool(raw_glb.get("extHints")),
        }

    payload: dict[str, Any] = {
        "schema": "img2thingjs.qc-report.v1",
        "caseName": ws.name,
        "passId": args.pass_id,
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "verdict": verdict,
        "action": action,
        "fidelity": args.fidelity,
        "aiVisionScore": args.ai_vision_score,
        "redBox": args.red_box,
        "unlockNext": unlock,
        "gates": gates,
        "checklist": checklist,
        "evidence": {
            "reference": str(paths["reference"]),
            "render": str(render),
            "comparison": str(comparison),
            "factory": str(paths["factory"]),
            "spec": str(paths["spec"]),
        },
        "glbMeasure": glb_measure,
        "openIssues": list(args.open_issue),
        "summary": args.summary,
        "iteration": ledger_result,
    }

    reviews = paths["reviews"]
    reviews.mkdir(parents=True, exist_ok=True)
    stem = f"qc-{args.pass_id}-{stamp}"

    camera_lock = sync_camera_lock_from_qc(
        workspace=ws,
        pass_id=args.pass_id,
        verdict=verdict,
        red_box=args.red_box,
        camera=camera,
        qc_stem=stem,
        relock=args.relock_camera or (camera is not None and not camera.get("pass") and verdict == "FAIL"),
        force_unlock=args.unlock_camera,
    )
    payload["cameraLock"] = camera_lock

    md_path = reviews / f"{stem}.md"
    json_path = reviews / f"{stem}.json"
    latest_md = reviews / f"qc-{args.pass_id}-latest.md"
    latest_json = reviews / f"qc-{args.pass_id}-latest.json"

    md_path.write_text(markdown_report(payload), encoding="utf-8")
    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    shutil.copy2(md_path, latest_md)
    shutil.copy2(json_path, latest_json)

    score = args.ai_vision_score if args.ai_vision_score is not None else args.fidelity
    if not args.skip_task_status:
        ledger_accepted = ledger_result.get("accepted") if ledger_result else None
        sync_from_qc(
            workspace=ws,
            pass_id=args.pass_id,
            verdict=verdict,
            action=action,
            score=score,
            ledger_accepted=ledger_accepted,
            red_box=args.red_box,
        )

    print(json.dumps(
        {
            "ok": True if ledger_result is None else bool(ledger_result.get("accepted")),
            "verdict": verdict,
            "unlockNext": unlock,
            "md": str(md_path),
            "json": str(json_path),
            "latest": str(latest_md),
            "iteration": ledger_result,
        },
        ensure_ascii=False,
    ))
    if ledger_result is not None and not ledger_result.get("accepted"):
        return 3
    return 0 if verdict != "FAIL" else 1


if __name__ == "__main__":
    raise SystemExit(main())
