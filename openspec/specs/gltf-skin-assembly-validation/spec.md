# gltf-skin-assembly-validation Specification

## Purpose

把绑定姿态与权重数据组装为符合 glTF 2.0 规范的 Skin 结构，并在输出前执行合法性校验，保证结果可直接交给第二阶段动画生成使用。

## Requirements

### Requirement: glTF Skin 结构组装

系统 SHALL 输出包含 `skins` 数组的 glTF 2.0 文件；每个 skin SHALL 包含 `joints` 列表与 `inverseBindMatrices` accessor 引用，参与蒙皮的 primitive SHALL 增加 `skin` 字段，顶点属性 SHALL 包含 `JOINTS_0` 与 `WEIGHTS_0` 并指向有效的 bufferView 与 accessor。

#### Scenario: 输出包含完整 skin 引用

- **WHEN** 骨骼绑定与权重分配成功完成
- **THEN** 输出的 glTF 文件中每个蒙皮网格的 primitive 都引用一个 skin，且该 skin 的 joints 与逆绑定矩阵数量一致

#### Scenario: 顶点属性符合规范

- **WHEN** 调用方检查输出 glTF 的顶点属性
- **THEN** `JOINTS_0` 为非负整数索引属性、`WEIGHTS_0` 为浮点权重属性，且两者均通过 accessor 指向有效缓冲区

#### Scenario: 多骨骼链输出

- **WHEN** 拓扑计划包含父子骨骼链
- **THEN** joints 列表按稳定顺序包含链上所有骨骼，且 primitive 的 skin 引用与该列表一致

### Requirement: 输出前合法性校验

系统 SHALL 在输出文件前执行校验：骨骼树无环且父子关系正确、逆绑定矩阵数量与 joints 数量一致、所有 joint index 不越界、所有权重归一、绑定姿态渲染不发生扭曲或炸开。任一校验失败时，系统 SHALL 阻止输出并返回错误清单。

#### Scenario: 骨骼树成环

- **WHEN** 骨骼父子关系中存在环
- **THEN** 系统拒绝输出 glTF 并指出成环的骨骼 ID

#### Scenario: joint index 越界

- **WHEN** 顶点属性中的 joint index 超出 joints 列表范围
- **THEN** 系统拒绝输出 glTF 并指出越界的顶点与索引值

#### Scenario: 权重未归一

- **WHEN** 任一顶点的权重和不等于 1 或超出允许误差
- **THEN** 系统拒绝输出 glTF 并列出未归一顶点

#### Scenario: 绑定姿态渲染异常

- **WHEN** 在绑定姿态下渲染输出文件时模型发生扭曲或炸开
- **THEN** 系统拒绝输出并定位导致异常的骨骼或逆绑定矩阵

#### Scenario: 全部校验通过

- **WHEN** 所有校验项均通过
- **THEN** 系统输出带骨骼与蒙皮、可在绑定姿态下正确渲染的 glTF 文件

### Requirement: 输出不包含动画通道

本阶段输出的 glTF 文件 SHALL 不包含 animation channel 或 sampler；后续动画阶段 SHALL 基于本阶段输出的骨骼与蒙皮结构生成动画，而不是修改本阶段写入的动画数据。

#### Scenario: 检查动画数据

- **WHEN** 调用方读取本阶段输出的 glTF 文件
- **THEN** 文件中不存在动画通道，或 animations 数组为空

#### Scenario: 交给第二阶段

- **WHEN** 动画生成器加载本阶段输出文件
- **THEN** 动画生成器通过 joints 与 skin 引用找到骨骼并生成关键帧，不需要重新建立骨骼结构

### Requirement: 构建报告

系统 SHALL 随 glTF 输出返回结构化构建报告，至少包含拓扑来源、几何分析摘要、绑定姿态摘要、权重策略、校验结果与输出文件引用。

#### Scenario: 调用方审阅构建结果

- **WHEN** 接口返回成功
- **THEN** 调用方可以从报告中判断哪些约束来自语义描述、哪些来自几何推断，以及每项校验是否通过

#### Scenario: 校验失败后的反馈

- **WHEN** 接口返回失败
- **THEN** 报告包含失败校验项与可执行的修正提示，且不返回可被误用的半成品 glTF
