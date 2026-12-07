#!/usr/bin/env python3
"""Standalone ThingJS massing editor server.

Usage:
  python editor/serve.py [--port 8787]

Opens http://127.0.0.1:<port>/
Serves this folder as site root; mounts templates/preview/vendor at /vendor/.
Also mounts workspace cases at /case/<user>/<name>/ for post-handoff workflow preview.
Optional APIs:
  GET/POST /api/scene  — load / save editor/scenes/latest.json
  POST /api/handoff    — scene (+ optional GLB/ref) → workspace/<case> for img2thingjs
  POST /api/agent-run  — build named-case continue prompt (clipboard paste into Cursor)
  GET  /api/agent-run?case= — read last agent-run-request (prompt / status)
"""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import re
import socket
import subprocess
import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, quote, urlparse, parse_qs

EDITOR_ROOT = Path(__file__).resolve().parent
REPO_ROOT = EDITOR_ROOT.parent
WORKSPACE_ROOT = REPO_ROOT / "workspace"
VENDOR_ROOT = REPO_ROOT / "templates" / "preview" / "vendor"
SCENES_DIR = EDITOR_ROOT / "scenes"
HANDOFF_TMP = EDITOR_ROOT / "handoff_tmp"
LATEST_SCENE = SCENES_DIR / "latest.json"
SCHEMA = "thingjs-mass-editor.v1"
MAX_BODY = 96 * 1024 * 1024  # scene + base64 glb + multi refs
CASE_PATH_RE = re.compile(
    r"^/case/(admin|test|opc|opc-u-[a-f0-9]{12})/([^/]+)(?:/(.*))?$"
)
# Legacy flat path — redirect helpers may still see old bookmarks
CASE_PATH_LEGACY_RE = re.compile(r"^/case/([^/]+)(?:/(.*))?$")
ALLOWED_USERS = {"admin", "test", "opc"}
OPC_U_RE = re.compile(r"^opc-u-[a-f0-9]{12}$")
RESERVED_CASE_NAMES = {
    "case",
    "vendor",
    "api",
    "admin",
    "test",
    "opc",
    "con",
    "prn",
    "aux",
    "nul",
}


def _allowed_user(user: str) -> bool:
    u = (user or "").strip().lower()
    return u in ALLOWED_USERS or bool(OPC_U_RE.match(u))
CASE_NAME_RE = re.compile(
    r"^[\w](?:[\w.-]{0,62}[\w])?$",
    re.UNICODE,
)

def _is_client_mode() -> bool:
    v = (
        os.environ.get("SKILLAGENT_CLIENT_MODE")
        or os.environ.get("CLIENT_MODE")
        or ""
    ).strip().lower()
    return v in {"1", "true", "yes"}


# Hide rooftop-antenna toolbar on desktop client; keep only GLB export.
_CLIENT_PREVIEW_INJECT = b"""
<style id="tmodel-client-hide-rooftop">
#btn-rooftop-upload,#btn-rooftop-analyze,#btn-rooftop-click,#btn-rooftop-clear{display:none!important}
</style>
<script id="tmodel-client-flag">
window.__TMODEL_CLIENT__=1;
(function(){
  function hideRooftop(){
    ['btn-rooftop-upload','btn-rooftop-analyze','btn-rooftop-click','btn-rooftop-clear'].forEach(function(id){
      var el=document.getElementById(id);
      if(!el) return;
      el.hidden=true;
      el.style.display='none';
    });
  }
  hideRooftop();
  document.addEventListener('DOMContentLoaded', hideRooftop);
  setInterval(hideRooftop, 800);
})();
</script>
"""


def _maybe_client_preview_bytes(file_path: Path, body: bytes) -> bytes:
    if not _is_client_mode():
        return body
    name = file_path.name.lower()
    if name != "preview.html":
        return body
    if b"tmodel-client-flag" in body:
        return body
    lower = body.lower()
    idx = lower.rfind(b"</body>")
    if idx >= 0:
        return body[:idx] + _CLIENT_PREVIEW_INJECT + body[idx:]
    return body + _CLIENT_PREVIEW_INJECT


# Import queue helper from scripts/
sys.path.insert(0, str(REPO_ROOT / "scripts"))
try:
    from queue_agent_continue import queue_agent_run, read_agent_run_status  # type: ignore
except Exception:  # noqa: BLE001
    queue_agent_run = None  # type: ignore
    read_agent_run_status = None  # type: ignore


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _slug(name: str) -> str:
    """Keep CJK; strip path-illegal chars. Spaces → '-'."""
    s = (name or "").strip()
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "-", s)
    s = re.sub(r"\s+", "-", s)
    s = re.sub(r"-{2,}", "-", s).strip("-").lower()
    return s[:64] or "editor-massing"


def assert_case_name(name: str) -> str:
    n = _slug(name)
    if not CASE_NAME_RE.match(n):
        raise ValueError(f"非法 case 名: {name}")
    if n in RESERVED_CASE_NAMES or re.match(r"^(com|lpt)[1-9]$", n):
        raise ValueError(f"保留名不可用: {n}")
    return n


def case_preview_path(user: str, case: str, pass_id: str = "structural-pass") -> str:
    # Prefer SkillAgent same-origin path when embedded under Next (/img2-editor).
    safe_case = quote(case, safe=".-_")
    return (
        f"/img2-editor/case/{user}/{safe_case}/preview.html"
        f"?pass={pass_id}&from=editor"
    )


def _write_b64_file(b64: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(base64.b64decode(b64))


def run_handoff(payload: dict[str, Any]) -> dict[str, Any]:
    try:
        case = assert_case_name(str(payload.get("case") or ""))
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    user = str(payload.get("user") or payload.get("userId") or "admin").strip().lower()
    if not _allowed_user(user):
        return {"ok": False, "error": f"invalid user: {user}"}
    scene = payload.get("scene")
    if not isinstance(scene, dict) or not isinstance(scene.get("objects"), list):
        return {"ok": False, "error": "scene.objects required"}
    if not scene["objects"]:
        return {"ok": False, "error": "scene is empty — add masses first"}

    HANDOFF_TMP.mkdir(parents=True, exist_ok=True)
    SCENES_DIR.mkdir(parents=True, exist_ok=True)

    scene_path = SCENES_DIR / "latest.json"
    scene = {**scene, "schema": SCHEMA, "savedAt": _utc_now()}
    scene_path.write_text(json.dumps(scene, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    glb_path = None
    if payload.get("glbBase64"):
        glb_path = HANDOFF_TMP / f"{case}-massing.glb"
        _write_b64_file(str(payload["glbBase64"]), glb_path)

    ref_path = None
    extra_refs: list[tuple[Path, str]] = []
    primary_viewpoint = str(payload.get("primaryViewpoint") or "").strip()

    refs_payload = payload.get("references")
    if isinstance(refs_payload, list) and refs_payload:
        for i, item in enumerate(refs_payload):
            if not isinstance(item, dict) or not item.get("base64"):
                continue
            name = str(item.get("name") or f"reference-{i + 1}.png")
            suf = Path(name).suffix.lower() or ".png"
            vp = str(item.get("viewpoint") or "").strip().lower()
            dest = HANDOFF_TMP / f"{case}-ref-{i:02d}{suf}"
            _write_b64_file(str(item["base64"]), dest)
            if i == 0:
                ref_path = dest
                if vp:
                    primary_viewpoint = vp
            else:
                extra_refs.append((dest, vp))
    elif payload.get("referenceBase64"):
        name = str(payload.get("referenceName") or "reference.png")
        suf = Path(name).suffix.lower() or ".png"
        ref_path = HANDOFF_TMP / f"{case}-reference{suf}"
        _write_b64_file(str(payload["referenceBase64"]), ref_path)

    # If payload has no refs, reuse workspace reference.png from project create.
    if ref_path is None:
        existing = REPO_ROOT / "workspace" / user / case / "reference.png"
        if existing.is_file() and existing.stat().st_size >= 8_000:
            ref_path = existing
            print(f"handoff: reuse project reference {existing}")

    cmd = [
        sys.executable,
        str(REPO_ROOT / "scripts" / "handoff_editor_to_img2thingjs.py"),
        "--case",
        case,
        "--user",
        user,
        "--scene",
        str(scene_path),
    ]
    if glb_path and glb_path.exists():
        cmd.extend(["--glb", str(glb_path)])
    if ref_path and ref_path.exists():
        cmd.extend(["--reference", str(ref_path)])
    if primary_viewpoint:
        cmd.extend(["--primary-viewpoint", primary_viewpoint])
    for path, vp in extra_refs:
        tag = f"{path}@{vp}" if vp else str(path)
        cmd.extend(["--extra-reference", tag])
    if payload.get("force"):
        cmd.append("--force")

    try:
        proc = subprocess.run(
            cmd,
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}

    if proc.returncode != 0:
        return {
            "ok": False,
            "error": (proc.stderr or proc.stdout or f"exit {proc.returncode}")[-2000:],
            "stdout": proc.stdout[-2000:] if proc.stdout else "",
        }

    agent_md = REPO_ROOT / "workspace" / user / case / "AGENT_CONTINUE.md"
    handoff_json = REPO_ROOT / "workspace" / user / case / "reviews" / "editor-handoff.json"
    preview_file = REPO_ROOT / "workspace" / user / case / "preview.html"
    prompt = ""
    if agent_md.exists():
        prompt = agent_md.read_text(encoding="utf-8")

    preview = case_preview_path(user, case, "structural-pass")
    return {
        "ok": True,
        "case": case,
        "user": user,
        "workspace": f"workspace/{user}/{case}",
        "agentContinue": f"workspace/{user}/{case}/AGENT_CONTINUE.md",
        "handoff": f"workspace/{user}/{case}/reviews/editor-handoff.json",
        "previewUrl": preview,
        "hasPreview": preview_file.is_file(),
        "previewReady": preview_file.is_file(),
        "hasHandoff": handoff_json.is_file(),
        "hasHandoffJson": handoff_json.exists(),
        "promptPreview": (prompt[:800] + ("…" if len(prompt) > 800 else "")) if prompt else "",
        "prompt": prompt,
        "log": (proc.stdout or "")[-1500:],
    }


def safe_under(root: Path, rel: str) -> Path | None:
    rel = unquote(rel).lstrip("/").replace("\\", "/")
    if not rel or ".." in Path(rel).parts:
        return None
    target = (root / rel).resolve()
    try:
        target.relative_to(root.resolve())
    except ValueError:
        return None
    return target


def resolve_case_file(user: str, case: str, rel: str) -> Path | None:
    """Map /case/<user>/<case>/<rel> → workspace/<user>/<case>/<rel>, with vendor fallback."""
    case_dir = WORKSPACE_ROOT / user / case
    if not case_dir.is_dir():
        return None
    rel = (rel or "").replace("\\", "/").lstrip("/")
    if not rel or rel.endswith("/"):
        rel = (rel or "") + "preview.html"
    if rel.startswith("vendor/"):
        local = safe_under(case_dir, rel)
        if local is not None and local.is_file():
            return local
        return safe_under(VENDOR_ROOT, rel[len("vendor/") :])
    return safe_under(case_dir, rel)


def find_free_port(preferred: int) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", preferred))
            return preferred
        except OSError:
            s.bind(("127.0.0.1", 0))
            return int(s.getsockname()[1])


def make_handler() -> type[BaseHTTPRequestHandler]:
    class EditorHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))
            sys.stderr.flush()

        def _send(self, code: int, body: bytes, content_type: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, payload: dict[str, Any]) -> None:
            raw = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            self._send(code, raw, "application/json; charset=utf-8")

        def _redirect(self, location: str) -> None:
            self.send_response(302)
            self.send_header("Location", location)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = unquote(parsed.path or "/")

            if path == "/api/meta":
                self._json(
                    200,
                    {
                        "ok": True,
                        "repoRoot": str(REPO_ROOT.resolve()),
                        "workspaceRoot": str(WORKSPACE_ROOT.resolve()),
                        "editorRoot": str(EDITOR_ROOT.resolve()),
                        "schema": "thingjs-mass-editor.meta.v1",
                    },
                )
                return

            if path == "/api/scene":
                if not LATEST_SCENE.exists():
                    self._json(200, {"ok": True, "scene": None})
                    return
                try:
                    data = json.loads(LATEST_SCENE.read_text(encoding="utf-8"))
                except Exception as exc:  # noqa: BLE001
                    self._json(500, {"ok": False, "error": str(exc)})
                    return
                self._json(200, {"ok": True, "scene": data})
                return

            if path == "/api/agent-run":
                qs = parse_qs(parsed.query or "")
                case = (qs.get("case") or [""])[0]
                if not case:
                    self._json(400, {"ok": False, "error": "case query required"})
                    return
                if read_agent_run_status is None:
                    self._json(500, {"ok": False, "error": "queue_agent_continue unavailable"})
                    return
                self._json(200, read_agent_run_status(case))
                return

            m = CASE_PATH_RE.match(path)
            if m:
                user, case, rel = m.group(1), m.group(2), m.group(3) or ""
                if not rel or rel.endswith("/"):
                    self._redirect(case_preview_path(user, case, "structural-pass"))
                    return
                file_path = resolve_case_file(user, case, rel)
                if file_path is None or not file_path.is_file():
                    self._json(404, {"ok": False, "error": f"case file not found: {user}/{case}/{rel}"})
                    return
                ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
                if file_path.suffix == ".mjs":
                    ctype = "text/javascript"
                self._send(
                    200,
                    _maybe_client_preview_bytes(file_path, file_path.read_bytes()),
                    ctype,
                )
                return

            # Legacy /case/<name>/… → try known user workspaces
            legacy = CASE_PATH_LEGACY_RE.match(path)
            if legacy:
                case, rel = legacy.group(1), legacy.group(2) or ""
                users = ["admin", "test", "opc"]
                try:
                    for p in (WORKSPACE_ROOT).iterdir():
                        if p.is_dir() and OPC_U_RE.match(p.name):
                            users.append(p.name)
                except Exception:
                    pass
                for user in users:
                    file_path = resolve_case_file(user, case, rel or "preview.html")
                    if file_path is not None and file_path.is_file():
                        if not rel or rel.endswith("/"):
                            self._redirect(case_preview_path(user, case, "structural-pass"))
                            return
                        ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
                        if file_path.suffix == ".mjs":
                            ctype = "text/javascript"
                        self._send(
                            200,
                            _maybe_client_preview_bytes(file_path, file_path.read_bytes()),
                            ctype,
                        )
                        return
                self._json(404, {"ok": False, "error": f"legacy case not found: {case}"})
                return

            if path == "/":
                path = "/index.html"

            if path.startswith("/vendor/"):
                file_path = safe_under(VENDOR_ROOT, path[len("/vendor/") :])
            else:
                file_path = safe_under(EDITOR_ROOT, path)

            if file_path is None or not file_path.is_file():
                self._json(404, {"ok": False, "error": "not found"})
                return

            ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
            if file_path.suffix == ".mjs":
                ctype = "text/javascript"
            body = _maybe_client_preview_bytes(file_path, file_path.read_bytes())
            self._send(200, body, ctype)

        def do_HEAD(self) -> None:
            """Support HEAD for /case/* probes (project reference detection)."""
            parsed = urlparse(self.path)
            path = unquote(parsed.path or "/")
            m = CASE_PATH_RE.match(path)
            if m:
                user, case, rel = m.group(1), m.group(2), m.group(3) or ""
                if not rel or rel.endswith("/"):
                    self.send_response(302)
                    self.send_header("Location", case_preview_path(user, case, "structural-pass"))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    return
                file_path = resolve_case_file(user, case, rel)
                if file_path is None or not file_path.is_file():
                    self.send_response(404)
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    return
                ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
                if file_path.suffix == ".mjs":
                    ctype = "text/javascript"
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(file_path.stat().st_size))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                return
            legacy = CASE_PATH_LEGACY_RE.match(path)
            if legacy:
                case, rel = legacy.group(1), legacy.group(2) or ""
                users = ["admin", "test", "opc"]
                try:
                    for p in WORKSPACE_ROOT.iterdir():
                        if p.is_dir() and OPC_U_RE.match(p.name):
                            users.append(p.name)
                except Exception:
                    pass
                for user in users:
                    file_path = resolve_case_file(user, case, rel or "preview.html")
                    if file_path is not None and file_path.is_file():
                        if not rel or rel.endswith("/"):
                            self.send_response(302)
                            self.send_header(
                                "Location",
                                case_preview_path(user, case, "structural-pass"),
                            )
                            self.end_headers()
                            return
                        ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
                        if file_path.suffix == ".mjs":
                            ctype = "text/javascript"
                        self.send_response(200)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(file_path.stat().st_size))
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                        return
                self.send_response(404)
                self.end_headers()
                return
            # Fallback: reuse GET headers without body for static files
            if path == "/":
                path = "/index.html"
            if path.startswith("/vendor/"):
                file_path = safe_under(VENDOR_ROOT, path[len("/vendor/") :])
            else:
                file_path = safe_under(EDITOR_ROOT, path)
            if file_path is None or not file_path.is_file():
                self.send_response(404)
                self.end_headers()
                return
            ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
            if file_path.suffix == ".mjs":
                ctype = "text/javascript"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(file_path.stat().st_size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                self._json(400, {"ok": False, "error": "invalid body size"})
                return
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8"))
            except Exception as exc:  # noqa: BLE001
                self._json(400, {"ok": False, "error": f"invalid json: {exc}"})
                return

            if parsed.path == "/api/handoff":
                if not isinstance(payload, dict):
                    self._json(400, {"ok": False, "error": "payload must be object"})
                    return
                result = run_handoff(payload)
                self._json(200 if result.get("ok") else 400, result)
                return

            if parsed.path == "/api/agent-run":
                if not isinstance(payload, dict):
                    self._json(400, {"ok": False, "error": "payload must be object"})
                    return
                case = str(payload.get("case") or "").strip()
                if not case:
                    self._json(400, {"ok": False, "error": "case required"})
                    return
                if queue_agent_run is None:
                    self._json(500, {"ok": False, "error": "queue_agent_continue unavailable"})
                    return
                result = queue_agent_run(case)
                self._json(200 if result.get("ok") else 400, result)
                return

            if parsed.path != "/api/scene":
                self._json(404, {"ok": False, "error": "unknown endpoint"})
                return

            if not isinstance(payload, dict):
                self._json(400, {"ok": False, "error": "scene must be object"})
                return
            objects = payload.get("objects")
            if not isinstance(objects, list):
                self._json(400, {"ok": False, "error": "objects must be array"})
                return

            payload["schema"] = SCHEMA
            payload["savedAt"] = _utc_now()
            SCENES_DIR.mkdir(parents=True, exist_ok=True)
            LATEST_SCENE.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            self._json(200, {"ok": True, "path": "scenes/latest.json", "savedAt": payload["savedAt"]})

    return EditorHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="ThingJS massing editor server")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    if not (VENDOR_ROOT / "thing.auth.umd.min.js").exists():
        raise SystemExit(f"ThingJS vendor missing: {VENDOR_ROOT / 'thing.auth.umd.min.js'}")

    port = find_free_port(args.port)
    handler = make_handler()
    server = ThreadingHTTPServer((args.host, port), handler)
    url = f"http://{args.host}:{port}/"
    print(f"ThingJS mass editor → {url}")
    print(f"Case workflow     → {url}case/<name>/preview.html?pass=structural-pass")
    print("Ctrl+C to stop")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
