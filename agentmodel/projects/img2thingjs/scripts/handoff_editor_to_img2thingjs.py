#!/usr/bin/env python3
"""Handoff ThingJS mass editor scene → img2thingjs workspace (skip Step A).

After human finishes massing in editor/, this creates/updates a case so Cursor
agent can continue from structural-pass → form-refinement → material-pass.

Usage:
  python scripts/handoff_editor_to_img2thingjs.py \\
    --case my-building \\
    --scene editor/scenes/latest.json \\
    [--glb path/to/mass.glb] \\
    [--reference path/to/ref.png] \\
    [--extra-reference path@front] ...

Outputs:
  workspace/<case>/
    massing.glb              (if --glb given)
    intake/editor-scene.json
    reviews/editor-handoff.json
    AGENT_CONTINUE.md        ← paste / speak this to Cursor
    src/createThingModel.js  (generated from scene)
    … preview template files …
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "img2thingjs.editor-handoff.v1"


def _utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _slug(name: str) -> str:
    s = (name or "").strip()
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "-", s)
    s = re.sub(r"\s+", "-", s)
    s = re.sub(r"-{2,}", "-", s).strip("-").lower()
    return s[:64] or "editor-massing"


def _run(cmd: list[str]) -> None:
    print("+", " ".join(cmd))
    subprocess.check_call(cmd, cwd=str(ROOT))


def _sync_extra_refs_in_place(dest: Path, extras: list[str]) -> None:
    """Append/overwrite extra references into an existing workspace manifest."""
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "init_workspace_mod", ROOT / "scripts" / "init_workspace.py"
    )
    if spec is None or spec.loader is None:
        print("WARN: cannot load init_workspace helpers for extra refs", file=sys.stderr)
        return
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    man_path = dest / "references" / "manifest.json"
    views: list[dict[str, Any]] = []
    primary_id = "primary"
    used: set[str] = set()
    if man_path.exists():
        try:
            data = json.loads(man_path.read_text(encoding="utf-8"))
            views = list(data.get("views") or [])
            primary_id = str(data.get("primaryId") or primary_id)
            for v in views:
                if isinstance(v, dict) and v.get("id"):
                    used.add(str(v["id"]))
        except Exception:  # noqa: BLE001
            views = []

    # Keep primary / non-extra entries; drop previous secondaries we are replacing
    views = [v for v in views if isinstance(v, dict) and v.get("role") != "secondary"]
    used = {str(v.get("id")) for v in views if v.get("id")}

    for raw in extras:
        extra_path, explicit_vp = mod.parse_extra_ref(raw)
        extra_src = extra_path.expanduser().resolve()
        if not extra_src.is_file():
            print(f"WARN: extra reference missing: {extra_src}", file=sys.stderr)
            continue
        vid = mod.slug_id(extra_src, used)
        rel = f"references/{vid}.png"
        mod.copy_as_png(extra_src, dest / rel)
        vp = mod.guess_viewpoint(extra_src, explicit_vp)
        views.append(
            {
                "id": vid,
                "path": rel.replace("\\", "/"),
                "file": rel.replace("\\", "/"),
                "role": "secondary",
                "viewpoint": vp,
                "source": str(extra_src).replace("\\", "/"),
            }
        )
        print(f"extra-reference (update): {extra_src} -> {dest / rel} (viewpoint={vp})")

    if views:
        man = mod.write_manifest(dest, views, primary_id if primary_id in used or any(v.get("id") == primary_id for v in views) else views[0]["id"])
        print(f"references manifest updated: {man} ({len(views)} view(s))")


def is_real_reference(path: Path) -> bool:
    """True if path looks like a user photo, not the handoff stub PNG (~1–2KB)."""
    if not path.is_file():
        return False
    try:
        size = path.stat().st_size
    except OSError:
        return False
    # PIL 512² gray stub ≈ 1880 bytes; 1×1 hex stub ≪ 500. Real refs are tens of KB+.
    if size < 8_000:
        return False
    return True


def write_agent_continue(
    case_dir: Path, case: str, user: str, has_ref: bool, has_glb: bool
) -> Path:
    ref_note = (
        "参考图已就位：`reference.png` + 可选 `references/*`（壳内拆分要对照图）。"
        if has_ref
        else "⚠️ 尚无 `reference.png` — 结构仍须先贴齐编辑器灰壳；补图后再做立面/材质精修。"
    )
    glb_note = "已带 `massing.glb`（Step A 可用 GLB 复核）。" if has_glb else "无 GLB；体块以工厂代码 + `intake/editor-scene.json` 为准。"
    body = f"""# 继续 img2thingjs — 体块已完成（编辑器交接）

把下面整段发给 Cursor Agent（或 `/img2thingjs` 并附上本说明）：

---

请读取并执行 `.cursor/skills/img2thingjs/SKILL.md`（必读 § **Envelope freeze vs structural recess**）。

**命名个案继续：** `workspace/{user}/{case}`

**交接状态（硬）：**
- 体块 / Step A / blockout **已由人工在 ThingJS 体块编辑器完成并冻结**
- 权威文件：`reviews/editor-handoff.json`（`massingFrozen: true`，`skipToPass: structural-pass`）
- 外包络权威：`intake/editor-scene.json`（每个盒子的 W·D·H·中心）
- 工厂：`src/createThingModel.js`（`massingAuthority: 'editor-handoff'`，`massingFrozen: true`）
- {glb_note}
- {ref_note}

**双权威（禁止搞混）：**
1. **整体外包络 AABB** → 只听编辑器盒子；白模剪影必须基本叠住灰壳（门禁 `envelopeUnderfilled`）
2. **壳内怎么拆**（浅凹进 / 基座分带 / 中庭）→ **只做参考图有的**；禁止无图发明 `mass-tower-crown1/2` 双层挑檐或独立侧栋（套固定配方）
3. 门禁不强制 crown；连续立面 = 主量 + 基座/中庭即可

**禁止：**
- 禁止重新 intake / 从零重建体块
- 禁止改整体 `EXT` / 主量体 W·D·H
- 禁止把「允许壳内凹进」理解成「可以整体缩小重做」——凹进 ≠ 缩小
- 禁止只把盒子改名成 `mass-*`、或造一套体积远小于灰壳的细塔+薄底盘就宣称结构完成
- 禁止套固定配方（默认 tower+crown1+crown2+podium）而不打开 `reference.png`
- 禁止再跑 Sequential underlay massing / 人机体块确认流程

**允许（结构/造型）：**
- 在**已贴齐的外包络内**做浅内凹、分带、soffit、柱廊（AABB 不变，填充率仍要过门禁）
- 口令：**先贴齐灰壳，再按参考图挖浅凹；零件清单听参考图，不听配方表。**

**必须从这里开始：**
1. 打开 `workspace/{user}/{case}/preview.html`，对照灰壳确认结构剪影叠住
2. 读 `reference.png` **先写体量清单**（有无冠部/侧栋/中庭？），再读 `intake/editor-scene.json` 写 `structural-pass`
3. `structural-pass` → `form-refinement` → `material-pass`；每档 write + capture/cmp

口令：体块已过关；结构贴齐壳且只建图上有的零件。

---

生成时间：{_utc()}
"""
    out = case_dir / "AGENT_CONTINUE.md"
    out.write_text(body, encoding="utf-8")
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--case", required=True, help="workspace case name")
    ap.add_argument(
        "--user",
        default="admin",
        help="workspace owner under workspace/<user>/<case> (admin|test|opc|opc-u-<hash>)",
    )
    ap.add_argument("--scene", required=True, type=Path, help="editor scene JSON")
    ap.add_argument("--glb", type=Path, default=None, help="exported massing GLB")
    ap.add_argument("--reference", type=Path, default=None, help="primary reference image")
    ap.add_argument(
        "--primary-viewpoint",
        default=None,
        help="viewpoint tag for primary reference (front/rear/left/right/side/iso/…)",
    )
    ap.add_argument(
        "--extra-reference",
        action="append",
        default=[],
        help="extra refs path[@viewpoint], repeatable",
    )
    ap.add_argument("--force", action="store_true", help="re-init workspace if exists")
    args = ap.parse_args()

    case = _slug(args.case)
    user = str(args.user).strip().lower()
    scene_path = args.scene.expanduser().resolve()
    if not scene_path.is_file():
        print(f"ERROR: scene not found: {scene_path}", file=sys.stderr)
        return 1

    scene = json.loads(scene_path.read_text(encoding="utf-8"))
    objects = scene.get("objects") or []
    if not isinstance(objects, list) or not objects:
        print("ERROR: scene.objects must be a non-empty array", file=sys.stderr)
        return 1

    dest = ROOT / "workspace" / user / case
    (ROOT / "workspace" / user).mkdir(parents=True, exist_ok=True)
    init_cmd = [
        sys.executable,
        str(ROOT / "scripts" / "init_workspace.py"),
        case,
        "--user",
        user,
    ]
    if args.force:
        init_cmd.append("--force")

    for er in args.extra_reference:
        init_cmd.extend(["--extra-reference", er])

    if args.glb and args.glb.expanduser().exists():
        init_cmd.extend(["--massing-glb", str(args.glb.expanduser().resolve())])

    # Prefer an existing project reference (create-project already wrote it).
    # Locked-case handoff often omits --reference — do NOT invent a stub that
    # overwrites the user's upload, and do NOT claim「尚无 reference」.
    existing_ref = dest / "reference.png"
    existing_real = is_real_reference(existing_ref)

    stub_ref = None
    need_ref_for_init = not args.reference or not Path(args.reference).expanduser().exists()
    if need_ref_for_init and existing_real:
        args.reference = existing_ref
        need_ref_for_init = False

    if args.reference and Path(args.reference).expanduser().exists():
        init_cmd.extend(["--reference", str(Path(args.reference).expanduser().resolve())])
        if args.primary_viewpoint:
            init_cmd.extend(["--primary-viewpoint", str(args.primary_viewpoint)])
    elif need_ref_for_init and not (dest.exists() and not args.force):
        # Only create a stub when scaffolding a brand-new workspace with no image.
        stub_dir = ROOT / "editor" / "handoff_tmp"
        stub_dir.mkdir(parents=True, exist_ok=True)
        stub_ref = stub_dir / f"{case}-stub-ref.png"
        try:
            from PIL import Image  # type: ignore

            Image.new("RGB", (512, 512), (240, 240, 238)).save(stub_ref)
        except Exception:
            stub_ref.write_bytes(
                bytes.fromhex(
                    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753"
                    "de0000000c4944415408d763f8ffff3f0005fe02fea75a1e0000000049454e44ae426082"
                )
            )
        init_cmd.extend(["--reference", str(stub_ref)])

    if dest.exists() and not args.force:
        # Update in place: scene + factory + handoff; optionally glb/ref
        print(f"updating existing workspace: {dest}")
        # Only update reference when caller passed a NEW image path (not self-reuse).
        ref_arg = (
            Path(args.reference).expanduser().resolve()
            if args.reference and Path(args.reference).expanduser().exists()
            else None
        )
        if ref_arg and ref_arg.resolve() != existing_ref.resolve():
            _run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "init_workspace.py"),
                    case,
                    "--user",
                    user,
                    "--update-reference",
                    str(ref_arg),
                ]
            )
        if args.glb and Path(args.glb).expanduser().exists():
            _run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "init_workspace.py"),
                    case,
                    "--user",
                    user,
                    "--update-massing-glb",
                    str(Path(args.glb).expanduser().resolve()),
                ]
            )
        if args.extra_reference:
            _sync_extra_refs_in_place(dest, args.extra_reference)
    else:
        if dest.exists() and args.force:
            shutil.rmtree(dest)
        _run(init_cmd)

    # Copy scene
    intake = dest / "intake"
    intake.mkdir(parents=True, exist_ok=True)
    scene_dst = intake / "editor-scene.json"
    scene_dst.write_text(
        json.dumps(scene, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    if args.glb and Path(args.glb).expanduser().exists():
        shutil.copy2(Path(args.glb).expanduser().resolve(), dest / "massing.glb")

    # Generate factory from scene
    factory_out = dest / "src" / "createThingModel.js"
    _run(
        [
            sys.executable,
            str(ROOT / "scripts" / "generate_factory_from_editor_scene.py"),
            "--scene",
            str(scene_dst),
            "--out",
            str(factory_out),
            "--case-name",
            case,
        ]
    )

    has_glb = (dest / "massing.glb").exists()
    # Disk is authority — locked handoff may omit --reference but project already has the photo.
    has_real_ref = is_real_reference(dest / "reference.png")
    if not has_real_ref:
        # Recover primary from references/* if create-project wrote secondaries only
        refs_dir = dest / "references"
        if refs_dir.is_dir():
            candidates = sorted(
                [p for p in refs_dir.glob("*.png") if is_real_reference(p)],
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            if candidates:
                import importlib.util

                spec = importlib.util.spec_from_file_location(
                    "init_workspace_mod_recover", ROOT / "scripts" / "init_workspace.py"
                )
                if spec is not None and spec.loader is not None:
                    mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(mod)
                    mod.copy_as_png(candidates[0], dest / "reference.png")
                else:
                    shutil.copy2(candidates[0], dest / "reference.png")
                has_real_ref = True
                print(f"recovered reference.png from {candidates[0].name}")

    handoff: dict[str, Any] = {
        "schema": SCHEMA,
        "case": case,
        "user": user,
        "createdAt": _utc(),
        "massingFrozen": True,
        "massingAuthority": "editor-handoff",
        "skipPasses": [
            "intake-rebuild",
            "camera-from-scratch",
            "blockout-proportion-loop",
            "sequential-underlay-massing",
            "human-massing-confirm",
        ],
        "skipToPass": "structural-pass",
        "completedPass": "blockout",
        "objectCount": len(objects),
        "scenePath": "intake/editor-scene.json",
        "factoryPath": "src/createThingModel.js",
        "hasMassingGlb": has_glb,
        "hasReference": has_real_ref,
        "agentInstructions": (
            f"Continue workspace/{case}. Envelope frozen from editor (overall W·D·H). "
            + (
                "Internal mass split must follow reference.png / references. "
                if has_real_ref
                else "No real reference.png yet — fill editor AABB first; add reference before facade/material polish. "
            )
            + "Start at structural-pass; then form-refinement; then material-pass. "
            "Do not shrink-rebuild skinny towers inside the shell; recess ≠ scale down."
        ),
    }
    reviews = dest / "reviews"
    reviews.mkdir(parents=True, exist_ok=True)
    handoff_path = reviews / "editor-handoff.json"
    handoff_path.write_text(
        json.dumps(handoff, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    # Pipeline: mark blockout done, preview structural ready to start
    spec = dest / "object-sculpt-spec.json"
    if not spec.exists():
        # minimal stub spec so write_pipeline_status can run
        stub_spec = {
            "id": case,
            "schema": "ObjectSculptSpec",
            "notes": "Stub spec from editor handoff — agent should enrich from reference.png",
            "primaryMassing": {
                "count": len(objects),
                "nodes": [str(o.get("id") or f"mass-{i}") for i, o in enumerate(objects)],
            },
        }
        spec.write_text(json.dumps(stub_spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    try:
        _run(
            [
                sys.executable,
                str(ROOT / "scripts" / "write_pipeline_status.py"),
                str(spec),
                "--bump",
                "--preview-pass",
                "structural-pass",
                "--task-state",
                "built",
            ]
        )
    except Exception as exc:  # noqa: BLE001
        print(f"WARN: pipeline status bump failed: {exc}", file=sys.stderr)

    agent_md = write_agent_continue(dest, case, user, has_real_ref, has_glb)

    print("")
    print("=== Handoff OK ===")
    print(f"workspace: {dest}")
    print(f"handoff:   {handoff_path}")
    print(f"continue:  {agent_md}")
    print("")
    print("Next: open AGENT_CONTINUE.md and tell Cursor to continue that case from structural-pass.")
    print(f"Preview: python scripts/serve_case.py workspace/{user}/{case}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
