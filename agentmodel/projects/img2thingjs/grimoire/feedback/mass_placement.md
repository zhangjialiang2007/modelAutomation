# Mass placement (blockout layout)

Process lesson for **where** primary volumes sit in world space — not how big they are.

Authority: `.cursor/skills/img2thingjs/SKILL.md` § **Mass placement**.

## Two axes

| Axis | Controls | Spec field |
| --- | --- | --- |
| **Proportion** | How large each primary is | `referenceCamera.proportionContract` |
| **Placement** | Where primaries sit + how they bite | `referenceCamera.layoutContract` |

Do not fix placement by widening `mainW`. Do not fix proportion by moving `towerCx`.

## Typical EXT / contract fields

- `towerCx`, `towerCz` — main plan anchor
- `pavFrontProud` — annex ahead of tower along world +Z (kind-specific gate)
- `cornerOverlap` — L-corner bite (document in contract, not magic in anchor helper)
- Derive `pavCx` / `pavCz` via one `pavilionAnchor()` unless contract lists explicit coords

## Red-box prompts (cmp)

1. 塔还在翼的左/后吗？
2. 翼够靠前吗 / 有没有把塔正面全挡了？
3. L 角咬接还是分离？
4. 合成剪影与参考一致吗？

## Ledger

Placement iteration → `write_qc_report.py … --knob annex` (joint / proud / overlap).

## Script limits

`check_proportion_contract.py` checks `pavFrontProud/pavD` by `jointKind` only.
No gate for `towerCx/Cz` — human cmp wins.
