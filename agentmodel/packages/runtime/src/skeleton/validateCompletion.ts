import type {
  ExistingNodeInfo,
  NodeMappingReport,
  SkeletonTree,
  ValidationIssue,
  ValidationReport,
} from "./types";
import { validateSkeletonOutput, type ValidateSkeletonOutputInput } from "./validate";

export interface ValidateCompletionInput extends ValidateSkeletonOutputInput {
  tree: SkeletonTree;
  locks: ExistingNodeInfo[];
  mapping: NodeMappingReport;
}

type JsonNode = {
  name?: string;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  children?: number[];
};

function sameArray(a: number[] | undefined, b: number[] | undefined, fallback: number[]): boolean {
  const left = a ?? fallback;
  const right = b ?? fallback;
  return left.length === right.length && left.every((value, index) => Math.abs(value - right[index]) < 1e-6);
}

/** 在基础校验之上增加锁定节点不变与节点映射完整性检查。 */
export function validateCompletionOutput(input: ValidateCompletionInput): ValidationReport {
  const report = validateSkeletonOutput(input);
  const issues: ValidationIssue[] = [...report.issues];
  const jsonNodes = Array.isArray(input.gltf.nodes) ? input.gltf.nodes as JsonNode[] : [];
  const parentByChild = new Map<number, number>();
  jsonNodes.forEach((node, parent) => {
    (node.children ?? []).forEach((child) => parentByChild.set(child, parent));
  });

  const altered = input.locks.filter((lock) => {
    const node = jsonNodes[lock.index];
    if (!node) return true;
    return node.name !== lock.name
      || !sameArray(node.translation, lock.translation, [0, 0, 0])
      || !sameArray(node.rotation, lock.rotation, [0, 0, 0, 1])
      || !sameArray(node.scale, lock.scale, [1, 1, 1])
      || (parentByChild.get(lock.index) ?? null) !== lock.parentIndex;
  });
  report.checks.lockedNodesUnchanged = altered.length === 0;
  if (altered.length) {
    issues.push({
      code: "LOCKED_NODE_ALTERED",
      message: `${altered.length} 个已有节点被改写`,
      detail: altered.map((node) => node.id).join("、"),
    });
  }

  const preservedIds = new Set(input.mapping.preserved.map((item) => item.id));
  const mappingComplete = input.locks.every((lock) => preservedIds.has(lock.id))
    && input.mapping.preserved.length === input.locks.length
    && input.mapping.added.every((item) => input.tree.bones.some((bone) => bone.id === item.id));
  report.checks.nodeMappingComplete = mappingComplete;
  if (!mappingComplete) {
    issues.push({ code: "NODE_MAPPING_INCOMPLETE", message: "节点索引映射未覆盖全部保留节点或新增节点" });
  }

  return { passed: issues.length === 0, checks: report.checks, issues };
}
