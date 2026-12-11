# gltf-animation-export Specification

## Purpose

把用户在时间线上创作的动画片段导出为符合 glTF 2.0 的单文件 `.glb` 或内嵌资源的 `.gltf`，保证骨骼节点、蒙皮与动画通道在导出后仍能被下游引擎正确播放。

## Requirements

### Requirement: 导出前置条件

系统 MUST 在骨架与至少一段动画片段就绪后才允许导出；当骨架未就绪、无任何片段或片段为空时 MUST 拒绝导出并说明原因。

#### Scenario: 无动画片段时拒绝导出
- **WHEN** 当前没有任何动画片段，用户点击导出
- **THEN** 系统拒绝导出并提示先创建至少一段动画

#### Scenario: 骨架未就绪时拒绝导出
- **WHEN** 当前没有可用骨架，用户点击导出
- **THEN** 系统拒绝导出并提示先完成骨架构建

### Requirement: 骨骼节点导出

系统 MUST 把骨架中的全部骨骼写入 glTF 的 `nodes`，保持骨骼层级关系；每个骨骼节点 MUST 带有相对于父节点的局部 TRS。

#### Scenario: 骨骼层级写入 nodes
- **WHEN** 用户导出一个含有根骨骼与若干子骨骼的骨架
- **THEN** 导出的 `nodes` 中包含全部骨骼节点，且子节点通过 `children` 正确挂在父节点下

### Requirement: 蒙皮数据导出

系统 MUST 生成 `skins`，其中 `joints` 数组 MUST 列出参与蒙皮的骨骼节点索引，`inverseBindMatrices` MUST 提供与 `joints` 对应的逆绑定矩阵；网格 MUST 携带 `JOINTS_0` 与 `WEIGHTS_0` 顶点属性。

#### Scenario: 生成 joints 与逆绑定矩阵
- **WHEN** 用户导出带蒙皮网格的骨架动画
- **THEN** `skins` 中的 `joints` 与 `inverseBindMatrices` 数量一致，且矩阵与骨骼绑定姿态对应

#### Scenario: 网格携带蒙皮顶点属性
- **WHEN** 导出完成并重新载入
- **THEN** 网格几何包含 `JOINTS_0` 与 `WEIGHTS_0`，可用于骨骼蒙皮渲染

### Requirement: 动画通道与采样器导出

系统 MUST 把每段片段写入 `animations`，每个动画 MUST 至少包含一个 channel；每个 channel MUST 指向一个骨骼节点与目标（translation / rotation / scale），并引用一个采样器；采样器 MUST 提供按时间排序的时间序列与对应值序列。

#### Scenario: 单段动画导出为多通道
- **WHEN** 用户导出一段包含多根骨骼旋转关键帧的动画
- **THEN** `animations` 中该动画包含多条 channel，每条 channel 指向对应骨骼节点与 rotation 目标，并引用各自的采样器

#### Scenario: 多段动画分别导出
- **WHEN** 用户同时导出 `idle`、`walk`、`run`、`jump` 四段片段
- **THEN** `animations` 中包含四个动画，每个动画名称对应片段名称且内容相互独立

#### Scenario: 根位移作为平移通道导出
- **WHEN** 片段包含根骨骼的位移关键帧
- **THEN** 导出结果中该骨骼存在目标为 translation 的 channel，采样器值序列与关键帧一致

### Requirement: glTF 与 GLB 输出格式

系统 SHALL 支持导出单文件 `.glb`，并 MAY 支持导出以 JSON 描述并内嵌二进制资源的 `.gltf`；两种格式 MUST 包含相同的骨骼、蒙皮与动画数据。

#### Scenario: 导出 GLB
- **WHEN** 用户选择导出 `.glb`
- **THEN** 系统生成包含 `nodes`、`skins`、`meshes`（含蒙皮属性）与 `animations` 的单个二进制文件

#### Scenario: 导出内嵌 GLTF
- **WHEN** 用户选择导出 `.gltf`
- **THEN** 系统生成 JSON 文件，其缓冲区以 `data:` URI 内嵌，内容与 GLB 等价

### Requirement: 导出结果可回读校验

系统 SHOULD 在导出后支持用加载器回读导出结果，并确认 `animations`、`skins`、`JOINTS_0`、`WEIGHTS_0` 与关键帧数值正确；回读发现问题时 MUST 提示用户。

#### Scenario: 回读校验通过
- **WHEN** 用户导出一段动画后执行回读
- **THEN** 加载结果中的动画数量、通道目标与采样器时间序列与导出前一致

#### Scenario: 回读发现问题
- **WHEN** 回读发现动画缺失或蒙皮属性缺失
- **THEN** 系统提示导出结果存在问题，并说明缺失项
