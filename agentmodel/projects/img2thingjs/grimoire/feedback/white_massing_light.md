# White massing light (纯白体块光影标准)

Lesson from `workspace/white-mass-tower`: pure-white boxes with **ambient-only / washout**
lighting read as a flat 2D silhouette. Volume needs **face value difference**, not ground
shadows.

Canonical skill section: `.cursor/skills/img2thingjs/SKILL.md` → **White Massing Lighting**.

## Standard (default for 白模 / clay blockout / pure-white massing)

| Knob | Target | Why |
| --- | --- | --- |
| Background | Black `#000000` | Separates white clay; never white-on-white |
| Ambient | **~0.40–0.48** | Soft fill only — do not wash faces |
| Directional (key) | **~0.65–0.80** | Top vs side brightness so edges read |
| Key position | Elevated three-quarter (e.g. `[-16, 26, 12]`) | Matches architecture review camera family |
| IBL / env | **0** | Kill environment wash |
| Cast shadows | **OFF** (`castShadow` / `receiveShadow` false on meshes + lights) | Keep massing clean; no ground blob |
| Material | Pure `#FFFFFF`, roughness ~0.9, metalness 0 | No emissive wash that kills Lambert response |

```js
// applySoftWhiteLook(app) — reference recipe
L.ambientLight.intensity = 0.42;
L.directionalLight.intensity = 0.72;
L.directionalLight.position = [-16, 26, 12];
L.directionalLight.castShadow = false;
// meshes:
obj.castShadow = false;
obj.receiveShadow = false;
```

## Anti-patterns

| Wrong | Right |
| --- | --- |
| Ambient ≥ ~0.85 + directional ≈ 0 (flat white blob) | Ambient ~0.42 + directional ~0.72 |
| Emissive white / high emissiveIntensity on clay | Diffuse white only; let Lambert shade faces |
| Cast shadows “for realism” on pure massing | Face light only; no contact/ground shadow |
| White bg + white clay | Black bg |
| “User said 无光影” → kill all lights | Interpret as **no cast shadows / no texture AO art**; keep soft face light for volume |

## When user asks for零光影

If the prompt forbids 光影/阴影 literally:

1. Still use **soft face light + no cast shadows** (this standard).
2. Explain once: zero lights → flat silhouette; face light ≠ ground shadow.
3. Only go ambient-only if the user **explicitly rejects face shading after seeing it**.

## Related

- Preview / orbit: `camera_match.md`
- Capture: `render_capture.md`
- Full PBR look-dev (non-massing): `shading_realism.md`
