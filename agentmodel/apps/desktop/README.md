# TModel Desktop（Electron MVP）

本地安装版：用户自备 OpenAI 兼容模型 Key，数据与配置落在本机。

## 架构

```text
Electron 主进程
  → 启动内嵌 Node 跑 Next standalone（CLIENT_MODE=1，免登录）
  → 首次把 img2thingjs 拷到 %APPDATA%/TModel/data-home/
  → PYTHON 指向内嵌 embeddable Python
  → BrowserWindow 打开 http://127.0.0.1:<port>
```

配置文件：`%APPDATA%/TModel/config.json`（侧栏改 Key 会自动 PUT 保存）。

## 开发调试（两种）

### A. 附着已有 Next（最快）

```bash
# 终端 1
set SKILLAGENT_CLIENT_MODE=1
pnpm dev

# 终端 2
cd apps/desktop
pnpm install
set SKILLAGENT_ATTACH_URL=http://127.0.0.1:3000
pnpm dev
```

### B. 用 prepare 后的 standalone（接近安装包）

```bash
pnpm desktop:prepare
cd apps/desktop && pnpm install && pnpm dev
```

`desktop:prepare` 会：

1. 以 `SKILLAGENT_CLIENT_MODE=1` 构建 Next standalone  
2. 拷贝到 `apps/desktop/resources/skillagent/`  
3. 下载 Windows embeddable Python + Node 到 `runtime/`（可用 `--skip-runtime` 跳过下载，仍会装 Playwright）  
4. 在内嵌 Python 中安装 **Playwright + Chromium**（截图门禁必需；`--skip-playwright` 可跳过）

## 打安装包

```bash
pnpm desktop:prepare
pnpm desktop:dist
```

产物在 `apps/desktop/release/`。

## 用户使用

1. 安装 / 解压运行 TModel  
2. 侧栏「模型配置」填写 API Key / Base URL / Model  
3. 新建项目、上传参考图，按原网页流程使用  

## 说明

- 仅 Windows x64 为当前 MVP 目标；macOS/Linux 需补 runtime 下载逻辑。  
- 体块截图依赖打包内的 Playwright Chromium（`runtime/ms-playwright`），启动时设置 `PLAYWRIGHT_BROWSERS_PATH`。
- 网页版 `pnpm build` 默认也会 `output: standalone`；客户端免登录靠运行时 env / cookie。网页服务器部署请不要用桌面包的 `resources`。

## 自动更新（GitHub Releases）

客户端已接 `electron-updater`：安装版启动后检查 GitHub Release，有新版本则提示下载，下完可重启安装。`%APPDATA%\TModel` 里的 Key 和项目不会被覆盖。

当前仓库远程是 `git.uino.com`，**不是 GitHub**。要自动更新，需要另建一个 GitHub 仓库专门放安装包（建议 **Public**，否则每个用户都要带 Token）。

### 1. 填仓库

编辑 `apps/desktop/github-publish.json`：

```json
{
  "owner": "你的GitHub用户或组织",
  "repo": "TModel",
  "private": false
}
```

### 2. 发版

每次发版先把 `apps/desktop/package.json` 的 `version` 加大（必须大于用户已装版本），然后：

```powershell
$env:GH_TOKEN="github_pat_..."   # repo 权限，能创建 Release / Contents
# 空仓库首次需要：
node apps/desktop/scripts/bootstrap-github-repo.mjs
# 每次发版都需要（Published Release 要求 tag 已存在）：
node apps/desktop/scripts/ensure-github-tag.mjs
pnpm desktop:prepare:skip-runtime
pnpm --filter @agent/desktop dist:publish
```

会上传：

- `TModel-Setup-x.y.z.exe`
- `TModel-Setup-x.y.z.exe.blockmap`（差分，不必每次下完整包）
- `latest.yml`

到 `https://github.com/<owner>/<repo>/releases`。

### 3. 用户侧

装过带更新配置的版本后，下次启动若 Release 里有更高版本，会弹出「下载并安装」。开发时 `pnpm desktop:dev` 不会检查更新。

### 注意

- 安装包最好用同一张代码签名证书。未签名时 Windows 可能拦截更新。
- 不要把 `GH_TOKEN` 打进安装包。公开仓库不需要用户持有 Token。
- 用户目录里的 `img2thingjs` 是首次拷贝的，升级安装包不会自动替换已有项目脚本。
