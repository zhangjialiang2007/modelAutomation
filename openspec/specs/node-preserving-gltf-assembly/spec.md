# node-preserving-gltf-assembly Specification

## Purpose

在输出 glTF 时复用已有节点并追加新节点，保持节点索引映射稳定，避免外部对原有节点 ID 或索引的引用因补全骨骼而失效。

## Requirements

### Requirement: 保持已有节点身份

系统 SHALL 保持已有节点的 ID、名称、父节点关系与在节点数组中的索引位置不变；新增节点 SHALL 追加到既有节点之后。

#### Scenario: 头部节点索引不变

- **WHEN** 补全已有头部节点的猫并输出 GLB
- **THEN** 头部节点的索引、名称与父节点关系与输入文件一致

#### Scenario: 新节点追加

- **WHEN** 系统新增四肢与尾巴骨骼
- **THEN** 新骨骼节点出现在所有原始节点之后，不插入或替换原节点

### Requirement: Skin joints 映射

系统 SHALL 在 skin 的 joints 列表中先按原顺序包含已有骨骼，再追加新增骨骼；逆绑定矩阵 SHALL 与 joints 顺序一一对应。

#### Scenario: 旧骨骼顺序保持

- **WHEN** 输入文件已有头部骨骼，补全后输出 skin
- **THEN** 头部骨骼在 joints 中的索引与补全前一致，新增骨骼位于其后

#### Scenario: 矩阵数量一致

- **WHEN** 补全完成后输出 glTF
- **THEN** 逆绑定矩阵数量等于 joints 数量，且第 i 个矩阵对应第 i 个关节

### Requirement: 补全输出校验

系统 SHALL 在输出前校验已有节点未被改写、骨骼树无环、父子关系正确、joint index 不越界、权重归一、绑定姿态不扭曲且不包含动画通道；任一失败 SHALL 阻止输出。

#### Scenario: 原节点被改写

- **WHEN** 输出中已有节点的名称或父节点与输入不一致
- **THEN** 系统拒绝输出并返回指出该节点的错误

#### Scenario: 全部校验通过

- **WHEN** 原节点保持不变且新增骨骼全部通过校验
- **THEN** 系统输出带骨骼与蒙皮、可在绑定姿态下渲染的 glTF

### Requirement: 节点映射报告

系统 SHALL 随输出返回节点索引映射，至少包含保留节点、新增节点与输出文件引用。

#### Scenario: 调用方核对映射

- **WHEN** 调用方读取补全报告
- **THEN** 可以确认每个原节点在输出中的索引以及每个新增节点的索引
