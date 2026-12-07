---
name: img2equipment
description: 通用设备图生 Blender（主体→中部→细部→材质）。参考图裁决零件；外观 only；禁周边/内部。projectKind=equipment。
---

# img2equipment（通用设备模式）

复用 Blender CLI / `scripts/build_scene.py` / 写后锁 / 阶段验收。  
**Evidence first**：零件以参考图为准；品类只是软命名提示。  
**不影响建筑案。**

## 硬规则（所有设备）

1. **只要外观**：禁止叶轮、剖视、内部轴系、绕组剖开。  
2. **只要主体设备**：禁止管廊立柱、脚手架、细杆、厂房/构架钢梁、远处管线、桥架、栏杆。  
3. **不发明**：参考图没有的法兰/套管/把手等，禁止按模板硬造。  
4. **清单真源**：`reviews/equipment-parts.json` 里 `required=true` 的项才硬卡。

口令：**看图列零件 → 按清单做；禁周边、禁内部；不套死模板。**

## 四阶段

| 阶段 | SCULPT_PASS | 做什么 |
|------|-------------|--------|
| 主体零件 | `blockout` / `primary-parts` | 主外壳/底座外包络 |
| 中部零件 | `structural-pass` / `mid-parts` | 清单 required 功能件 |
| 细部零件 | `form-refinement` / `detail-parts` | 图上可见外观细部 |
| 材质 | `material-pass` | 分区挂图；禁 facade/floor |

## 流程

1. `load_skill(img2equipment)`  
2. `continue_img2blender_case`  
3. 写主体 → `derive_img2equipment_parts`（看图，`required` 仅对清晰可见）  
4. 按清单写中部/细部/材质  
5. 每档 `review_img2blender_stage`  

`family`（generic / pump-centrifugal / …）仅软提示，**门禁不按品类模板全集强卡。**

## 命名

- `mass-*` 主体 · `cue-*` 中部 · `detail-*` 细部  
- 禁止建筑：`tower` / `podium` / `facade` / `floor`  
- 预览「三维模式」下可用 **爆炸图拖拉条**（0%～100%）：按 `mass-/cue-/detail-*` 部件沿中心拆散查看（非内部剖视）  
- **模型动画（可选）**：在 `build_scene.py` 里对可见部件写 **物体变换关键帧**（旋转轴/往复等），CLI 导出会带 `export_animations=True` 写入 `exports/model.glb`；预览三维模式出现 **「播放动画」**（多片段时可下拉选择，循环播放）。爆炸图与动画互斥（播放前复位装配）。禁止用动画冒充内部剖视。
