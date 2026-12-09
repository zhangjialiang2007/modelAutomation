import { Accessor, NodeIO, type Document, type Node as GltfNode, type Skin } from "@gltf-transform/core";
import { assembleGltf, type AssembledGltf } from "./gltf";
import { readSourceDocument } from "./intake";
import type {
  BindPose,
  ExistingSkeleton,
  NodeMappingReport,
  OutputFormat,
  SkeletonMeshInput,
  SkeletonTree,
  SourceGltfInput,
  WeightData,
} from "./types";

export interface AssembleCompletionInput {
  sourceGltf: SourceGltfInput;
  existing: ExistingSkeleton;
  meshes: SkeletonMeshInput[];
  tree: SkeletonTree;
  bindPose: BindPose;
  weights: WeightData;
  format: OutputFormat;
}

export interface AssembledCompletion extends AssembledGltf {
  nodeMapping: NodeMappingReport;
}

function getBuffer(document: Document) {
  return document.getRoot().listBuffers()[0] ?? document.createBuffer("skeleton-buffer");
}

/** 在源 glTF 文档上追加骨骼节点，保持原节点索引不变。 */
export async function assembleCompletionGltf(input: AssembleCompletionInput): Promise<AssembledCompletion> {
  const document = await readSourceDocument(input.sourceGltf);
  const buffer = getBuffer(document);
  const scenes = document.getRoot().listScenes();
  const scene = scenes[0] ?? document.createScene("SkeletonScene");
  const existingNodes = document.getRoot().listNodes();
  const nodeIndices = new Map<GltfNode, number>();
  existingNodes.forEach((node, index) => nodeIndices.set(node, index));

  const existingById = new Map(input.existing.bones.map((bone) => [bone.id, bone]));
  const jointNodes = new Map<string, GltfNode>();
  const addedNodes: Array<{ id: string; node: GltfNode }> = [];

  input.tree.bones.forEach((bone) => {
    const preserved = existingById.get(bone.id);
    if (preserved) {
      const node = existingNodes[preserved.nodeIndex];
      if (!node) throw new Error(`已有骨骼 ${bone.id} 的节点索引 ${preserved.nodeIndex} 不存在`);
      jointNodes.set(bone.id, node);
      return;
    }
    const bind = input.bindPose.bones.find((item) => item.id === bone.id);
    if (!bind) throw new Error(`新增骨骼 ${bone.id} 缺少绑定姿态`);
    const node = document.createNode(bone.name)
      .setTranslation(bind.localTranslation)
      .setRotation(bind.localRotation)
      .setScale(bind.localScale);
    jointNodes.set(bone.id, node);
    addedNodes.push({ id: bone.id, node });
  });

  input.tree.bones.forEach((bone) => {
    const node = jointNodes.get(bone.id)!;
    if (existingById.has(bone.id)) return;
    const parent = bone.parentId ? jointNodes.get(bone.parentId) : undefined;
    if (parent) parent.addChild(node);
    else scene.addChild(node);
  });

  const skins = document.getRoot().listSkins();
  const skin: Skin = skins[0] ?? document.createSkin("SkeletonSkin");
  addedNodes.forEach(({ node }) => skin.addJoint(node));

  const inverseBindMatrices = new Float32Array(input.bindPose.bones.length * 16);
  input.bindPose.bones.forEach((bone, index) => inverseBindMatrices.set(bone.inverseBindMatrix, index * 16));
  skin.setInverseBindMatrices(
    document.createAccessor("inverseBindMatrices", buffer)
      .setType(Accessor.Type.MAT4)
      .setArray(inverseBindMatrices),
  );

  let weightOffset = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute("POSITION");
      if (!position) continue;
      const vertexCount = position.getCount();
      const jointIndices = new Uint16Array(vertexCount * 4);
      const vertexWeights = new Float32Array(vertexCount * 4);
      for (let vertex = 0; vertex < vertexCount; vertex++) {
        const weights = input.weights.vertices[weightOffset + vertex];
        for (let slot = 0; slot < 4; slot++) {
          jointIndices[vertex * 4 + slot] = weights.indices[slot];
          vertexWeights[vertex * 4 + slot] = weights.weights[slot];
        }
      }
      weightOffset += vertexCount;
      primitive.setAttribute(
        "JOINTS_0",
        document.createAccessor("joints-completion", buffer)
          .setType(Accessor.Type.VEC4)
          .setArray(jointIndices),
      );
      primitive.setAttribute(
        "WEIGHTS_0",
        document.createAccessor("weights-completion", buffer)
          .setType(Accessor.Type.VEC4)
          .setArray(vertexWeights),
      );
      primitive.setExtras({ skin: 0 });
    }
  }

  document.getRoot().listNodes().forEach((node) => {
    if (node.getMesh()) node.setSkin(skin);
  });

  const nodeMapping: NodeMappingReport = {
    preserved: existingNodes.map((node) => ({ id: node.getName() || `node-${nodeIndices.get(node)}`, index: nodeIndices.get(node)! })),
    added: addedNodes.map(({ id, node }) => ({ id, index: nodeIndices.get(node) ?? document.getRoot().listNodes().indexOf(node) })),
  };

  document.getRoot().listAnimations().forEach((animation) => animation.dispose());

  const io = new NodeIO();
  const jsonDocument = await io.writeJSON(document);
  const json = jsonDocument.json as unknown as Record<string, unknown>;
  if (input.format === "glb") {
    return { glb: await io.writeBinary(document), json, nodeMapping };
  }
  const resources = Object.values(jsonDocument.resources);
  return {
    gltfJson: JSON.stringify(json),
    bin: resources[0],
    json,
    nodeMapping,
  };
}

/** 放弃节点索引稳定时使用既有从零组装路径。 */
export async function assembleCompletionFresh(input: Omit<AssembleCompletionInput, "sourceGltf" | "existing">) {
  return assembleGltf(input);
}
