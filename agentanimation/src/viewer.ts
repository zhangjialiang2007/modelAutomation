import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createGeneratedClip } from './animation';
import type { AnimationPlan, ModelInfo } from './types';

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
  private modelRoot: THREE.Group | null = null;
  private modelName = '';
  private bones: THREE.Bone[] = [];
  private clips: THREE.AnimationClip[] = [];
  private readonly initialPosition = new THREE.Vector3();
  private readonly initialQuaternion = new THREE.Quaternion();
  private frameId = 0;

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

    const grid = new THREE.GridHelper(20, 20, 0x334155, 0x1e293b);
    this.scene.add(grid);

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
    const gltf = await new Promise<GLTF>((resolve, reject) => {
      this.loader.parse(data, '', resolve, reject);
    });

    this.applyModel(gltf.scene, gltf.animations, file.name);
  }

  private applyModel(root: THREE.Group, clips: THREE.AnimationClip[], name: string): void {
    this.clearModel();

    root.name = root.name || 'AgentAnimationRoot';
    root.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDimension = Math.max(size.x, size.y, size.z, 1);

    root.traverse((object) => {
      const bone = object as THREE.Bone;
      if (bone.isBone) this.bones.push(bone);
    });

    this.modelRoot = root;
    this.modelName = name;
    this.clips = clips;
    this.initialPosition.copy(root.position);
    this.initialQuaternion.copy(root.quaternion);
    this.scene.add(root);

    this.mixer = new THREE.AnimationMixer(root);
    this.controls.target.copy(center);
    this.camera.position
      .copy(center)
      .add(new THREE.Vector3(maxDimension * 0.9, maxDimension * 0.6, maxDimension * 1.4));
    this.camera.near = Math.max(0.01, maxDimension / 100);
    this.camera.far = maxDimension * 100;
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

  private clearModel(): void {
    this.stopCurrentAction();
    if (this.mixer && this.modelRoot) {
      this.mixer.uncacheRoot(this.modelRoot);
    }
    this.mixer = null;

    if (this.modelRoot) {
      this.scene.remove(this.modelRoot);
      disposeObject(this.modelRoot);
      this.modelRoot = null;
    }

    this.bones = [];
    this.clips = [];
    this.modelName = '';
  }

  getInfo(): ModelInfo {
    return {
      name: this.modelName || '未命名模型',
      bones: this.bones.map((bone) => bone.name),
      clips: this.clips.map((clip) => clip.name),
    };
  }

  playPlan(plan: AnimationPlan): boolean {
    if (!this.mixer || !this.modelRoot) return false;

    this.stopCurrentAction();
    this.modelRoot.position.copy(this.initialPosition);
    this.modelRoot.quaternion.copy(this.initialQuaternion);

    if (plan.action === 'stop') return true;

    const clip = createGeneratedClip(plan, this.modelRoot, this.bones);
    if (!clip) return false;

    this.mixer.timeScale = plan.speed;
    const action = this.mixer.clipAction(clip);
    action.setLoop(plan.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = !plan.loop;
    action.reset().fadeIn(0.2).play();
    this.currentAction = action;
    return true;
  }

  pause(): void {
    if (this.currentAction) this.currentAction.paused = true;
  }

  resume(): void {
    if (this.currentAction) this.currentAction.paused = false;
  }

  reset(): void {
    this.stopCurrentAction();
    if (!this.modelRoot) return;
    this.modelRoot.position.copy(this.initialPosition);
    this.modelRoot.quaternion.copy(this.initialQuaternion);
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
