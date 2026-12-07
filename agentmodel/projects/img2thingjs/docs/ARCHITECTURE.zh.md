# img2thingjs 架构文档

本文介绍仓库的整体架构与端到端流程：如何把一张参考图重建为**代码化、分阶段门禁**的 ThingJS 2.0 工厂模型。

- 执行权威（Agent 统一技能）：[`.cursor/skills/img2thingjs/SKILL.md`](../.cursor/skills/img2thingjs/SKILL.md)（含 Executive summary + Detailed reference）
- 技术原理简版：[TECHNICAL_PRINCIPLES.zh.md](./TECHNICAL_PRINCIPLES.zh.md)
- ThingJS 目标契约：[THINGJS_TARGET.md](./THINGJS_TARGET.md)
- 脚本速查：[`grimoire/scripts.md`](../grimoire/scripts.md)

---

## 1. 目标与边界

| 是 | 不是 |
| --- | --- |
| 从 **本案** `reference.png` 用 ThingJS API 手写 / 生成 `createThingModel` | 摄影测量、点云、下载现成 mesh 包 |
| 规格驱动（`ObjectSculptSpec`）+ 分 pass 写码 + 截图对比门禁 | 一次生成即交付、无对比图喊「完成」 |
| 预览可导出 GLB、可做楼层下钻（用户确认后） | 默认擅自下钻；未授权写裸 `THREE.*` |

上游思想对齐 [img2threejs](https://github.com/img2threejs/img2threejs)：规格 → 分 pass 工厂 → 对比图 → Agent 视觉 refine。本仓工厂目标换成 ThingJS 2.0，并叠加 OpenSpec / 优锘前端红线。

---

## 2. 目录地图

```text
img2thingjs/
├── SKILL.md                      # 薄指针 → Cursor 权威技能
├── .cursor/skills/img2thingjs/   # 权威统一 SKILL.md（执行真源）
├── .cursor/rules/                # IDE 门禁（likeness / drill 等）
├── .agent/                       # Agent 宿主短入口 + rules/sdk 红线
├── .trae/ / .trae-cn/            # Trae 宿主短入口（指向 Cursor 权威）
├── forge/                        # 确定性流水线脚本（intake→spec→build→review）
├── scripts/                      # 个案运维（init_workspace / pipeline / task status）
├── templates/preview/            # 预览契约模板（HTML / stageWatch / GLB / status JSON）
├── grimoire/                     # 过程教训 + 脚本速查（feedback/*, scripts.md）
├── intake/                       # 入库草稿（原图、assessment、分区图、临时测量）
├── workspace/<case>/             # 个案沙箱（唯一交付物落点）
├── docs/                         # 契约与本文档
└── openspec/                     # 仓库自身变更提案
```

| 目录 | 一句话职责 |
| --- | --- |
| `forge/` | 结构与证据由脚本强制；不替代 Agent 观感打分 |
| `workspace/<case>/` | 本案参考图、spec、工厂、渲染、QC；**禁止抄兄弟案** EXT/相机 |
| `grimoire/feedback/` | 可复用过程教训（相机、体块、凹凸、卫生等） |
| `templates/preview/` | 新个案预览契约的复制源 |

---

## 3. 端到端流程

### 3.1 总览

```mermaid
flowchart TB
  subgraph intake [Stage1 入库]
    REF[参考图]
    PROBE[probe / landmarks]
    ASS[assessment.json]
  end

  subgraph spec [Stage2 规格]
    OSS[ObjectSculptSpec]
    VAL[validate_sculpt_spec]
  end

  subgraph build [Stage3 构建]
    INIT[init_workspace]
    FAC[createThingModel.js]
    PREV[preview.html]
  end

  subgraph review [Stage4 评审]
    CAP[截图 capture]
    CMP[对比图 cmp]
    GATES[相机 / 比例 / 卫生]
    QC[write_qc_report + ledger]
    NEXT{forge/next.py}
  end

  REF --> PROBE --> ASS --> OSS --> VAL --> INIT
  INIT --> FAC --> PREV --> CAP --> CMP --> GATES --> QC --> NEXT
  NEXT -->|refine-code / refine-spec| FAC
  NEXT -->|continue 解锁下一 pass| FAC
```

### 3.2 Agent 执行顺序（不可颠倒）

1. Spec 存在 → `python forge/next.py <spec>` 看下一步。
2. Intake → assessment → `ObjectSculptSpec` → validate → `scripts/init_workspace.py`。
3. **Step A**：场地 + 1～3 个白模 `mass-*` → 锁 `frameThingModelCamera` → 对比图 → 相机门禁。
4. 锁定相机下做比例；**人眼红框 OK** 才进 **Step B**（结构凹槽 / 挑檐等 cue）。
5. 默认全流程：`structural-pass` → `form-refinement`（依参考图补凹凸）→ `material-pass` → …  
   仅当用户明确「只做体块 / 白模」时停在 blockout。
6. 外立面接受后：**先问**层数 / 每层房间数，再做楼层下钻。

### 3.3 Pass 状态机

```text
blockout
  → structural-pass
  → form-refinement
  → material-pass
  → surface-pass / lighting-pass / interaction-pass / optimization-pass …
```

工厂内用 `passAtLeast(passId, '…')` 增量挂载几何；预览用 `previewPass` 决定人类看到哪一阶段。

| 阶段 | 做什么 | 硬约束 |
| --- | --- | --- |
| `blockout` | 主量体比例、接缝、相机 | 白模；材质对比不拆主体 |
| `structural-pass` | 结构 cue（屋顶框、雨棚、矮 stub…） | 不靠贴图伪装结构 |
| `form-refinement` | 立面进退 / relief | **依本案参考图**列深度线索再补几何；勿写死配方 |
| `material-pass` | 贴图、配色、粗糙度 | **Material freeze**：不动 `EXT` / 主量体尺寸 |
| 更后 | 表面 / 灯光 / 交互 / 优化 | 造型未锁不上材质；材质轮次造型冻结 |

---

## 4. 状态文件：谁说了算

个案目录内两个 JSON 分工不同：

| 文件 | 字段要点 | 用途 |
| --- | --- | --- |
| `pipeline-status.json` | `passOrder`、`currentPass`、`completedPasses`、`previewPass`、`version` | 门禁指针 vs **人类预览阶段** |
| `task-status.json` | `building` / `built` / `modifying` / `reviewing` / `review_failed` / `review_passed` | 预览左侧任务时间线 |

**易错点：** `currentPass` 已到材质，但 `previewPass` 仍停在 `blockout` → 刷新仍是白模。改工厂后应：

```bash
python scripts/write_pipeline_status.py workspace/<case>/object-sculpt-spec.json \
  --bump --preview-pass <当前要给人看的 pass>
```

预览解析优先级（`stageWatch`）：URL `?pass=` → **`previewPass`** → `currentPass`。

---

## 5. 产物契约

### 5.1 Assessment → ObjectSculptSpec

```text
intake/<name>.png
  → forge/stage2_spec/new_pre_spec_assessment.py
  → assessment-*.json
  → new_sculpt_spec.py
  → workspace/<case>/object-sculpt-spec.json
```

Spec 中与重建强相关的簇：

- **相机 / 比例**：`referenceCamera`、`proportionContract`（`frontHW` / `endDH` / `annexVsMain` + `jointKind` + 可复算 `note`）
- **流水线**：`sculptPipeline` / `buildPasses`、`reviewHistory`、`selfCorrectLoop`
- **质量**：`qualityContract`、`featureReviewTargets`、`scores`

**合同权威：** `proportionContract` 只能从本案参考图量出；禁止用当前工厂 `mainW/pavW` 反写合同（循环自证）。

### 5.2 工厂 `src/createThingModel.js`

```js
export function createThingModel(app, options = {}) { /* options.passId */ }
export function frameThingModelCamera(app, root) { /* 锁参考相机族 */ }
```

节点命名约定：

| 前缀 | 含义 |
| --- | --- |
| `mass-*` | 主量体；blockout 白模，只上色不贴密集立面图 |
| `facade-*` | 每立面一块贴图薄板 |
| `relief-*` / `cue-*` | 造型凹凸 / 结构线索（依参考图） |

禁止未授权 `THREE.*`（见 `.agent/rules/00-architecture-redline.md`）。

### 5.3 预览与个案目录

```text
workspace/<case>/
  reference.png
  object-sculpt-spec.json
  preview.html
  pipeline-status.json
  task-status.json
  thingjs-runtime.mjs
  vendor/
  src/
    createThingModel.js
    stageWatch.js
    exportGlb.js
  renders/          # blockout.png、cmp_*.png …
  reviews/          # qc-<pass>-latest.md|json、iterations.json、snapshots/
  assets/           # 立面 / 玻璃贴图等
  intake/           # 可选 capture_preview.py
```

预览契约要求：阶段 HUD、原图参考、**导出 GLB**、任务时间线；截图可用 `?clean`。

---

## 6. 质量门禁与评审闭环

### 6.1 三类脚本门禁

| 门禁 | 脚本 | 何时跑 |
| --- | --- | --- |
| 相机族 | `check_camera_family.py` | 每次体块捕获后；FAIL 不得认真抠 W/D/H |
| 比例合同 | `check_proportion_contract.py` | 相机可信后；**脚本 PASS ≠ 比例过**，红框才解锁 Step B |
| 几何卫生 | `check_geometry_hygiene.py` | 每次改工厂后；FAIL 不得宣称 likeness ≥ 0.95 |

观感分由 **Agent 看对比图** 给出；`make_comparison_sheet.py` 只出图不算分。

### 6.2 门禁信任（摘要）

- 亮度 `side` 与地标冲突 → 脚本不可信，地标 / 用户 OK 可 OVERRIDE。
- `rightCropped` / `topClipped` / `endDH≈0` → `frontHW` 不可信，手测或垫图。
- 诚实对比图上主楼明显偏窄偏宽 / 接缝挡塔 → **可信 FAIL**，改一轴族。
- 附属宽合同：角部亭常见 `annexVsMain.W ≈ 0.4–0.7`；勿把近景屏宽当世界宽。

### 6.3 QC 归档与迭代账本

阶段结束硬要求：

1. 跑可信门禁  
2. 更新对比图  
3. `write_qc_report.py` → `reviews/qc-<pass>-latest.md`（缺此文件 = 阶段未完成）  
4. 必要时 `--commit-iteration` 写入 `reviews/iterations.json` + snapshots  

```mermaid
flowchart LR
  CAP[捕获 + 打分] --> QC[write_qc_report]
  QC --> LEDGER[iteration_ledger]
  LEDGER -->|同分或明显变差| RESTORE[还原 snapshots 工厂]
  LEDGER -->|同级或更好| KEEP[保留本轮]
  KEEP --> LOOP[correction_loop 停策]
  LOOP -->|continue| NEXTPASS[下一 refine / 下一 pass]
  LOOP -->|stop| DONE[达目标 / 问用户]
```

- 目标 likeness ≈ **0.95**（产品目标）；账本告警用，片明显变差才回退。
- `correction_loop`：目标达成、重复缺陷、震荡、`max_iter` → 给出 stop 动作。

### 6.4 材质冻结

进入 `material-pass` 后只允许 `MAT` / 贴图 / 重上色。发现体块错：

1. 明确退回造型 / 体块  
2. `--preview-pass blockout`（或 form）  
3. 只改一个轴族  
4. 重跑门禁与对比图后再回材质  

口诀：**造型未锁，不上材质；材质轮次，EXT 冻结。**

---

## 7. 技能与多宿主分层

```text
用户（Cursor / Trae / Agent）
        │
        ▼
  根 SKILL.md / 宿主入口              ← 版本应对齐权威（当前 0.2.44）
        │
        ▼
  .cursor/skills/img2thingjs/SKILL.md   ← Executive summary + Detailed reference
        │
        ▼
  grimoire/feedback/*
        │
        ▼
  .cursor/rules + .agent/rules + .agent/sdk
        │
        ▼
  Agent 改工厂 / 跑 forge / 视觉打分 / 写 QC
```

| 宿主路径 | 内容策略 |
| --- | --- |
| `.cursor/skills/img2thingjs/` | **唯一权威**（统一 SKILL.md） |
| `.agent/skills/`、`.trae/`、`.trae-cn/` | 短指针；CN 可附宿主差异（截图/终端） |
| Progressive disclosure | 需要相机 / 接缝 / 凹凸 / 下钻时再开对应章节 |

---

## 8. Forge 四阶段一览

| Stage | 目录 | 代表脚本 |
| --- | --- | --- |
| 1 Intake | `forge/stage1_intake/` | `probe_image.py`、landmarks、admission |
| 2 Spec | `forge/stage2_spec/` | `new_pre_spec_assessment.py`、`new_sculpt_spec.py`、`validate_sculpt_spec.py` |
| 3 Build | `forge/stage3_build/` | `orchestrate_passes.py`、`generate_thingjs_factory.py` |
| 4 Review | `forge/stage4_review/` | camera / proportion / hygiene、cmp、QC、ledger、append_review |

个案运维：

| 脚本 | 作用 |
| --- | --- |
| `scripts/init_workspace.py` | 从模板铺预览契约到 `workspace/<case>/` |
| `scripts/write_pipeline_status.py` | bump `version` / 设 `previewPass` |
| `scripts/write_task_status.py` | 更新任务时间线 |
| `forge/next.py` | 读 spec，打印当前 pass 与建议下一步 |

完整 CLI 示例见 [`grimoire/scripts.md`](../grimoire/scripts.md) 与权威技能「Scripts」一节。

---

## 9. 设计原则（浓缩）

1. **案例隔离** — 每个 `workspace/<case>` 只服务一张参考图。  
2. **相机先于体块** — 视角不对时不抠 W/D/H。  
3. **先看图再写数** — `jointKind` 先于附属尺寸；合同先于 EXT。  
4. **一次一轴族** — `frontHW` 动宽高；`endDH` 动进深；勿同时乱拧。  
5. **红框 > 脚本** — 脚本辅助，对比图人眼解锁进度。  
6. **结构 / 证据靠脚本，观感靠 Agent** — 分工明确。  
7. **造型凹凸依参考图** — 词汇表示例，不是固定 pier/柱廊包。  
8. **材质冻结** — 材质阶段不改造型。  

---

## 10. 相关文档

| 文档 | 内容 |
| --- | --- |
| [README.md](../README.md) | 快速开始、效果展示、仓库布局 |
| [THINGJS_TARGET.md](./THINGJS_TARGET.md) | ThingJS 工厂目标与 API 边界 |
| [SCENE_INTEGRATION.zh.md](./SCENE_INTEGRATION.zh.md) | 场景集成 |
| [TECHNICAL_PRINCIPLES.zh.md](./TECHNICAL_PRINCIPLES.zh.md) | 与 img2threejs 的差异简表 |
| `.agent/rules/00-architecture-redline.md` | ThingJS / Vue 红线 |
| `grimoire/feedback/*` | 单点过程教训 |

---

*文档版本与权威技能对齐：img2thingjs skill **0.2.43**。流程变更时请同步更新本文与技能指针。*
