---
name: cad2blender
description: CAD（DXF/DWG）Analyze→Model→Verify：LLM 深读图纸写出结论与建模方案，再按方案建模并对尺；三维预览支持楼层展开。projectKind=cad。禁止未分析挤盒子、禁止全图挤墙。
---

# cad2blender（读图结论 → 建模方案 → 建模 → 对尺）

口令：**先让 LLM 读图并写出结论与方案（cad-analysis）；向用户汇报后再按方案建模；禁止跳过分析直接挤盒子。**

## 阶段

| 阶段 | 做什么 | 产物 |
|------|--------|------|
| **Analyze** | 解析墙段/图名 + **LLM 深读**全图与各层裁剪 | `cad-drawing-brief` + **`cad-analysis.json`**（conclusions + modelingPlan）+ `cad-semantics` |
| **Model** | **只执行** analysis.modelingPlan | `mass-floor-*` + GLB |
| **Verify** | 层数/W×D/H 对 brief | `cad-verify.json` |

## 必须流程

1. `load_skill(cad2blender)`
2. `run_cad2blender_pipeline` → **只解析**（manifest/clusters/brief），**绝不写 GLB**
3. **`derive_cad_semantics`** → `cad-analysis.json`（`source=llm`）
4. **用中文向用户汇报**：summary、conclusions、modelingPlan.steps（不可省略）
5. 用户已知方案后：`continue_cad2blender_case` → 按方案建模 + Verify
6. `inspect_cad2blender_case` — analysis.source=llm + verifyOk

**禁止**：跑完 `run_cad2blender_pipeline` 就宣称「模型完成」。旧 semantics / bootstrap 分析不算数。

## 禁止

- 无 `cad-analysis.json` 就 continue / 挤盒子
- 全图挤墙（wall-forest）
- 把多层平面当成多户联排
- 改写 CAD 平面 w/d
- 改走 `img2blender` / 写 `createThingModel.js`

## 依赖

- Python：`ezdxf`（+ Pillow）
- DWG：ODA 或直接 DXF
- Blender：`BLENDER_PATH`
- LLM：vision（读各层裁剪图）

## 范围

- 图名叠层；同层多方案取墙段最密
- 无立面：在 modelingPlan 中明确 inventElevations 与入口/阳台/开窗
- 预览「楼层展开」
