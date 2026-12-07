# White clay envelope — why ignore structure in Step A

Canonical: skill § **White clay envelope**.

## One-line reason (user intent)

**Ignore facade / podium / roof detail in Step A so the factory does not spawn extra `mass-*` blocks.**

White color and flat lighting support the same goal: agents must not use **tint or sub-meshes** to
smuggle additional volumes past the block-count gate.

## Failure chain (do not repeat)

```
Ref shows podium step + louver band
  → agent adds mass-main-tower + mass-main-base (+ mass-wing?)
  → screen reads 3–4 solids
  → spec says primaryMassing.count = 2
  → user: "why three blocks?"
  → proportion loops wasted
```

## Correct chain

```
Clay squint → count = 2
  → mass-main: ONE Box (full envelope W×H×D)
  → mass-pavilion: ONE Box
  → cmp block count = 2
  → then proportionContract → EXT
  → Step B+ adds steps / louvers / roof (may add cue-* but not new primaries)
```

## Agent checklist before capture

- [ ] `primaryMassing.count` written from clay squint
- [ ] Factory has **exactly** that many `mass-*` **meshes** (not groups with hidden extras)
- [ ] No `mass-main-tower`, `mass-main-base`, `mass-wing` unless listed in spec nodes
- [ ] All primaries `#FFFFFF` in Step A (no fake extra block from glass grey)
- [ ] cmp: user can count blocks without squinting

Detail: `primary_mass_count.md`, `massing_first.md`.
