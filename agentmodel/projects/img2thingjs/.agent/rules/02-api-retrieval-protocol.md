---
trigger: always_on
---

---
description: "ThingJS API 检索协议：SDK 小抄 → Demo → API 字典 → 降级请示"
glob: "**/*.{js,ts,vue,mjs}"
alwaysApply: true
---

# API 检索协议

编写或修改 3D 逻辑时，禁止凭记忆盲写 API。

## 顺位

1. **`.agent/sdk/`** — 本仓库精简小抄（如 `thingjs-primitives.md`）
2. **Demo / 模板** — `templates/preview/`、已通过的 `workspace/*/src/createThingModel.js`
3. **官方文档** — ThingJS 2.0 文档中心 / 用户提供的 API 索引
4. **降级请示** — 触发 `00-architecture-redline.md`，等待授权后再写 `THREE.*`

## 纪律

- 禁止一次扫完整份超大 API 目录污染上下文。
- 普通逻辑/拼写错误直接修代码，不要重新全量检索文档。
- 仅当反馈为「API 不存在 / 请换 API」时再查索引。
