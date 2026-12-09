# 面部骨骼动画生成示例（glTF / GLB）

本示例用最小可运行代码串起 **面部点云 → 三角面网格 → 节点/骨骼/蒙皮 → 动画 → GLB** 的完整过程，
重点解释每一阶段在 glTF 2.0 中对应什么数据结构。仅依赖 Python 3.8+ 标准库，无需安装第三方包。

## 一、整体流程

```text
[1] 数据采集        面部点云 (PLY: x/y/z/nx/ny/nz)
       │
       ▼
[2] 点云重建        三角网格 (POSITION / NORMAL / indices)
       │            打包为静态 GLB：face_static.glb
       ▼
[3] 骨骼动画        节点层级 + skin + JOINTS_0/WEIGHTS_0 + animation
                    打包为动画 GLB：face_animated.glb
```

| 阶段 | 脚本 | 产物 |
| --- | --- | --- |
| 1. 数据采集 | `step1_collect_pointcloud.py` | `output/face_pointcloud.ply` |
| 2. 点云转三角面模型 | `step2_pointcloud_to_glb.py` | `output/face_static.glb` |
| 3. 节点/骨骼/蒙皮/动画 | `step3_skin_animation.py` | `output/face_animated.glb` |

`glb_utils.py` 提供 GLB 容器读写与 accessor 打包，相当于本示例的“迷你 glTF 序列化器”。

## 二、运行方式

在本目录打开终端，依次执行：

```powershell
python step1_collect_pointcloud.py
python step2_pointcloud_to_glb.py
python step3_skin_animation.py
```

预期输出：3721 个点 → 3721 顶点 / 7200 三角面 → 6 个节点 / 4 根骨骼 / 4 条动画通道。
第三步脚本会重新读取生成的 GLB 做自检，断言不通过会直接报错。

## 三、阶段 1：数据采集获取面部点云

真实项目的数据来源通常是结构光扫描、TOF 深度相机、多目视觉重建，输出为散乱点云，
常见格式有 PLY / PCD / XYZ。本示例用参数化面部高度场 `z = f(x, y)` 模拟扫描结果，并加入轻微噪声：

- 基础脸型：椭球轮廓；
- 鼻梁/鼻尖、颧骨：高斯凸起；
- 眼窝、嘴部：高斯凹陷；
- 法向由高度场解析求导得到 `n = normalize(-∂f/∂x, -∂f/∂y, 1)`。

输出 ASCII PLY，每个顶点带 `x y z nx ny nz` 六个属性。法向很关键：后续曲面重建算法
（尤其是泊松重建）严重依赖法向的精度和一致性。

## 四、阶段 2：点云生成 glTF/GLB 三角面模型

参考项目 [PointCloundDemo](https://github.com/zhangjialiang2007/PointCloundDemo.git) 的链路：

```text
PLY / PCD / XYZ 解析
  → 法向估计（PCA / RANSAC / 自适应邻域等）
  → 泊松曲面重建（法向散布 → 散度 → 共轭梯度求解 → 上采样）
  → Marching Tetrahedra 提取等值面三角网格
  → 清洗 / 拓扑修复 / 平滑 / QEM 简化
  → positions + indices + normals
```

本示例针对“高度场式面部点云”采用更易读的简化做法：把点投影到 XY 平面栅格化，
每个格子内的点取平均得到顶点，再连接相邻格子生成两个三角形（逆时针绕序，正面朝 +Z）。
如果换成真正无序的扫描点云，应替换为上述泊松重建流程；两者的产物同为
`positions / normals / indices`，后续导出逻辑不变。

三角网格在 glTF 里这样表达：

```json
{
  "meshes": [{
    "primitives": [{
      "attributes": { "POSITION": 0, "NORMAL": 1 },
      "indices": 2,
      "material": 0
    }]
  }]
}
```

数据本身放在 BIN chunk，通过 `buffer → bufferView → accessor` 三级索引访问：

- `bufferView` 描述一段连续二进制的偏移和长度；
- `accessor` 描述这段二进制如何解释：`componentType`（5126=float、5123=uint16）、
  `type`（VEC3/SCALAR/MAT4）、`count`；
- `POSITION` 和动画时间轴 accessor **必须**带 `min` / `max`，供引擎裁剪和插值使用；
- 索引顶点数小于 65536 时用 uint16（5123）即可，本例 3721 顶点满足。

GLB 只是把 glTF JSON 和 BIN 打包进一个二进制容器：12 字节头（magic `glTF`、version 2、
总长度）+ JSON chunk + BIN chunk，两个 chunk 都按 4 字节对齐。

## 五、阶段 3：基于模型创建节点、骨骼、蒙皮与动画

### 5.1 节点与骨骼层级

glTF 没有独立的 Bone 对象，**骨骼就是普通 node**，靠 `children` 形成层级：

```text
FaceRoot
└── HeadJoint  (根节点 skeleton)
    ├── JawJoint
    ├── Eye.L
    └── Eye.R
FaceMesh  (mesh + skin，与骨骼树同级挂在场景)
```

### 5.2 蒙皮 skin

`skin` 描述“顶点受哪些骨骼影响”：

```json
{
  "skins": [{
    "joints": [1, 2, 3, 4],
    "skeleton": 1,
    "inverseBindMatrices": 5
  }]
}
```

- `joints`：骨骼 node 索引数组；`skeleton`：骨骼树根 node；
- `inverseBindMatrices`（IBM）：每个 joint 一个 MAT4，数量必须与 `joints` 一致。
  它把顶点从全局绑定姿态变换到骨骼局部空间。本例骨骼绑定姿态只有平移，
  所以 IBM 就是平移取负；真实项目要从绑定姿态的全局矩阵求逆；
- 网格 primitive 增加两个属性：

```json
"attributes": {
  "POSITION": 0, "NORMAL": 1,
  "JOINTS_0": 2, "WEIGHTS_0": 3
}
```

- `JOINTS_0` 存的是 **skin.joints 数组下标**（0=Head, 1=Jaw, 2=Eye.L, 3=Eye.R），不是 node 索引；
- `WEIGHTS_0` 每顶点 4 个权重，必须归一化到和为 1；本例按面部区域用高斯函数手工分配：
  下颌区域归 Jaw，眼周归 Eye.L/Eye.R，其余归 Head。

### 5.3 动画

动画由时间轴 accessor + 若干 sampler/channel 组成：

```json
{
  "animations": [{
    "samplers": [{
      "input": 6, "output": 7, "interpolation": "LINEAR"
    }],
    "channels": [{
      "sampler": 0, "target": { "node": 2, "path": "rotation" }
    }]
  }]
}
```

- `input`：时间轴，SCALAR 浮点，带 min/max；
- `output`：关键帧值，`rotation` 为 VEC4 四元数 (x,y,z,w)，`translation` 为 VEC3；
- `channel.target.node` 指向要驱动的骨骼 node，`path` 为 `rotation` / `translation` / `scale`；
- 本例共 4 条通道：下颌旋转、下颌平移、左右眼旋转，2 秒循环。

### 5.4 常见坑

1. `JOINTS_0` 用骨骼数组下标，不是 node id，写错会导致蒙皮错位；
2. `WEIGHTS_0` 未归一化会让模型缩放/撕裂；
3. IBM 算错会导致模型“炸开”或整体偏移；
4. 四元数顺序是 x,y,z,w，不是 w,x,y,z；
5. 三角面绕序要逆时针（从 +Z 看），否则背面剔除后看不见脸；
6. 精细表情（微笑、眨眼、皱眉）更适合用 morph target / blendshape，
   骨骼适合下颌、眼球、舌头、眉毛等大块运动。

## 六、扩展到真实项目

- 用真实扫描替换阶段 1 的模拟数据，并在阶段 2 换成泊松重建；
- 用自动权重（热扩散、骨骼测距）替换本例的手工区域权重；
- 从 DCC 工具导出绑定姿态的全局矩阵来计算 IBM，而不是只处理平移；
- 增加 morph target：把表情基的 `POSITION` 增量写入 primitives.targets，
  再给网格 node 加 `path: "weights"` 的动画通道；
- 用 glTF-Transform 或 three.js `GLTFExporter` / `GLTFLoader` 做校验与可视化。

## 七、参考资料

- 点云转三角面模型：[zhangjialiang2007/PointCloundDemo](https://github.com/zhangjialiang2007/PointCloundDemo.git)
- 节点/骨骼/蒙皮/动画思路：[豆包对话](https://www.doubao.com/chat/38458828795651074?channel=dbweb_baidu_pz_pc_tw)
- 规范：Khronos glTF 2.0 Specification
