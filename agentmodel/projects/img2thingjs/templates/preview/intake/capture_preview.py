#!/usr/bin/env python3
"""Capture preview.html via Playwright → renders/<pass>.png.

Important: do NOT os.chdir the process for the static server — that races with
relative --out paths and writes into nested workspace/<case>/workspace/<case>/.
"""

from __future__ import annotations

import argparse
import http.server
import socket
import struct
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright


def png_dimensions(path: Path) -> tuple[int, int] | None:
    try:
        with path.open("rb") as f:
            if f.read(8) != b"\x89PNG\r\n\x1a\n":
                return None
            _len = struct.unpack(">I", f.read(4))[0]
            if f.read(4) != b"IHDR":
                return None
            w, h = struct.unpack(">II", f.read(8))
            return int(w), int(h)
    except OSError:
        return None


def resolve_viewport(case_dir: Path, width: int | None, height: int | None) -> tuple[int, int]:
    if width is not None and height is not None:
        return width, height
    ref = case_dir / "reference.png"
    if ref.is_file():
        dims = png_dimensions(ref)
        if dims:
            w, h = dims
            # Cap huge phone photos — Playwright/WebGL stalls or OOMs at 4K+.
            max_edge = 1600
            m = max(w, h)
            if m > max_edge:
                scale = max_edge / m
                w = max(640, int(w * scale))
                h = max(480, int(h * scale))
            return w, h
    return 1024, 588


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def serve_directory(root: Path, port: int) -> http.server.ThreadingHTTPServer:
    """Serve ``root`` without changing process cwd."""
    root = root.resolve()

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, *_args) -> None:
            return

    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), QuietHandler)
    httpd.daemon_threads = True
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def resolve_out(case_dir: Path, out_arg: Path | None, pass_id: str) -> Path:
    """Always absolute. Prefer case_dir/renders when --out is a relative workspace path."""
    if out_arg is None:
        return (case_dir / "renders" / f"{pass_id}.png").resolve()
    raw = Path(out_arg)
    if raw.is_absolute():
        return raw.resolve()
    # Node passes workspace/<case>/renders/<pass>.png relative to repo root.
    # If cwd was polluted historically, still land under this case's renders/.
    name = raw.name
    if name.endswith(".png"):
        under_case = case_dir / "renders" / name
        # If relative path already ends with renders/<name>, use case_dir/renders
        parts = [p.lower() for p in raw.parts]
        if "renders" in parts:
            return under_case.resolve()
    return (Path.cwd() / raw).resolve()


# Multi-angle stage-review stills (aligned with Blender ensureStageReviewOrbitRenders).
ORBIT_VIEWS: tuple[tuple[str, str], ...] = (
    ("top", "review-top.png"),
    ("corner-front-right", "review-corner-front-right.png"),
    ("corner-front-left", "review-corner-front-left.png"),
)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", "--case-dir", dest="case_dir", type=Path, required=True)
    p.add_argument("--out", type=Path, default=None)
    p.add_argument("--pass-id", default="blockout")
    p.add_argument(
        "--orbit",
        action="store_true",
        help="Capture renders/review-top + corner-front-right/left.png for stage review",
    )
    p.add_argument(
        "--width",
        type=int,
        default=None,
        help="Screenshot viewport width (default: reference.png width)",
    )
    p.add_argument(
        "--height",
        type=int,
        default=None,
        help="Screenshot viewport height (default: reference.png height)",
    )
    p.add_argument("--wait-ms", type=int, default=60_000)
    args = p.parse_args()

    case_dir = args.case_dir.expanduser()
    if not case_dir.is_absolute():
        case_dir = (Path.cwd() / case_dir).resolve()
    else:
        case_dir = case_dir.resolve()
    if not case_dir.is_dir():
        raise SystemExit(f"case dir missing: {case_dir}")

    # Orbit stills: fixed mid-res (match Blender review orbit) unless overridden.
    if args.orbit and args.width is None and args.height is None:
        viewport_w, viewport_h = 720, 540
    else:
        viewport_w, viewport_h = resolve_viewport(case_dir, args.width, args.height)
    out = resolve_out(case_dir, args.out, args.pass_id)
    out.parent.mkdir(parents=True, exist_ok=True)
    renders_dir = (case_dir / "renders").resolve()
    renders_dir.mkdir(parents=True, exist_ok=True)

    port = free_port()
    httpd = serve_directory(case_dir, port)
    try:
        url = (
            f"http://127.0.0.1:{port}/preview.html"
            f"?clean&pass={args.pass_id}&v={int(time.time())}"
        )

        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": viewport_w, "height": viewport_h})
            console_errors: list[str] = []

            def _on_console(msg) -> None:
                if msg.type == "error":
                    console_errors.append(msg.text)

            def _on_pageerror(err) -> None:
                console_errors.append(str(err))

            page.on("console", _on_console)
            page.on("pageerror", _on_pageerror)
            page.goto(url, wait_until="domcontentloaded", timeout=120_000)
            try:
                page.wait_for_function(
                    "() => window.__REVIEW_READY === true && window.__IMG2THING?.root",
                    timeout=args.wait_ms,
                )
            except Exception as wait_err:
                status = ""
                try:
                    status = page.evaluate(
                        "() => document.getElementById('status')?.textContent || ''"
                    ) or ""
                except Exception:
                    pass
                hint = status or "; ".join(console_errors[-5:]) or str(wait_err)
                browser.close()
                raise SystemExit(
                    "preview never became __REVIEW_READY "
                    f"(pass={args.pass_id}). status/error: {hint}"
                ) from wait_err
            page.wait_for_timeout(2500)
            if page.evaluate("typeof window.__IMG2THING?.lockCam === 'function'"):
                for _ in range(3):
                    page.evaluate("window.__IMG2THING.lockCam({ lockControls: true })")
                    page.wait_for_timeout(400)

            if args.orbit:
                has_orbit = page.evaluate(
                    "typeof window.__IMG2THING?.orbitSnap === 'function'"
                )
                if not has_orbit:
                    browser.close()
                    raise SystemExit(
                        "orbitSnap missing on __IMG2THING — refresh preview template "
                        "(templates/preview) so intake/capture gets orbitSnap hook"
                    )
                written: list[str] = []
                for view, fname in ORBIT_VIEWS:
                    ok = page.evaluate(
                        "(v) => window.__IMG2THING.orbitSnap(v)",
                        view,
                    )
                    if not ok:
                        browser.close()
                        raise SystemExit(f"orbitSnap failed for view={view}")
                    page.wait_for_timeout(700)
                    dest = renders_dir / fname
                    page.screenshot(path=str(dest), type="png")
                    if not dest.is_file() or dest.stat().st_size < 1000:
                        browser.close()
                        raise SystemExit(f"orbit capture tiny/missing: {dest}")
                    written.append(str(dest))
                browser.close()
                print("\n".join(written))
                return 0

            page.screenshot(path=str(out), type="png")
            browser.close()
    finally:
        httpd.shutdown()

    if not out.is_file() or out.stat().st_size < 1000:
        raise SystemExit(f"capture failed: missing or tiny file {out}")

    print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
