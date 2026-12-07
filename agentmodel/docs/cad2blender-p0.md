# CAD2Blender（P0 解析 + P1 单户外立面）

## 目标

**LLM 理解 CAD 平面 → 还原一户三维外立面体块。**  
尺寸以矢量 CAD 为真源；禁止整图线条无脑挤墙交差。

## 分档

| 档 | 内容 | 产物 |
|----|------|------|
| **P0 入库** | DWG→DXF、解析墙段、连通分块；读图名（首层/二层/三层…）识别**同一栋多层平面**（同层重复出图去重） | `cad-manifest.json`、`cad-clusters.json`（含 `building.floors`） |
| **P1 语义** | LLM 确认叠层/入口；平面尺寸锁 CAD | `cad-semantics.json`（`floors`=层数，不是户数） |
| **P1 生成** | **一栋别墅**：每层取一方案 → `mass-floor-01/02/03` 居中叠放；无立面则脑补开窗/入口/阳台 → GLB | `scripts/build_scene.py`、`exports/model.glb` |

## 入口

- 本机项目管理：类型 **CAD**，上传 `.dxf`（推荐）或 `.dwg`
- Agent：`load_skill(cad2blender)` → `run_cad2blender_pipeline` → `derive_cad_semantics` → `continue_cad2blender_case`

## 依赖

```bash
pip install -r projects/img2thingjs/scripts/cad2blender/requirements.txt
```

DWG 需本机 **ODA File Converter**（`ODA_FILE_CONVERTER`）或 `dwg2dxf`。

## 本机冒烟

```bash
# 解析+聚类+（无 LLM 时）bootstrap 最大户外立面
python projects/img2thingjs/scripts/cad2blender/run_pipeline.py --case-dir <case> --cad <file.dxf> --force-exterior
```

有 LLM 时不要用 `--force-exterior`，走 Agent derive。

## 产物

| 路径 | 含义 |
|------|------|
| `cad/source.dxf` | 入库真源 |
| `reviews/cad-manifest.json` | 全图墙段（米） |
| `reviews/cad-clusters.json` | 户型聚类；`defaultClusterId`=面积最大 |
| `renders/cad-cluster-unit-XX.png` | 单户裁剪预览 |
| `reviews/cad-semantics.json` | LLM：选户、层高、facadeHints |
| `scripts/build_scene.py` | **外立面体块**（非全图 cad-wall-*） |
| `exports/model.glb` | 交付 |

## 非目标（本档不做）

- 整图所有户型批量建完
- 完整室内隔墙/家具
- 精确全部门窗洞口、IFC/多楼层 BIM
