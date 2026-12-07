#!/usr/bin/env python3
"""Serve a workspace case with POST APIs for human massing confirm/draft.

Usage:
  python scripts/serve_case.py workspace/<case> [--port 8765]

Interactive massing MUST use this server (not file:// or bare http.server)
so the preview can write reviews/confirmed-massing.json.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import socket
import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "img2thingjs.confirmed-massing.v1"
DRAFT_SCHEMA = "img2thingjs.massing-draft.v1"
MAX_BODY = 2 * 1024 * 1024


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def resolve_case(path: Path) -> Path:
    p = path.expanduser().resolve()
    if not p.is_dir():
        raise SystemExit(f"case dir not found: {p}")
    if not (p / "preview.html").exists():
        raise SystemExit(f"not an img2thingjs case (missing preview.html): {p}")
    return p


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


def validate_massing_payload(payload: dict[str, Any], *, confirmed: bool) -> str | None:
    boxes = payload.get("boxes")
    if not isinstance(boxes, list) or not boxes:
        return "boxes must be a non-empty array"
    ids: set[str] = set()
    for i, box in enumerate(boxes):
        if not isinstance(box, dict):
            return f"boxes[{i}] must be object"
        bid = str(box.get("id") or "").strip()
        if bid not in ("site-pad", "mass-main", "mass-pavilion"):
            return f"boxes[{i}].id must be site-pad|mass-main|mass-pavilion"
        if bid in ids:
            return f"duplicate box id {bid}"
        ids.add(bid)
        for key in ("w", "h", "d"):
            try:
                if float(box[key]) <= 0:
                    return f"boxes[{i}].{key} must be > 0"
            except (KeyError, TypeError, ValueError):
                return f"boxes[{i}].{key} missing or invalid"
        for key in ("cx", "cy", "cz"):
            if key not in box:
                return f"boxes[{i}].{key} missing"
            try:
                float(box[key])
            except (TypeError, ValueError):
                return f"boxes[{i}].{key} invalid"
    if "site-pad" not in ids:
        return "site-pad is required"
    primaries = [x for x in ids if x.startswith("mass-")]
    if confirmed and not primaries:
        return "confirmed massing needs at least one mass-* primary"
    return None


def make_handler(case_root: Path) -> type[BaseHTTPRequestHandler]:
    root = case_root.resolve()

    class CaseHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))
            sys.stderr.flush()

        def _send(self, code: int, body: bytes, content_type: str = "application/json") -> None:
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

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self) -> None:
            try:
                parsed = urlparse(self.path)
                path = parsed.path
                if path in ("/api/confirmed-massing", "/api/massing-draft"):
                    name = (
                        "confirmed-massing.json"
                        if "confirmed" in path
                        else "massing-draft.json"
                    )
                    file_path = root / "reviews" / name
                    if not file_path.exists():
                        self._json(404, {"ok": False, "error": f"{name} not found"})
                        return
                    self._send(200, file_path.read_bytes(), "application/json; charset=utf-8")
                    return

                if path in ("/", "/preview.html"):
                    rel = "preview.html"
                else:
                    rel = path.lstrip("/")

                target = safe_under(root, rel)
                if target is None or not target.is_file():
                    self._json(404, {"ok": False, "error": "not found", "path": rel})
                    return
                data = target.read_bytes()
                ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
                if target.suffix in {".js", ".mjs"}:
                    ctype = "text/javascript; charset=utf-8"
                elif target.suffix == ".html":
                    ctype = "text/html; charset=utf-8"
                elif target.suffix == ".json":
                    ctype = "application/json; charset=utf-8"
                self._send(200, data, ctype)
            except Exception as exc:  # noqa: BLE001
                self._json(500, {"ok": False, "error": str(exc)})

        def do_POST(self) -> None:
            try:
                parsed = urlparse(self.path)
                path = parsed.path
                if path not in ("/api/confirmed-massing", "/api/massing-draft"):
                    self._json(404, {"ok": False, "error": "unknown api"})
                    return

                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0 or length > MAX_BODY:
                    self._json(400, {"ok": False, "error": "invalid Content-Length"})
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except Exception as exc:  # noqa: BLE001
                    self._json(400, {"ok": False, "error": f"invalid json: {exc}"})
                    return
                if not isinstance(payload, dict):
                    self._json(400, {"ok": False, "error": "body must be object"})
                    return

                reviews = root / "reviews"
                reviews.mkdir(parents=True, exist_ok=True)

                if path == "/api/confirmed-massing":
                    payload.setdefault("schema", SCHEMA)
                    payload["confirmedAt"] = payload.get("confirmedAt") or _utc_now()
                    out = reviews / "confirmed-massing.json"
                    err = validate_massing_payload(payload, confirmed=True)
                else:
                    payload.setdefault("schema", DRAFT_SCHEMA)
                    payload["savedAt"] = _utc_now()
                    out = reviews / "massing-draft.json"
                    err = validate_massing_payload(payload, confirmed=False)

                if err:
                    self._json(400, {"ok": False, "error": err})
                    return

                out.write_text(
                    json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8",
                )
                self._json(
                    200,
                    {
                        "ok": True,
                        "path": str(out.relative_to(root)).replace("\\", "/"),
                        "data": payload,
                    },
                )
            except Exception as exc:  # noqa: BLE001
                self._json(500, {"ok": False, "error": str(exc)})

    return CaseHandler


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("case", type=Path, help="workspace/<case> directory")
    p.add_argument("--port", type=int, default=0, help="port (0 = ephemeral)")
    p.add_argument("--host", default="127.0.0.1")
    args = p.parse_args(argv)

    case = resolve_case(args.case)
    port = args.port or free_port()
    if args.host not in ("127.0.0.1", "localhost"):
        print("ERROR: host must be 127.0.0.1 for safety", file=sys.stderr)
        return 2

    handler = make_handler(case)
    httpd = ThreadingHTTPServer((args.host, port), handler)
    url = f"http://{args.host}:{port}/preview.html?massing=1"
    print(f"serving {case}", flush=True)
    print(f"open {url}", flush=True)
    print("POST /api/confirmed-massing  /api/massing-draft", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
