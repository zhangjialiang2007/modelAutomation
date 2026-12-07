---
trigger: always_on
---

---

description: "强制执行 Story-Driven (剧本驱动) 单例架构，规范 BaseStory 继承与生命周期"
glob: "\*_/_.{js,ts,vue}"
alwaysApply: true

---

# 剧本驱动架构核心规范 (Story-Driven Architecture)

在当前的数字孪生项目中，3D 场景（`window.app`）是全局持久化的，而 Vue 路由是动态销毁的。

## 💡 架构设计初衷 (为什么必须这么做？)

1. **方便外部调用与解耦：** 将复杂的 3D 逻辑从 Vue UI 中抽离成独立的纯 JS 单例，使得 Vue 组件只需要负责“发号施令”（传参和调用），实现 UI 与 3D 渲染的彻底解耦。
2. **强制生命周期销毁：** 保证在离开当前业务（路由切出或组件卸载）时，能够统一、干净地销毁该业务产生的 3D 副作用（如临时高亮、绑定的事件、气泡弹窗），彻底杜绝“幽灵事件”和内存泄漏。

为了贯彻上述初衷，你在编写任何涉及 3D 交互的业务逻辑时，必须**强制**遵守以下规范：

## 🚨 核心红线 (绝对禁止的行为)

1. **禁止在 Vue 中写 3D 逻辑：** 绝对禁止在 `.vue` 文件的 `<script setup>` 中直接调用 `app.query`、`app.on`、`app.camera.flyTo` 等 3D 原生方法或 SDK 方法。
2. **禁止业务逻辑裸奔：** 所有具体的 3D 业务逻辑（如：机柜高亮、轨迹回放、告警弹窗），必须封装在 `src/stories/` 目录下的独立单例类中。
3. **禁止绕过事件回收：** 在 3D 场景中绑定事件时，禁止直接使用 `app.on()`，必须使用基类提供的 `this.bindEvent()`，以确保路由切换时能被自动回收。

## ✅ BaseStory 基类骨架 (内置防重入保护)

`BaseStory` 提供 `enter()` 防重入保护、事件收容与统一清场机制。子类**禁止覆写** `enter()`，必须覆写 `_doEnter()`：

```javascript
// src/stories/BaseStory.js
export default class BaseStory {
  constructor() {
    this._listeners = [];
    this._entering = false; // 防重入锁
  }

  // 防重入入场：快速连续调用只会执行第一次，避免 UI 连点导致重复加载
  async enter(payload) {
    if (this._entering) return;
    this._entering = true;
    try {
      await this._doEnter(payload);
    } finally {
      this._entering = false;
    }
  }

  // 子类覆写此方法实现具体入场逻辑
  async _doEnter(payload) {}

  bindEvent(eventType, selector, cb) {
    const handler = window.app.on(eventType, selector, cb);
    this._listeners.push({ eventType, handler });
  }

  leave() {
    this.resetScene();
    this._listeners.forEach(({ eventType, handler }) => {
      window.app.off(eventType, handler);
    });
    this._listeners = [];
  }

  resetScene() {} // 子类覆写
}
```

## ✅ 子类强制继承模板 (必须照抄的结构)

当你需要创建一个新的 3D 业务模块时，请严格按照以下模板在 `src/stories/`（或其子目录）下生成类文件：

```javascript
import BaseStory from '@/stories/BaseStory';

export default class YourBusinessStory extends BaseStory {
  static instance = null;

  // 1. 强制实现单例模式：保证全局业务唯一性，方便外部随时获取和调用
  static getInstance() {
    if (!this.instance) {
      this.instance = new YourBusinessStory();
    }
    return this.instance;
  }

  // 2. 覆写 _doEnter（禁止覆写 enter，基类已内置防重入保护）
  async _doEnter(payload) {
    // 在此编写进入该业务的 3D 逻辑，例如：
    // - 拉取底层数据
    // - 摄像机运镜飞向特定区域
    // - this.bindEvent('click', '.Cabinet', (ev) => { ... })
  }

  // 3. 强制实现退场清理逻辑 (Vue onUnmounted 时由基类 leave 自动调用，负责【业务销毁】)
  resetScene() {
    // 必须在此彻底清理 3D 现场，例如：
    // - 恢复被修改的材质颜色
    // - 销毁使用 app.create 创建的临时特效、气泡 (Marker)
    // - 恢复摄像机控制权限
    // 注意：通过 this.bindEvent 绑定的事件基类会自动清理，无需在此手动解绑。
  }
}
```
