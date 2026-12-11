import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  applyStructureFeedback,
  createGeneratedClip,
  describeRoles,
  hasArmStructureFallback,
  type BoneRestTransform,
  type ClipContext,
} from './animation';
import {
  clipDataToThree,
  exportModelWithClips,
  readbackAnimations,
  type AnimationReadback,
} from './animationExport';
import { evaluateClipAtTime } from './animationModel';
import { buildAutoRig } from './autorig';
import type { WeightScan } from './animationValidation';
import { roleForBone } from './boneRoles';
import {
  createDefaultTuning,
  type AnimationClipData,
  type AnimationPlan,
  type AnimationTarget,
  type AnimationTuning,
  type ModelAnimationInfo,
  type ModelBoneInfo,
  type ModelInfo,
  type ModelNodeInfo,
  type ModelSkinInfo,
  type SkeletonPlan,
  type SkeletonRole,
  type SkeletonStructure,
} from './types';

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

interface RestTransform {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

interface OriginalMesh {
  parent: THREE.Object3D;
  mesh: THREE.Mesh;
  index: number;
}

export interface SkeletonMeshPayload {
  name: string;
  positions: number[];
  groups: Array<{ name?: string; indices: number[] }>;
  indices?: number[];
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      material.forEach((item) => item.dispose());
    } else {
      material?.dispose();
    }
  });
}

function createLabelSprite(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = 'rgba(10, 15, 30, 0.82)';
    context.fillRect(0, 0, 256, 64);
    context.fillStyle = '#93c5fd';
    context.font = 'bold 26px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, 128, 32);
  }
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }),
  );
  sprite.scale.set(0.62, 0.155, 1);
  return sprite;
}

export class ModelViewer {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly clock = new THREE.Clock();
  private readonly loader = new GLTFLoader();
  private readonly resizeObserver: ResizeObserver;

  private mixer: THREE.AnimationMixer | null = null;
  private currentAction: THREE.AnimationAction | null = null;
  /** 当前动作是否循环，供「开始」重建 Action 时复用。 */
  private currentLoop = true;
  /** 当前播放速度，复位后重新开始时保持原速度。 */
  private currentSpeed = 1;
  private modelRoot: THREE.Group | null = null;
  private sourceGltfBuffer: ArrayBuffer | null = null;
  private modelName = '';
  private modelScale = 1;
  private bones: THREE.Bone[] = [];
  private clips: THREE.AnimationClip[] = [];
  private generatedClip: THREE.AnimationClip | null = null;
  private nodes: ModelNodeInfo[] = [];
  private boneDetails: ModelBoneInfo[] = [];
  private skins: ModelSkinInfo[] = [];
  private animations: ModelAnimationInfo[] = [];
  private readonly skinnedBoneIds = new Set<string>();
  private readonly boneRest = new Map<THREE.Bone, RestTransform>();
  private readonly initialPosition = new THREE.Vector3();
  private readonly initialQuaternion = new THREE.Quaternion();
  private readonly initialScale = new THREE.Vector3(1, 1, 1);
  private autoRigged = false;
  /** 自动骨架当前使用的绑定姿态，用于识别 T/A 切换后是否需要真正重建。 */
  private autoRigBindPose: 'T' | 'A' | null = null;
  private readonly originalMeshes: OriginalMesh[] = [];
  private structure: SkeletonStructure | null = null;
  private skeletonHelper: THREE.Group | null = null;
  private pausedForSkeleton = false;
  private frameId = 0;

  private get skeletonReady(): boolean {
    return this.skinnedBoneIds.size > 0;
  }

  constructor(container: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.className = 'viewer-canvas';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0a0f1e');

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    this.camera.position.set(2.4, 1.6, 3.2);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 1, 0);

    this.scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 2.2));

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(4, 6, 4);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x818cf8, 1.2);
    fillLight.position.set(-4, 2, -3);
    this.scene.add(fillLight);

    this.scene.add(new THREE.GridHelper(20, 20, 0x334155, 0x1e293b));

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.frameId = requestAnimationFrame(this.animate);
  }

  private readonly animate = (): void => {
    this.frameId = requestAnimationFrame(this.animate);
    this.mixer?.update(this.clock.getDelta());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private resize(): void {
    const { clientWidth, clientHeight } = this.container;
    if (!clientWidth || !clientHeight) return;
    this.camera.aspect = clientWidth / clientHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(clientWidth, clientHeight, false);
  }

  async loadFromFile(file: File): Promise<void> {
    const extension = file.name.toLowerCase().split('.').pop();
    if (extension !== 'glb' && extension !== 'gltf') {
      throw new Error('仅支持 .glb 或 .gltf 文件');
    }

    const data = extension === 'glb' ? await file.arrayBuffer() : await file.text();
    this.sourceGltfBuffer = extension === 'glb' ? data as ArrayBuffer : null;
    const gltf = await new Promise<GLTF>((resolve, reject) => {
      this.loader.parse(data, '', resolve, reject);
    });

    this.applyModel(gltf.scene, gltf.animations, file.name);
  }

  /** 提取当前模型几何，供可选验证入口调用正式骨骼构建接口。 */
  getMeshInputs(maxVerticesPerMesh = 5000): SkeletonMeshPayload[] {
    if (!this.modelRoot) return [];
    this.modelRoot.updateMatrixWorld(true);
    const result: SkeletonMeshPayload[] = [];
    const vertex = new THREE.Vector3();

    this.modelRoot.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
      const attribute = mesh.geometry?.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!attribute) return;

      const total = attribute.count;
      const step = Math.max(1, Math.ceil(total / maxVerticesPerMesh));
      const positions: number[] = [];
      const indices: number[] = [];
      for (let source = 0; source < total; source += step) {
        vertex.fromBufferAttribute(attribute, source).applyMatrix4(mesh.matrixWorld);
        positions.push(vertex.x, vertex.y, vertex.z);
        indices.push(indices.length);
      }
      if (!positions.length) return;

      result.push({
        name: mesh.name || `mesh-${result.length}`,
        positions,
        indices,
        groups: [{ name: mesh.name || `mesh-${result.length}`, indices }],
      });
    });
    return result;
  }

  /** 提取补全所需字段；已有节点角色由后端从源 glTF 名称推断。 */
  getCompletionPayload(): {
    sourceGltfBase64?: string;
    existingSkeleton: { nodes: unknown[]; bones: Array<{ id: string; role: 'custom' }> };
    preserveNodeIndices: boolean;
  } {
    const sourceGltfBase64 = this.sourceGltfBuffer
      ? this.arrayBufferToBase64(this.sourceGltfBuffer)
      : undefined;
    return {
      sourceGltfBase64,
      existingSkeleton: {
        nodes: [],
        bones: this.bones.map((bone) => ({ id: bone.name, role: 'custom' as const })),
      },
      preserveNodeIndices: Boolean(sourceGltfBase64),
    };
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  private registerBone(bone: THREE.Bone): void {
    if (this.bones.some((item) => item.uuid === bone.uuid)) return;
    this.bones.push(bone);
    this.boneRest.set(bone, {
      position: bone.position.clone(),
      quaternion: bone.quaternion.clone(),
      scale: bone.scale.clone(),
    });
  }

  /** 从当前场景树重建节点、骨骼、蒙皮与内置动画信息。 */
  private collectModelInfo(root: THREE.Group, clips: THREE.AnimationClip[]): void {
    this.bones = [];
    this.boneRest.clear();
    this.nodes = [];
    this.skins = [];
    this.animations = [];
    this.skinnedBoneIds.clear();

    root.traverse((object) => {
      this.nodes.push({
        id: object.uuid,
        name: object.name || '(未命名)',
        type: object.type,
        parent: object.parent ? object.parent.name || '(未命名)' : null,
        children: object.children.map((child) => child.name || '(未命名)'),
        position: object.position.toArray() as [number, number, number],
        quaternion: object.quaternion.toArray() as [number, number, number, number],
        scale: object.scale.toArray() as [number, number, number],
      });

      const bone = object as THREE.Bone;
      if (bone.isBone) this.registerBone(bone);
    });

    root.traverse((object) => {
      const mesh = object as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh || !mesh.skeleton) return;

      const skeleton = mesh.skeleton;
      const skeletonBones = new Set(skeleton.bones);
      const skeletonRoot = skeleton.bones.find(
        (bone) => !bone.parent || !skeletonBones.has(bone.parent as THREE.Bone),
      );
      this.skins.push({
        mesh: mesh.name || '(未命名)',
        root: skeletonRoot?.name ?? null,
        bones: skeleton.bones.map((bone) => bone.name || '(未命名)'),
      });

      skeleton.bones.forEach((bone) => {
        this.skinnedBoneIds.add(bone.uuid);
        this.registerBone(bone);
      });
    });

    this.boneDetails = this.bones.map((bone) => ({
      name: bone.name || '(未命名)',
      parent: bone.parent && (bone.parent as THREE.Bone).isBone ? bone.parent.name : null,
      children: bone.children
        .filter((child) => (child as THREE.Bone).isBone)
        .map((child) => child.name || '(未命名)'),
      restPosition: bone.position.toArray() as [number, number, number],
      restQuaternion: bone.quaternion.toArray() as [number, number, number, number],
      skinned: this.skinnedBoneIds.has(bone.uuid),
    }));

    this.animations = clips.map((clip) => ({
      name: clip.name || '(未命名)',
      duration: clip.duration,
      tracks: clip.tracks.length,
      targets: Array.from(
        new Set(
          clip.tracks.map((track) => {
            try {
              return THREE.PropertyBinding.parseTrackName(track.name).nodeName || '(根节点)';
            } catch {
              return '(未知)';
            }
          }),
        ),
      ),
    }));
  }

  private applyModel(root: THREE.Group, clips: THREE.AnimationClip[], name: string): void {
    this.clearModel();

    root.name = root.name || 'AgentAnimationRoot';
    root.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.modelScale = Math.max(size.x, size.y, size.z, 1);

    this.modelRoot = root;
    this.modelName = name;
    this.clips = clips;
    this.initialPosition.copy(root.position);
    this.initialQuaternion.copy(root.quaternion);
    this.initialScale.copy(root.scale);
    this.scene.add(root);

    this.mixer = new THREE.AnimationMixer(root);
    this.collectModelInfo(root, clips);
    if (this.skeletonReady) {
      this.structure = this.createStructure(1, 'model', '模型自带骨架');
    }

    // 记录可用于自动蒙皮的原始网格，重建骨架时据此恢复。
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
      if (!mesh.geometry?.getAttribute('position') || !mesh.parent) return;
      this.originalMeshes.push({ parent: mesh.parent, mesh, index: mesh.parent.children.indexOf(mesh) });
    });

    this.controls.target.copy(center);
    this.camera.position
      .copy(center)
      .add(new THREE.Vector3(this.modelScale * 0.9, this.modelScale * 0.6, this.modelScale * 1.4));
    this.camera.near = Math.max(0.01, this.modelScale / 100);
    this.camera.far = this.modelScale * 100;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private stopCurrentAction(): void {
    if (this.currentAction) {
      const clip = this.currentAction.getClip();
      this.currentAction.stop();
      this.mixer?.uncacheClip(clip);
      this.currentAction = null;
    }
    this.mixer?.stopAllAction();
    if (this.mixer) this.mixer.timeScale = 1;
  }

  /** 按片段创建 Action，统一循环与结束停留设置。 */
  private createAction(clip: THREE.AnimationClip, loop: boolean): THREE.AnimationAction | null {
    if (!this.mixer) return null;
    const action = this.mixer.clipAction(clip);
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = !loop;
    this.currentLoop = loop;
    return action;
  }

  /** 恢复根节点与所有骨骼的绑定姿态，避免上一次动画残留影响下一次生成。 */
  private restoreRestPose(): void {
    if (this.modelRoot) {
      this.modelRoot.position.copy(this.initialPosition);
      this.modelRoot.quaternion.copy(this.initialQuaternion);
      this.modelRoot.scale.copy(this.initialScale);
    }
    for (const [bone, rest] of this.boneRest) {
      bone.position.copy(rest.position);
      bone.quaternion.copy(rest.quaternion);
      bone.scale.copy(rest.scale);
    }
    this.modelRoot?.updateMatrixWorld(true);
  }

  /** 移除自动骨架和蒙皮网格，恢复原始网格，以便按新描述重建。 */
  private restoreOriginalMeshes(): void {
    if (!this.modelRoot) return;
    this.clearSkeletonHelper();

    const toRemove: THREE.Object3D[] = [];
    this.modelRoot.traverse((object) => {
      // 自动骨骼和蒙皮网格都已打上 autoRig 标记，重建时一并移除。
      if (object.userData.autoRig === true) toRemove.push(object);
    });
    toRemove.forEach((object) => {
      object.parent?.remove(object);
      if ((object as THREE.SkinnedMesh).isSkinnedMesh) {
        (object as THREE.Mesh).geometry?.dispose();
      }
    });

    this.originalMeshes.forEach(({ parent, mesh, index }) => {
      if (mesh.parent) return;
      parent.add(mesh);
      parent.children.splice(parent.children.indexOf(mesh), 1);
      parent.children.splice(Math.min(index, parent.children.length), 0, mesh);
    });
    this.autoRigged = false;
    this.autoRigBindPose = null;
    this.collectModelInfo(this.modelRoot, this.clips);
  }

  private createStructure(
    version: number,
    createdBy: 'model' | 'auto',
    message: string,
    preferredArm: 'auto' | 'left' | 'right' = 'auto',
    armOffset: [number, number] = [0, 0],
    legScale: [number, number] = [1, 1],
  ): SkeletonStructure {
    const boneSummaries = this.bones
      .map((bone) => ({ bone, role: roleForBone(bone.name) }))
      .filter((item): item is { bone: THREE.Bone; role: SkeletonRole } => item.role !== null)
      .map(({ bone, role }) => ({
        name: bone.name || '(未命名)',
        role,
        parent: bone.parent && (bone.parent as THREE.Bone).isBone ? bone.parent.name : null,
        restPosition: bone.position.toArray() as [number, number, number],
        restQuaternion: bone.quaternion.toArray() as [number, number, number, number],
      }));

    // 名称无法识别手臂时按骨骼树兜底，界面需要让用户知道这部分不是按命名识别的
    const fallbackArms =
      this.modelRoot && hasArmStructureFallback(this.bones, this.modelRoot, this.getBoneRestTransforms());
    const structureMessage = fallbackArms ? `${message}（部分手臂骨骼按结构识别）` : message;

    return {
      version,
      roles: Array.from(new Set(boneSummaries.map((item) => item.role))),
      bones: boneSummaries,
      skinnedMeshes: this.skins.map((skin) => skin.mesh),
      createdBy,
      preferredArm,
      armOffset,
      legScale,
      message: structureMessage,
    };
  }

  /** 第一步：根据描述构建骨骼结构，并产出结构摘要。 */
  async buildSkeleton(
    plan: SkeletonPlan,
    onProgress?: (step: string, percent: number) => void,
    forceRebuild = false,
  ): Promise<{ structure: SkeletonStructure | null; reason?: string }> {
    const report = (step: string, percent: number): void => onProgress?.(step, percent);
    if (!this.mixer || !this.modelRoot) return { structure: null, reason: '请先载入模型' };

    report('第一步：根据描述构建骨骼结构', 10);
    await nextFrame();
    report('识别模型外形', 25);
    await nextFrame();

    const wanted = [...plan.roles].sort().join(',');
    const current = [...(this.structure?.roles ?? [])].sort().join(',');
    const bindPose = plan.bindPose ?? 'T';
    const rolesChanged = this.autoRigged && wanted !== current;
    const poseChanged = this.autoRigged && this.autoRigBindPose !== bindPose;

    if (forceRebuild || rolesChanged || poseChanged) {
      report('按新描述重建骨骼', 40);
      await nextFrame();
      this.restoreOriginalMeshes();
    }

    if (!this.autoRigged && !this.skeletonReady) {
      report(`准备${bindPose === 'A' ? ' A ' : ' T '}姿势绑定基准`, 40);
      await nextFrame();
      if (!buildAutoRig(this.modelRoot, plan.roles, { bindPose })) {
        return { structure: null, reason: '模型没有可用于蒙皮的网格，无法构建骨骼结构' };
      }
      report('创建关节并分配蒙皮权重', 60);
      await nextFrame();
      this.autoRigged = true;
      this.autoRigBindPose = bindPose;
      this.collectModelInfo(this.modelRoot, this.clips);
    }

    report('生成骨架结构摘要', 70);
    await nextFrame();
    this.structure = this.createStructure(
      (this.structure?.version ?? 0) + 1,
      this.autoRigged ? 'auto' : 'model',
      plan.message,
    );
    report('骨架结构已就绪', 100);
    return { structure: this.structure };
  }

  /** 对已有骨架做增量调整，不重建骨骼节点。 */
  async refineSkeleton(
    feedback: string,
    onProgress?: (step: string, percent: number) => void,
  ): Promise<{ structure: SkeletonStructure | null; message: string; changed: boolean; reason?: string }> {
    const report = (step: string, percent: number): void => onProgress?.(step, percent);
    if (!this.structure || !this.modelRoot) {
      return { structure: null, message: '', changed: false, reason: '请先完成第一步：构建骨骼结构' };
    }

    // 「增加/补充骨骼」按描述扩展结构，而不是只更新版本号。
    if (/增加|添加|再加|补充|补上/.test(feedback)) {
      const extra: SkeletonRole[] = [];
      if (/头|颈|head|neck/i.test(feedback)) extra.push('head');
      if (/腿|脚|leg|foot|thigh|calf/i.test(feedback)) {
        extra.push('leftThigh', 'leftCalf', 'leftFoot', 'rightThigh', 'rightCalf', 'rightFoot');
      }
      if (/手|臂|arm|hand|forearm|upperarm/i.test(feedback)) {
        extra.push('leftClavicle', 'leftUpperArm', 'leftForearm', 'leftHand');
        extra.push('rightClavicle', 'rightUpperArm', 'rightForearm', 'rightHand');
      }
      if (extra.length) {
        report('按描述补充骨骼', 25);
        await nextFrame();
        const roles = Array.from(new Set([...(this.structure?.roles ?? []), ...extra]));
        const plan: SkeletonPlan = {
          roles,
          boneKeywords: [],
          constraints: { keepHeadOnSpine: true, preferFullSkeleton: false },
          message: `补充骨骼：${describeRoles(extra)}`,
          source: 'local',
        };
        const rebuilt = await this.buildSkeleton(plan, onProgress);
        return {
          structure: rebuilt.structure,
          message: rebuilt.structure ? `已补充骨骼：${describeRoles(extra)}` : rebuilt.reason ?? '补充失败',
          changed: Boolean(rebuilt.structure),
          reason: rebuilt.reason,
        };
      }
    }

    if (/手臂|臂|arm/i.test(feedback) && !this.structure.roles.some((role) => /Arm|Forearm|Hand|Clavicle/i.test(role))) {
      return {
        structure: this.structure,
        message: '当前骨架没有手臂骨骼，请先输入「增加手臂骨骼」',
        changed: false,
      };
    }

    report('应用结构调整意见', 25);
    await nextFrame();
    const outcome = applyStructureFeedback(this.structure, feedback);
    if (!outcome.changed) {
      report('结构调整完成', 100);
      return { structure: this.structure, message: outcome.message, changed: false };
    }

    const [deltaX, deltaY] = outcome.armDelta;
    const previousLegScale = this.structure.legScale ?? [1, 1];
    const thighRatio = outcome.legScale[0] / previousLegScale[0];
    const calfRatio = outcome.legScale[1] / previousLegScale[1];
    const armChanged = deltaX !== 0 || deltaY !== 0;
    const legChanged = thighRatio !== 1 || calfRatio !== 1;

    if (armChanged || legChanged) {
      const boneByName = new Map(this.bones.map((bone) => [bone.name, bone]));
      const findBone = (role: SkeletonRole): THREE.Bone | undefined => {
        const summary = this.structure?.bones.find((item) => item.role === role);
        return summary ? boneByName.get(summary.name) : undefined;
      };

      if (armChanged) {
        const stepX = deltaX * this.modelScale;
        const stepY = deltaY * this.modelScale;
        this.structure.bones.forEach((summary) => {
          if (!/Arm|Forearm|Hand/i.test(summary.role)) return;
          const bone = boneByName.get(summary.name);
          if (!bone) return;
          bone.position.x += summary.role.startsWith('left') ? -stepX : stepX;
          bone.position.y += stepY;
        });
      }

      if (legChanged) {
        // 大腿长度由「大腿 → 小腿」的局部位移决定；缩放该位移会同时带动脚。
        const legAdjustments: Array<[SkeletonRole, number]> = [
          ['leftCalf', thighRatio],
          ['rightCalf', thighRatio],
          ['leftFoot', calfRatio],
          ['rightFoot', calfRatio],
        ];
        legAdjustments.forEach(([role, ratio]) => {
          if (ratio === 1) return;
          findBone(role)?.position.multiplyScalar(ratio);
        });
      }

      this.modelRoot.updateMatrixWorld(true);
      // 调整后把当前姿态作为新的绑定姿态，避免静止时网格变形。
      this.modelRoot.traverse((object) => {
        const mesh = object as THREE.SkinnedMesh;
        if (mesh.isSkinnedMesh) mesh.skeleton.calculateInverses();
      });
      this.collectModelInfo(this.modelRoot, this.clips);
    }

    // 用调整后的骨骼重建摘要，保证导出的骨骼长度与视口一致。
    this.structure = this.createStructure(
      outcome.structure.version,
      outcome.structure.createdBy,
      outcome.structure.message,
      outcome.structure.preferredArm,
      outcome.structure.armOffset,
      outcome.legScale,
    );
    this.refreshSkeletonHelper();
    report('结构调整完成', 100);
    return { structure: this.structure, message: outcome.message, changed: true };
  }

  /** 第二步：基于已构建的结构生成骨骼动画。 */
  async generateAnimation(
    plan: AnimationPlan,
    tuning: AnimationTuning = createDefaultTuning(),
    onProgress?: (step: string, percent: number) => void,
  ): Promise<{ played: boolean; reason?: string }> {
    const report = (step: string, percent: number): void => onProgress?.(step, percent);
    if (!this.mixer || !this.modelRoot) return { played: false, reason: '请先载入模型' };
    if (!this.structure) return { played: false, reason: '请先完成第一步：构建骨骼结构' };

    report('第二步：生成骨骼动画', 15);
    await nextFrame();
    this.stopCurrentAction();
    this.restoreRestPose();
    this.showSkeleton(false);

    report('生成关键帧轨道', 55);
    await nextFrame();
    const nodeObjects: THREE.Object3D[] = [];
    this.modelRoot.traverse((object) => nodeObjects.push(object));
    const clip = createGeneratedClip(
      plan,
      {
        root: this.modelRoot,
        bones: this.bones,
        nodeObjects,
        skinnedBoneIds: this.skinnedBoneIds,
        initialPosition: this.initialPosition,
        initialQuaternion: this.initialQuaternion,
        boneRest: this.getBoneRestTransforms(),
      },
      tuning,
    );
    if (!clip) {
      return {
        played: false,
        reason: this.bones.length
          ? '未找到与动作匹配的骨骼，无法生成骨骼动画'
          : '模型没有可用于蒙皮的网格，无法生成骨骼动画',
      };
    }

    report('应用动画', 88);
    await nextFrame();
    this.generatedClip = clip;
    this.currentSpeed = plan.speed;
    this.mixer.timeScale = plan.speed;
    const action = this.createAction(clip, plan.loop);
    if (!action) return { played: false, reason: '动画混合器不可用' };
    action.reset().fadeIn(0.2).play();
    this.currentAction = action;
    report('生成完成', 100);
    return { played: true };
  }

  getStructure(): SkeletonStructure | null {
    return this.structure;
  }

  /** 可供关键帧编辑选择的目标：优先骨骼，其次普通节点。 */
  getAnimationTargets(): AnimationTarget[] {
    const targets: AnimationTarget[] = this.bones.map((bone) => ({
      id: bone.uuid,
      name: bone.name || '(未命名)',
      ...(roleForBone(bone.name) ? { role: roleForBone(bone.name) as SkeletonRole } : {}),
      isBone: true,
    }));
    if (!this.modelRoot) return targets;

    const known = new Set(targets.map((target) => target.id));
    this.modelRoot.traverse((object) => {
      if (object === this.modelRoot) return;
      if (known.has(object.uuid)) return;
      const nonNode = (object as THREE.Mesh).isMesh ||
        (object as THREE.Sprite).isSprite ||
        (object as THREE.Light).isLight ||
        (object as THREE.Camera).isCamera;
      if (nonNode || !object.name) return;
      targets.push({
        id: object.uuid,
        name: object.name || '(未命名节点)',
        isBone: false,
      });
    });
    return targets;
  }

  /** 供预设动作复用的生成上下文。 */
  getClipContext(): ClipContext | null {
    if (!this.modelRoot) return null;
    const nodeObjects: THREE.Object3D[] = [];
    this.modelRoot.traverse((object) => nodeObjects.push(object));
    return {
      root: this.modelRoot,
      bones: this.bones,
      nodeObjects,
      skinnedBoneIds: this.skinnedBoneIds,
      initialPosition: this.initialPosition,
      initialQuaternion: this.initialQuaternion,
      boneRest: this.getBoneRestTransforms(),
    };
  }

  /** 骨骼绑定变换（uuid → 局部变换），供姿态计算与当前播放状态解耦。 */
  getBoneRestTransforms(): Map<string, BoneRestTransform> {
    const map = new Map<string, BoneRestTransform>();
    for (const bone of this.bones) {
      const rest = this.boneRest.get(bone);
      if (!rest) continue;
      map.set(bone.uuid, {
        position: rest.position.toArray() as [number, number, number],
        quaternion: rest.quaternion.toArray() as [number, number, number, number],
        scale: rest.scale.toArray() as [number, number, number],
      });
    }
    return map;
  }

  /** 模型包围盒最长边，作为根位移的相对尺寸。 */
  getModelSize(): number {
    if (!this.modelRoot) return 1;
    const box = new THREE.Box3().setFromObject(this.modelRoot);
    const size = new THREE.Vector3();
    box.getSize(size);
    return Math.max(size.x, size.y, size.z) || 1;
  }

  /** 骨骼绑定姿态四元数（uuid → [x, y, z, w]）。 */
  getBoneRestQuaternions(): Map<string, [number, number, number, number]> {
    const map = new Map<string, [number, number, number, number]>();
    for (const bone of this.bones) {
      const rest = this.boneRest.get(bone);
      if (rest) map.set(bone.uuid, rest.quaternion.toArray() as [number, number, number, number]);
    }
    return map;
  }

  /** 扫描蒙皮权重，检测权重崩溃与关节索引越界。 */
  getWeightScan(): WeightScan | null {
    if (!this.modelRoot) return null;
    let meshes = 0;
    let vertices = 0;
    let badSum = 0;
    let badIndex = 0;
    let maxJointIndex = -1;
    let maxJoints = 0;

    this.modelRoot.traverse((object) => {
      const mesh = object as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh) return;
      const skinIndex = mesh.geometry.getAttribute('skinIndex');
      const skinWeight = mesh.geometry.getAttribute('skinWeight');
      if (!skinIndex || !skinWeight) return;
      meshes += 1;
      const jointCount = mesh.skeleton?.bones.length ?? 0;
      maxJoints = Math.max(maxJoints, jointCount);
      for (let vertex = 0; vertex < skinWeight.count; vertex += 1) {
        vertices += 1;
        let sum = 0;
        for (let influence = 0; influence < 4; influence += 1) {
          const weight = skinWeight.getComponent(vertex, influence);
          sum += weight;
          if (weight > 0) {
            const index = skinIndex.getComponent(vertex, influence);
            maxJointIndex = Math.max(maxJointIndex, index);
            if (index < 0 || index >= jointCount) badIndex += 1;
          }
        }
        if (Math.abs(sum - 1) > 0.01) badSum += 1;
      }
    });

    if (!meshes) return null;
    return { meshes, vertices, badSum, badIndex, maxJointIndex, maxJoints };
  }

  /** 读取节点当前的局部 TRS；用于把视口姿态写成关键帧。 */
  getLocalTransform(nodeId: string): {
    position: [number, number, number];
    quaternion: [number, number, number, number];
    scale: [number, number, number];
  } | null {
    if (!this.modelRoot) return null;
    let found: THREE.Object3D | null = null;
    this.modelRoot.traverse((object) => {
      if (!found && object.uuid === nodeId) found = object;
    });
    if (!found) return null;
    const node = found as THREE.Object3D;
    return {
      position: node.position.toArray() as [number, number, number],
      quaternion: node.quaternion.toArray() as [number, number, number, number],
      scale: node.scale.toArray() as [number, number, number],
    };
  }

  /** 把片段的求值结果写回骨骼/节点局部 TRS，用于时间线擦洗预览。 */
  applyClipAtTime(clip: AnimationClipData, time: number): void {
    if (!this.modelRoot) return;
    this.stopCurrentAction();
    this.restoreRestPose();
    const nodeMap = new Map<string, THREE.Object3D>();
    this.modelRoot.traverse((object) => nodeMap.set(object.uuid, object));
    for (const sample of evaluateClipAtTime(clip, time)) {
      const node = nodeMap.get(sample.nodeId);
      if (!node) continue;
      if (sample.transformType === 'translation') {
        node.position.fromArray(sample.value);
      } else if (sample.transformType === 'scale') {
        node.scale.fromArray(sample.value);
      } else {
        node.quaternion.fromArray(sample.value);
      }
    }
    this.modelRoot.updateMatrixWorld(true);
  }

  /**
   * 播放编辑器片段，用于套用预设 / 快速生成后立刻看到动作。
   * 与 applyClipAtTime 的区别：这里是连续播放，而非定格单帧。
   */
  playClipData(clip: AnimationClipData): boolean {
    if (!this.mixer || !this.modelRoot || !clip.channels.length) return false;
    this.stopCurrentAction();
    this.restoreRestPose();
    const threeClip = clipDataToThree(clip);
    this.generatedClip = threeClip;
    this.currentSpeed = 1;
    this.mixer.timeScale = 1;
    const action = this.createAction(threeClip, clip.loop);
    if (!action) return false;
    action.reset().fadeIn(0.15).play();
    this.currentAction = action;
    return true;
  }

  /** 导出全部片段；导出前恢复绑定姿态，避免把预览姿态烘进网格。 */
  async exportClips(
    clips: AnimationClipData[],
    binary: boolean,
  ): Promise<ArrayBuffer | string> {
    if (!this.modelRoot) throw new Error('请先载入模型');
    this.stopCurrentAction();
    this.restoreRestPose();
    this.showSkeleton(false);
    return exportModelWithClips(this.modelRoot, clips, { binary });
  }

  /** 回读导出的数据，核对动画与蒙皮是否真的写入。 */
  async readback(data: ArrayBuffer | string): Promise<AnimationReadback> {
    return readbackAnimations(data);
  }

  /** 导出当前模型；动画页会把刚生成的动作一并写入 GLB。 */
  async exportGlb(includeAnimation: boolean): Promise<ArrayBuffer> {
    if (!this.modelRoot) throw new Error('请先载入模型');
    const root = this.modelRoot;
    const exporter = new GLTFExporter();
    const clips = includeAnimation && this.generatedClip ? [this.generatedClip] : [];
    return new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        root,
        (output) => resolve(output as ArrayBuffer),
        (error) => reject(error instanceof Error ? error : new Error('导出 GLB 失败')),
        { binary: true, onlyVisible: false, animations: clips, embedImages: true },
      );
    });
  }

  /** 清空当前视口，使两个 Tab 的模型互不干扰。 */
  clear(): void {
    this.clearModel();
    this.sourceGltfBuffer = null;
  }

  /** 在骨架结构 Tab 中显示骨骼层级，模型保持绑定姿态。 */
  showSkeleton(visible: boolean): void {
    if (visible) {
      if (!this.structure || !this.modelRoot) return;
      if (this.currentAction && !this.currentAction.paused) {
        this.currentAction.paused = true;
        this.pausedForSkeleton = true;
      }
      this.restoreRestPose();
      this.refreshSkeletonHelper();
    } else {
      this.clearSkeletonHelper();
      if (this.pausedForSkeleton && this.currentAction) {
        this.currentAction.paused = false;
      }
      this.pausedForSkeleton = false;
    }
  }

  private clearSkeletonHelper(): void {
    if (!this.skeletonHelper) return;
    this.scene.remove(this.skeletonHelper);
    disposeObject(this.skeletonHelper);
    this.skeletonHelper.traverse((object) => {
      const sprite = object as THREE.Sprite;
      if (!sprite.isSprite) return;
      sprite.material.map?.dispose();
      sprite.material.dispose();
    });
    this.skeletonHelper = null;
  }

  private refreshSkeletonHelper(): void {
    this.clearSkeletonHelper();
    if (!this.structure || !this.modelRoot) return;

    this.modelRoot.updateMatrixWorld(true);
    const group = new THREE.Group();
    group.name = 'SkeletonHelper';
    const radius = Math.max(0.012, this.modelScale * 0.014);
    const byName = new Map(this.bones.map((bone) => [bone.name, bone]));

    this.structure.bones.forEach((summary) => {
      const bone = byName.get(summary.name);
      if (!bone) return;
      const position = bone.getWorldPosition(new THREE.Vector3());
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(radius, 12, 12),
        new THREE.MeshBasicMaterial({ color: summary.role.includes('Arm') ? 0x38bdf8 : 0xfbbf24, depthTest: false }),
      );
      marker.position.copy(position);
      group.add(marker);

      const label = createLabelSprite(describeRoles([summary.role]));
      label.position.copy(position).add(new THREE.Vector3(0, radius * 2.4, 0));
      group.add(label);

      const parentBone = summary.parent ? byName.get(summary.parent) : undefined;
      if (parentBone) {
        const parentPosition = parentBone.getWorldPosition(new THREE.Vector3());
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([parentPosition, position]),
          new THREE.LineBasicMaterial({ color: 0x60a5fa, depthTest: false }),
        );
        group.add(line);
      }
    });

    this.skeletonHelper = group;
    this.scene.add(group);
  }

  private clearModel(): void {
    this.stopCurrentAction();
    if (this.mixer && this.modelRoot) {
      this.mixer.uncacheRoot(this.modelRoot);
    }
    this.mixer = null;
    this.clearSkeletonHelper();

    if (this.modelRoot) {
      this.scene.remove(this.modelRoot);
      disposeObject(this.modelRoot);
      this.modelRoot = null;
    }

    this.bones = [];
    this.clips = [];
    this.generatedClip = null;
    this.nodes = [];
    this.boneDetails = [];
    this.skins = [];
    this.animations = [];
    this.skinnedBoneIds.clear();
    this.boneRest.clear();
    this.originalMeshes.length = 0;
    this.modelName = '';
    this.autoRigged = false;
    this.autoRigBindPose = null;
    this.structure = null;
    this.pausedForSkeleton = false;
  }

  getInfo(): ModelInfo {
    return {
      name: this.modelName || '未命名模型',
      bones: this.bones.map((bone) => bone.name),
      clips: this.clips.map((clip) => clip.name),
      nodes: this.nodes,
      boneDetails: this.boneDetails,
      skins: this.skins,
      animations: this.animations,
      skeletonReady: this.skinnedBoneIds.size > 0,
      autoRigged: this.autoRigged,
    };
  }

  /** 开始：从头播放当前动作；动作已被停止或复位时按已生成片段重建。 */
  start(): boolean {
    if (!this.mixer) return false;
    let action = this.currentAction;
    if (!action) {
      if (!this.generatedClip) return false;
      action = this.createAction(this.generatedClip, this.currentLoop);
      if (!action) return false;
      // 复位时重置过 mixer.timeScale，重建后恢复原播放速度。
      this.mixer.timeScale = this.currentSpeed;
      this.currentAction = action;
    }
    action.reset().play();
    return true;
  }

  /** 暂停：冻结在当前帧。 */
  pause(): void {
    if (this.currentAction) this.currentAction.paused = true;
  }

  /** 继续：从暂停处恢复播放。 */
  resume(): void {
    if (this.currentAction) this.currentAction.paused = false;
  }

  /** 当前动作是否处于暂停状态，供按钮在「暂停 / 继续」之间切换。 */
  isPaused(): boolean {
    return Boolean(this.currentAction?.paused);
  }

  /** 停止：把当前动作定格在它的第一帧，动作本身仍保留以便继续播放。 */
  stop(): void {
    const action = this.currentAction;
    if (!action || !this.mixer) return;
    action.paused = true;
    action.enabled = true;
    // 确保权重已生效，否则淡入过程中的暂停可能只显示绑定姿态。
    action.setEffectiveWeight(1);
    action.time = 0;
    this.mixer.update(0);
  }

  /** 复位：恢复模型的默认（绑定）姿态。 */
  reset(): void {
    this.stopCurrentAction();
    this.restoreRestPose();
  }

  /** 清空已生成的动画并恢复绑定姿态：重置动画页时丢弃旧片段，避免「开始」重新播放。 */
  clearGeneratedAnimation(): void {
    this.stopCurrentAction();
    this.generatedClip = null;
    this.currentLoop = true;
    this.currentSpeed = 1;
    if (this.mixer) this.mixer.timeScale = 1;
    this.restoreRestPose();
  }

  dispose(): void {
    cancelAnimationFrame(this.frameId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearModel();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
