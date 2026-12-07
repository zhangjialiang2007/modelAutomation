# Human massing preview (legacy opt-in)

**Deprecated as default (v0.2.65).** Default intake is **reference.png + massing.glb** — see `glb_massing_reference.md`.

Keep this path only when the user explicitly asks for **预览里画体块** / `?massing=1`.

---

体块可由人在预览里对着底图创建/调整 Box，确认落盘后再交给 skill 继续。

## Flow

1. Skill locks camera (Ortho · elev 32 · azim 45 · landmark `side`).
2. Open case with write-capable server:
   ```bash
   python scripts/serve_case.py workspace/<case>
   ```
   Open `preview.html?massing=1`.
3. Toolbar **体块编辑** → 加底板 / 加主楼 / 加附属 → **确认体块**.
4. Skill:
   ```bash
   python forge/stage4_review/check_confirmed_massing.py --workspace workspace/<case>
   python scripts/apply_confirmed_massing.py --workspace workspace/<case> --bump
   ```

## Files

| Path | Role |
| --- | --- |
| `templates/preview/src/massingEditor.js` | Preview MVP editor |
| `scripts/serve_case.py` | Static + POST draft/confirm |
| `scripts/apply_confirmed_massing.py` | JSON → factory EXT/PAD |
| `reviews/confirmed-massing.json` | Handshake authority |
