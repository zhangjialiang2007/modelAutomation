# TModel

自建 Agent Runtime + Skill 协议：上传建筑参考图 → AI 分 pass 重建三维体块（结构 → 造型 → 材质），支持 **ThingJS** 与 **Blender** 两种建模后端。

可在网页端开发调试，也可打成 Windows 桌面安装包（Electron，免登录，Key 落本机）。

## 效果一览

双塔幕墙办公楼（Blender · material pass，参考图对照剪影）

![Blender 双塔办公楼效果](docs/screenshots/blender-office-twin-towers.png)

高层塔楼材质（ThingJS / 编辑器预览 · 追加底薄板 floor）

![ThingJS 高层塔楼效果](docs/screenshots/thingjs-tower-material.png)

低层别墅体块（Blender · material pass 完成，导出 `exports/model.glb`）

![Blender 别墅材质效果](docs/screenshots/blender-villa-material.png)

## 能力概览

| | ThingJS（`img2thingjs`） | Blender（`img2blender`） |
|--|-------------------------|--------------------------|
| 建模 | `THING.Box` / factory JS | 本机 `bpy`（Boolean / Bevel / Solidify） |
| 预览 | `preview.html` | `preview-glb.html` + 阶段截图 |
| 交付 | 场景 JS + 立面贴图 | `.blend` + `.glb` |
| 新建项目 | 可选「ThingJS」后端 | 可选「Blender」后端 |

流程通用：上传参考图（可多视角）→ 侧栏「开始 AI 建模」或对话「继续」→ 自动连跑 structural → form → material。

## 别人怎么跑（网页）

前置：Node ≥ 20、pnpm、本机 Python ≥ 3.10（体块编辑器 / forge）。Blender 后端另需本机安装 Blender。

```bash
pnpm install
cp .env.example apps/web/.env.local
# 编辑 apps/web/.env.local：填 OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL
# 可选：BLENDER_PATH=C:\Path\To\blender.exe
pnpm dev
```

打开 http://localhost:3000（本地网页）。  
同一进程还会监听 **3030**，供 OPC 模板入口 / `SERVICE_ORIGIN` 使用（`http://localhost:3030`）。  
侧栏可配模型；「项目管理」新建项目时选择 ThingJS 或 Blender。

**不必再配置外部工程路径。** img2thingjs 已在：

```text
projects/img2thingjs/
```

可选：`IMG2THINGJS_ROOT=projects/img2thingjs` 或绝对路径；编辑器端口默认 `IMG2THINGJS_EDITOR_PORT=8787`。

### Blender 路径

不写死。查找顺序：`BLENDER_PATH` 环境变量 → 常见安装目录（如 `Program Files\Blender Foundation\…`）→ 盘符下 `Blender*` 文件夹 → PATH。  
便携版或不在默认位置时，在 `.env.local` 设：

```bash
BLENDER_PATH=E:\Blender43\blender.exe
```

## 桌面客户端（Electron）

用户安装后自行配置模型 Key。详见 [`apps/desktop/README.md`](apps/desktop/README.md)。

```bash
pnpm desktop:prepare   # 构建 standalone + 内嵌 Python/Node
pnpm desktop:dev       # 本地跑 Electron
pnpm desktop:dist      # 打 Windows 安装包 → apps/desktop/release/
```

升级安装后会自动同步 `%APPDATA%\TModel\data-home` 下的 `scripts/`、`editor/`、`templates/` 等（不覆盖用户 `workspace` 项目）。

## 目录

```text
apps/web                 Next.js 聊天 UI + SSE API
apps/desktop             Electron 壳 + 打包脚本
packages/runtime         Skill Registry + tool loop（含 blender CLI）
skills/                  img2thingjs / img2blender 等薄入口
projects/img2thingjs     体块编辑器 + forge + templates + workspace
docs/screenshots         README 效果图
.workspace/              通用 Agent 工作区
```

## 试用

1. 「项目管理」新建项目，上传参考图，选 ThingJS 或 Blender  
2. 打开 case →「开始 AI 建模」或对话说「继续」（自动连跑）  
3. 预览切到材质 pass；Blender 案看 `exports/model.glb` / 阶段截图  
4. 局改时关掉「自动连跑」，只改点名部位（见 `.cursor/rules`）
