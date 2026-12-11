# quadruped-topology-planning Specification

## Purpose

让系统把四足生物描述翻译为稳定的四足骨骼拓扑，并推导缺失的四肢与尾巴骨骼，避免把猫、狗等模型误判成人形或机械结构。

## Requirements

### Requirement: 识别四足生物类别

系统 SHALL 从描述或几何证据识别四足生物类别；当描述明确包含猫、狗、四足或尾巴等语义时，系统 MUST NOT 仅因出现“头”等通用词而归类为人形。

#### Scenario: 猫的补全描述

- **WHEN** 调用方提交描述 `猫，补全四肢和尾巴`
- **THEN** 系统识别类别为四足生物，而不是人形或机械结构

#### Scenario: 仅出现通用部位词

- **WHEN** 描述为 `给猫补一根尾巴`
- **THEN** 系统仍按四足生物处理，而不是按人形处理

### Requirement: 四足目标拓扑

系统 SHALL 为四足生物提供稳定目标拓扑：`root → spine → chest → neck → head`、`chest → frontLeft / frontRight`、`spine → hips → hindLeft / hindRight`、`hips → tailBase → tailTip`。每条骨骼 SHALL 记录父骨骼与预期功能。

#### Scenario: 完整四足拓扑

- **WHEN** 系统规划一只完整猫的骨架
- **THEN** 输出包含根骨、脊柱、胸腔、颈、头、两条前肢、两条后肢以及尾根和尾尖，并符合上述父子关系

#### Scenario: 四肢与尾巴功能标注

- **WHEN** 调用方查看拓扑计划
- **THEN** 每条新增骨骼都有预期功能说明，前肢、后肢与尾巴可被区分

### Requirement: 只规划缺失角色

系统 SHALL 在补全请求中只规划差异分析给出的缺失角色，并将它们挂接到目标拓扑中已存在或可推导的合法父节点；系统 MUST NOT 重新创建已锁定的骨骼。

#### Scenario: 已有头部时补四肢和尾巴

- **WHEN** 猫模型已有头部节点，请求补全四肢和尾巴
- **THEN** 拓扑计划只新增头部以外的缺失骨骼，并把头部保留为已完成角色

#### Scenario: 只补尾巴

- **WHEN** 猫模型已有完整四足但没有尾巴，请求补全尾巴
- **THEN** 拓扑计划只新增 `tailBase` 与 `tailTip`

### Requirement: 语义先验与几何证据

系统 SHALL 在几何证据不足时按四足生物先验规划缺失骨骼，并在报告中标记其来源为语义推断；当几何证据与四足类别明显冲突时，系统 SHALL 报告冲突。

#### Scenario: 几何只显示头部

- **WHEN** 模型几何仅能识别出头部部件
- **THEN** 系统仍按四足先验规划四肢与尾巴，并标记这些约束来源为语义推断

#### Scenario: 几何显示为机械连杆

- **WHEN** 几何分析主要识别连杆与转轴部件，而描述为猫
- **THEN** 系统报告语义与几何冲突并停止生成拓扑
