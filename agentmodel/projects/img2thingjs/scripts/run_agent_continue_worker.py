#!/usr/bin/env python3
"""Standalone worker: run Cursor Agent for a case and update agent-run-request.json.

Must run as its own process (not a thread inside editor/serve.py).

On Windows, cursor_sdk Bridge discovery uses selectors/select on a pipe fd.
WinSock select only accepts sockets → WinError 10038. We monkey-patch
discovery to poll stderr via a reader thread instead.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import sys
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping


ROOT = Path(__file__).resolve().parents[1]


def _patch_bridge_discovery_windows() -> None:
    """Replace cursor_sdk pipe+select discovery (broken on Win32).

    Also force UTF-8 on Bridge Popen — Windows locale (GBK) otherwise
    crashes when reading discovery JSON from stderr.
    """
    if sys.platform != "win32":
        return
    import subprocess as sp

    import cursor_sdk._bridge as bridge  # type: ignore
    from cursor_sdk.errors import CursorSDKError  # type: ignore

    _orig_launch = bridge.Bridge.launch

    def _launch_utf8(cls: Any, *args: Any, **kwargs: Any) -> Any:
        real_popen = sp.Popen

        def _popen(*a: Any, **kw: Any) -> Any:
            if kw.get("text") or kw.get("universal_newlines"):
                kw.setdefault("encoding", "utf-8")
                kw.setdefault("errors", "replace")
            return real_popen(*a, **kw)

        sp.Popen = _popen  # type: ignore[assignment]
        try:
            return _orig_launch.__func__(cls, *args, **kwargs)
        finally:
            sp.Popen = real_popen  # type: ignore[assignment]

    bridge.Bridge.launch = classmethod(_launch_utf8)  # type: ignore[assignment]

    def _read_discovery_win(
        process: Any, timeout: float
    ) -> Mapping[str, Any]:
        if process.stderr is None:
            raise CursorSDKError("Bridge process stderr is unavailable")

        line_q: queue.Queue[str | BaseException | None] = queue.Queue()

        def _reader() -> None:
            try:
                assert process.stderr is not None
                for line in process.stderr:
                    line_q.put(line)
                    if str(line).startswith(bridge.READY_LINE_PREFIX):
                        return
                line_q.put(None)
            except BaseException as exc:  # noqa: BLE001
                line_q.put(exc)

        threading.Thread(
            target=_reader, name="bridge-discovery", daemon=True
        ).start()

        stderr_lines: list[str] = []
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                item = line_q.get(timeout=0.1)
            except queue.Empty:
                if process.poll() is not None:
                    while True:
                        try:
                            item = line_q.get_nowait()
                        except queue.Empty:
                            break
                        if isinstance(item, BaseException):
                            raise item
                        if item is None:
                            break
                        stderr_lines.append(str(item))
                        discovery = bridge.parse_discovery_line(str(item))
                        if discovery is not None:
                            return discovery
                    raise CursorSDKError(
                        f"Bridge exited before discovery with status {process.returncode}: "
                        + "".join(stderr_lines)
                    )
                continue

            if isinstance(item, BaseException):
                raise item
            if item is None:
                raise CursorSDKError(
                    "Bridge stderr closed before discovery: " + "".join(stderr_lines)
                )
            stderr_lines.append(str(item))
            discovery = bridge.parse_discovery_line(str(item))
            if discovery is not None:
                return discovery

        raise CursorSDKError("Timed out waiting for bridge discovery")

    bridge._read_discovery = _read_discovery_win  # type: ignore[assignment]


def _utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _load_api_key() -> str:
    key = (os.environ.get("CURSOR_API_KEY") or "").strip()
    if key:
        return key
    for path in (ROOT / "editor" / "local.env", ROOT / "editor" / ".env", ROOT / ".env"):
        if not path.is_file():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, _, v = line.partition("=")
            if k.strip() == "CURSOR_API_KEY":
                val = v.strip().strip('"').strip("'")
                if val:
                    os.environ["CURSOR_API_KEY"] = val
                    return val
    return ""


def _write_req(req_path: Path, patch: dict[str, Any]) -> None:
    cur: dict[str, Any] = {}
    if req_path.exists():
        try:
            cur = json.loads(req_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            cur = {}
    cur.update(patch)
    cur["updatedAt"] = _utc()
    req_path.write_text(json.dumps(cur, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _extract_text(message: Any) -> str:
    bits: list[str] = []
    try:
        # thinking / some events expose top-level .text
        top = getattr(message, "text", None)
        if top:
            bits.append(str(top))
        status = getattr(message, "status", None)
        if status and not bits:
            bits.append(f"status={status}")
        # tool / tool_result summaries
        for attr in ("tool_call", "toolCall", "name", "tool_name"):
            val = getattr(message, attr, None)
            if val and not isinstance(val, (dict, list)):
                bits.append(str(val)[:200])
        content = getattr(message, "message", None)
        content = getattr(content, "content", None) if content is not None else None
        if content is None and isinstance(message, dict):
            if message.get("text"):
                bits.append(str(message.get("text")))
            content = (message.get("message") or {}).get("content")
        if isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    bits.append(str(block.get("text") or ""))
                else:
                    t = getattr(block, "text", None)
                    if t:
                        bits.append(str(t))
        elif isinstance(content, str):
            bits.append(content)
    except Exception:  # noqa: BLE001
        bits.append(str(message)[:400])
    return "".join(bits).strip()


def _message_summary(message: Any) -> dict[str, Any]:
    mtype = getattr(message, "type", None) or (
        message.get("type") if isinstance(message, dict) else "?"
    )
    text = _extract_text(message)
    entry: dict[str, Any] = {"t": _utc(), "type": str(mtype)}
    if text:
        entry["text"] = text[:800]
    else:
        entry["text"] = f"[{mtype}]"
    return entry


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", required=True)
    ap.add_argument("--req", type=Path, default=None)
    args = ap.parse_args()

    case = args.case
    req_path = args.req or (ROOT / "workspace" / case / "reviews" / "agent-run-request.json")
    if not req_path.is_file():
        print(f"missing request file: {req_path}", file=sys.stderr)
        return 2

    data = json.loads(req_path.read_text(encoding="utf-8"))
    prompt = str(data.get("prompt") or "").strip()
    if not prompt:
        print("empty prompt", file=sys.stderr)
        return 2

    api_key = _load_api_key()
    if not api_key:
        _write_req(
            req_path,
            {
                "status": "failed",
                "phase": "error",
                "progress": 100,
                "error": "CURSOR_API_KEY missing",
                "lastMessage": "失败：缺少 CURSOR_API_KEY",
            },
        )
        return 3

    try:
        _patch_bridge_discovery_windows()
        from cursor_sdk import Agent, AgentOptions, LocalAgentOptions  # type: ignore
    except Exception as exc:  # noqa: BLE001
        _write_req(
            req_path,
            {
                "status": "failed",
                "phase": "error",
                "progress": 100,
                "error": f"cursor_sdk import failed: {exc}",
                "lastMessage": f"失败：{exc}",
            },
        )
        return 4

    model = os.environ.get("CURSOR_AGENT_MODEL", "composer-2.5")
    log: list[dict[str, Any]] = []
    _write_req(
        req_path,
        {
            "status": "running",
            "mode": "sdk",
            "phase": "starting",
            "progress": 8,
            "pid": os.getpid(),
            "log": log,
            "lastMessage": f"子进程已启动 (pid={os.getpid()})，正在连接 Cursor Agent…",
            "error": None,
        },
    )

    try:
        used_stream = False
        result_preview = ""
        sdk_status = None
        try:
            with Agent.create(
                model=model,
                api_key=api_key,
                local=LocalAgentOptions(cwd=str(ROOT)),
            ) as agent:
                used_stream = True
                _write_req(
                    req_path,
                    {
                        "phase": "agent-running",
                        "progress": 15,
                        "lastMessage": "Agent 已创建，开始执行…",
                    },
                )
                run = agent.send(prompt)
                msg_i = 0
                for message in run.messages():
                    msg_i += 1
                    entry = _message_summary(message)
                    log.append(entry)
                    if len(log) > 120:
                        del log[:-120]
                    text = str(entry.get("text") or "")
                    _write_req(
                        req_path,
                        {
                            "status": "running",
                            "phase": f"streaming:{entry.get('type')}",
                            "progress": min(90, 15 + msg_i * 2),
                            "log": log,
                            "lastMessage": text[:240],
                            "messageCount": msg_i,
                        },
                    )
                result = run.wait()
                sdk_status = getattr(result, "status", None) or getattr(
                    run, "status", None
                )
                result_preview = str(getattr(result, "result", "") or "")[:2000]
                if not result_preview and log:
                    result_preview = str(log[-1].get("text") or "")[:2000]
                if result_preview:
                    log.append(
                        {"t": _utc(), "type": "result", "text": result_preview[:800]}
                    )
        except Exception as stream_exc:
            used_stream = False
            log.append(
                {
                    "t": _utc(),
                    "type": "stream-error",
                    "text": f"{stream_exc}\n{traceback.format_exc()[-1500:]}",
                }
            )
            result = Agent.prompt(
                prompt,
                AgentOptions(
                    api_key=api_key,
                    model=model,
                    local=LocalAgentOptions(cwd=str(ROOT)),
                ),
            )
            sdk_status = getattr(result, "status", None)
            result_preview = str(getattr(result, "result", ""))[:2000]
            log.append({"t": _utc(), "type": "result", "text": result_preview[:800]})

        ok = str(sdk_status or "").lower() == "finished"
        fail_msg = (
            (result_preview[:240] if result_preview else "")
            or f"Agent 未成功完成 (sdkStatus={sdk_status})"
        )
        _write_req(
            req_path,
            {
                "status": "completed" if ok else "failed",
                "phase": "done" if ok else "error",
                "progress": 100,
                "sdkStatus": sdk_status,
                "streamed": used_stream,
                "resultPreview": result_preview,
                "log": log,
                "lastMessage": "完成" if ok else fail_msg,
                "error": None if ok else (result_preview or f"sdkStatus={sdk_status}"),
            },
        )
        return 0 if ok else 1
    except Exception as exc:  # noqa: BLE001
        _write_req(
            req_path,
            {
                "status": "failed",
                "phase": "error",
                "progress": 100,
                "error": str(exc),
                "trace": traceback.format_exc()[-2500:],
                "lastMessage": f"失败：{exc}",
                "log": log,
            },
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
