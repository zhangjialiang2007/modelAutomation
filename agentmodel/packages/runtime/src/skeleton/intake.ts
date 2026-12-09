import { NodeIO, type Document, type Node as GltfNode } from "@gltf-transform/core";
import { invertMatrix } from "./matrix";
import type {
  BoneRole,
  ExistingBoneInfo,
  ExistingNodeInfo,
  ExistingSkeleton,
  Mat4,
  SourceGltfInput,
  Vec3,
  Vec4,
  VertexWeights,
} from "./types";

/** 从节点名称推断角色；无法确定时返回 custom。 */
export function roleFromNodeName(name: string): BoneRole {
  const text = name.toLowerCase();
  if (/tail|尾/.test(text)) return "tailBase";
  if (/front|前肢/.test(text)) return text.includes("left") || /左/.test(text) ? "frontLeft" : "frontRight";
  if (/hind|后肢|后腿/.test(text)) return text.includes("left") || /左/.test(text) ? "hindLeft" : "hindRight";
  if (/head|头/.test(text)) return "head";
  if (/neck|颈/.test(text)) return "neck";
  if (/chest|胸/.test(text)) return "chest";
  if (/hips|pelvis|髋/.test(text)) return "hips";
  if (/spine|torso|躯干|身体/.test(text)) return "spine";
  if (/root|根/.test(text)) return "root";
  if (/base|基座/.test(text)) return "base";
  if (/left.*arm|arm.*left|左.*臂/.test(text)) return "leftArm";
  if (/right.*arm|arm.*right|右.*臂/.test(text)) return "rightArm";
  if (/left.*leg|leg.*left|左.*腿/.test(text)) return "leftLeg";
  if (/right.*leg|leg.*right|右.*腿/.test(text)) return "rightLeg";
  return "custom";
}

/** 把请求中的源 glTF 输入读取为文档对象。 */
export async function readSourceDocument(source: SourceGltfInput): Promise<Document> {
  const io = new NodeIO();
  if (typeof source === "string") {
    const bytes = Uint8Array.from(Buffer.from(source, "base64"));
    return io.readBinary(bytes);
  }
  if (source instanceof Uint8Array) return io.readBinary(source);
  if (source instanceof ArrayBuffer) return io.readBinary(new Uint8Array(source));
  const resources: Record<string, Uint8Array> = {};
  if (source.bin) resources["buffer.bin"] = source.bin;
  return io.readJSON({ json: source.json as never, resources: resources as never });
}

function idForNode(node: GltfNode, index: number): string {
  return node.getName() || `node-${index}`;
}

/** 从源 glTF 文档提取锁定节点、骨骼与已有蒙皮权重。 */
export function extractExistingSkeleton(document: Document): ExistingSkeleton {
  const nodes = document.getRoot().listNodes();
  const nodeIds = new Map<GltfNode, string>();
  const nodeIndices = new Map<GltfNode, number>();
  nodes.forEach((node, index) => {
    nodeIds.set(node, idForNode(node, index));
    nodeIndices.set(node, index);
  });

  const nodeInfos: ExistingNodeInfo[] = nodes.map((node, index) => {
    const parent = node.getParentNode();
    return {
      id: nodeIds.get(node)!,
      name: node.getName(),
      index,
      parentIndex: parent ? nodeIndices.get(parent) ?? null : null,
      translation: [...node.getTranslation()] as Vec3,
      rotation: [...node.getRotation()] as Vec4,
      scale: [...node.getScale()] as Vec3,
    };
  });

  const bones: ExistingBoneInfo[] = [];
  document.getRoot().listSkins().forEach((skin) => {
    const ibmAccessor = skin.getInverseBindMatrices();
    const ibmArray = ibmAccessor?.getArray() as Float32Array | undefined;
    skin.listJoints().forEach((joint, jointIndex) => {
      const worldMatrix = [...joint.getWorldMatrix()] as Mat4;
      const stored = ibmArray ? Array.from(ibmArray.slice(jointIndex * 16, jointIndex * 16 + 16)) : null;
      const inverseBindMatrix = stored ?? invertMatrix(worldMatrix);
      if (!inverseBindMatrix) throw new Error(`骨骼 ${nodeIds.get(joint)} 的世界矩阵不可逆`);
      const parent = joint.getParentNode();
      const parentId = parent && skin.listJoints().includes(parent) ? nodeIds.get(parent)! : null;
      bones.push({
        id: nodeIds.get(joint)!,
        role: roleFromNodeName(joint.getName()),
        parentId,
        nodeIndex: nodeIndices.get(joint)!,
        localTranslation: [...joint.getTranslation()] as Vec3,
        localRotation: [...joint.getRotation()] as Vec4,
        localScale: [...joint.getScale()] as Vec3,
        worldMatrix,
        inverseBindMatrix,
      });
    });
  });

  return { nodes: nodeInfos, bones, weights: extractExistingWeights(document) };
}

/** 按网格顺序读取已有 JOINTS_0 / WEIGHTS_0；没有权重数据时返回 undefined。 */
function extractExistingWeights(document: Document) {
  const vertices: VertexWeights[] = [];
  let foundSkinWeights = false;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute("POSITION");
      if (!position) continue;
      const joints = primitive.getAttribute("JOINTS_0");
      const weights = primitive.getAttribute("WEIGHTS_0");
      if (!joints || !weights) continue;
      foundSkinWeights = true;
      const jointArray = joints.getArray() as ArrayLike<number>;
      const weightArray = weights.getArray() as ArrayLike<number>;
      for (let vertex = 0; vertex < position.getCount(); vertex++) {
        const offset = vertex * 4;
        const indices: [number, number, number, number] = [
          jointArray[offset] ?? 0,
          jointArray[offset + 1] ?? 0,
          jointArray[offset + 2] ?? 0,
          jointArray[offset + 3] ?? 0,
        ];
        const rawWeights: [number, number, number, number] = [
          weightArray[offset] ?? 0,
          weightArray[offset + 1] ?? 0,
          weightArray[offset + 2] ?? 0,
          weightArray[offset + 3] ?? 0,
        ];
        const total = rawWeights.reduce((sum, value) => sum + value, 0);
        if (total > 1e-8) {
          vertices.push({
            indices,
            weights: [
              rawWeights[0] / total,
              rawWeights[1] / total,
              rawWeights[2] / total,
              rawWeights[3] / total,
            ],
            count: 4,
          });
        } else {
          vertices.push({ indices: [0, 0, 0, 0], weights: [1, 0, 0, 0], count: 1 });
        }
      }
    }
  }
  if (!foundSkinWeights) return undefined;
  return { vertices, threshold: 0, fallbackCount: 0, trimmedCount: 0 };
}
