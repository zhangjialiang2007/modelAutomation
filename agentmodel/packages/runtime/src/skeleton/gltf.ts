import { Accessor, Document, NodeIO, type Node as GltfNode } from "@gltf-transform/core";
import type {
  BindPose,
  OutputFormat,
  SkeletonMeshInput,
  SkeletonTree,
  WeightData,
} from "./types";

export interface AssembleGltfInput {
  meshes: SkeletonMeshInput[];
  tree: SkeletonTree;
  bindPose: BindPose;
  weights: WeightData;
  format: OutputFormat;
}

export interface AssembledGltf {
  glb?: Uint8Array;
  gltfJson?: string;
  bin?: Uint8Array;
  /** 用于校验门禁的 glTF JSON 对象。 */
  json: Record<string, unknown>;
}

/** 把骨骼、绑定姿态与权重组装为 glTF 2.0 Skin 结构。 */
export async function assembleGltf(input: AssembleGltfInput): Promise<AssembledGltf> {
  const document = new Document();
  const buffer = document.createBuffer("skeleton-buffer");
  const scene = document.createScene("SkeletonScene");
  const io = new NodeIO();

  // 骨骼节点按 joints 顺序创建，父子关系直接映射为 glTF 节点层级。
  const jointNodes = new Map<string, GltfNode>();
  input.tree.bones.forEach((bone) => {
    const bind = input.bindPose.bones.find((item) => item.id === bone.id);
    if (!bind) throw new Error(`骨骼 ${bone.id} 缺少绑定姿态`);
    const node = document.createNode(bone.name)
      .setTranslation(bind.localTranslation)
      .setRotation(bind.localRotation)
      .setScale(bind.localScale);
    jointNodes.set(bone.id, node);
  });
  input.tree.bones.forEach((bone) => {
    const node = jointNodes.get(bone.id)!;
    if (bone.parentId) {
      jointNodes.get(bone.parentId)?.addChild(node);
    } else {
      scene.addChild(node);
    }
  });

  const inverseBindMatrices = new Float32Array(input.bindPose.bones.length * 16);
  input.bindPose.bones.forEach((bone, index) => {
    inverseBindMatrices.set(bone.inverseBindMatrix, index * 16);
  });
  const inverseBindAccessor = document.createAccessor("inverseBindMatrices", buffer)
    .setType(Accessor.Type.MAT4)
    .setArray(inverseBindMatrices);
  const skin = document.createSkin("SkeletonSkin")
    .setInverseBindMatrices(inverseBindAccessor);
  input.tree.bones.forEach((bone) => skin.addJoint(jointNodes.get(bone.id)!));

  let weightOffset = 0;
  input.meshes.forEach((mesh, meshIndex) => {
    const vertexCount = Math.floor(mesh.positions.length / 3);
    const positionAccessor = document.createAccessor(`positions-${meshIndex}`, buffer)
      .setType(Accessor.Type.VEC3)
      .setArray(new Float32Array(mesh.positions));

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

    const jointsAccessor = document.createAccessor(`joints-${meshIndex}`, buffer)
      .setType(Accessor.Type.VEC4)
      .setArray(jointIndices);
    const weightsAccessor = document.createAccessor(`weights-${meshIndex}`, buffer)
      .setType(Accessor.Type.VEC4)
      .setArray(vertexWeights);

    const indices = mesh.indices
      ? new Uint16Array(mesh.indices)
      : Uint16Array.from({ length: vertexCount }, (_, index) => index);
    const indicesAccessor = document.createAccessor(`indices-${meshIndex}`, buffer)
      .setType(Accessor.Type.SCALAR)
      .setArray(indices);

    const primitive = document.createPrimitive()
      .setAttribute("POSITION", positionAccessor)
      .setAttribute("JOINTS_0", jointsAccessor)
      .setAttribute("WEIGHTS_0", weightsAccessor)
      .setIndices(indicesAccessor)
      // glTF 2.0 标准把 skin 放在节点上；extras 保留契约要求的 primitive 级引用。
      .setExtras({ skin: 0 });
    const gltfMesh = document.createMesh(mesh.name || `mesh-${meshIndex}`).addPrimitive(primitive);
    scene.addChild(document.createNode(`${mesh.name || "mesh"}-skinned`).setMesh(gltfMesh).setSkin(skin));
  });

  const jsonDocument = await io.writeJSON(document);
  const json = jsonDocument.json as unknown as Record<string, unknown>;
  if (input.format === "glb") {
    return { glb: await io.writeBinary(document), json };
  }
  const resources = Object.values(jsonDocument.resources);
  return {
    gltfJson: JSON.stringify(json),
    bin: resources[0],
    json,
  };
}
