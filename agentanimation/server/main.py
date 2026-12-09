"""自然语言到动画计划的参考后端。

当前使用规则解析；接入大模型时只需替换 animation_plan 的实现，
保持 PlanResponse 结构不变即可。
"""

import base64
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, List, Literal, Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

Action = Literal["wave", "walk", "run", "jump", "turn", "idle", "stop"]
Mode = Literal["skeleton", "node", "transform"]
SkeletonRole = Literal["hips", "spine", "head", "leftArm", "rightArm", "leftLeg", "rightLeg"]

FULL_SKELETON_ROLES: List[SkeletonRole] = [
    "hips", "spine", "head", "leftArm", "rightArm", "leftLeg", "rightLeg",
]


class PlanRequest(BaseModel):
    prompt: str = Field(..., min_length=1)
    bones: List[str] = Field(default_factory=list)
    clips: List[str] = Field(default_factory=list)
    # 完整模型信息：供后续接入大模型时做更精确的骨骼/节点选择。
    nodes: List[dict] = Field(default_factory=list)
    boneDetails: List[dict] = Field(default_factory=list)
    skins: List[dict] = Field(default_factory=list)
    animations: List[dict] = Field(default_factory=list)
    # 第二步携带第一步产出的骨架结构摘要，供后续接入大模型时使用。
    structure: Optional[dict] = None


class SkeletonPlanRequest(BaseModel):
    description: str = Field(..., min_length=1)
    bones: List[str] = Field(default_factory=list)


class SkeletonPlanResponse(BaseModel):
    roles: List[SkeletonRole]
    boneKeywords: List[str]
    constraints: dict
    message: str


class PlanResponse(BaseModel):
    action: Action
    mode: Mode
    duration: float
    loop: bool
    speed: float
    boneKeywords: List[str]
    nodeKeywords: Optional[List[str]] = None
    message: str


class SkeletonBuildMesh(BaseModel):
    name: str
    positions: List[float]
    groups: Optional[List[dict[str, Any]]] = None
    indices: Optional[List[int]] = None


class SkeletonBuildRequest(BaseModel):
    description: str = Field(..., min_length=1)
    meshes: List[SkeletonBuildMesh] = Field(..., min_length=1)
    strategy: str = "distance"
    weightThreshold: float = 0.01
    sourceGltfBase64: Optional[str] = None
    existingSkeleton: Optional[dict[str, Any]] = None
    preserveNodeIndices: Optional[bool] = None


class SkeletonBuildResponse(BaseModel):
    glb_base64: str
    report: dict[str, Any]
    message: str


ACTION_LABELS = {
    "wave": "挥手",
    "walk": "行走",
    "run": "跑步",
    "jump": "跳跃",
    "turn": "转身",
    "idle": "待机",
    "stop": "停止",
}

NODE_HINTS = ("节点", "关节", "转轴", "铰链", "部件", "齿轮", "叶片", "尾巴", "tail", "joint", "pivot", "hinge", "part")
NODE_KEYWORDS = ("joint", "pivot", "hinge", "转轴", "关节", "node", "节点", "tail", "尾巴", "part", "部件")

KEYWORDS = {
    "wave": ["arm", "hand", "shoulder", "臂", "手", "肩"],
    "walk": ["leg", "thigh", "calf", "foot", "arm", "腿", "脚", "臂"],
    "run": ["leg", "thigh", "calf", "foot", "arm", "腿", "脚", "臂"],
    "jump": ["leg", "foot", "root", "腿", "脚"],
    "turn": ["root", "spine", "躯干"],
    "idle": [],
    "stop": [],
}


def parse_prompt(prompt: str) -> PlanResponse:
    """将自然语言解析为前端可直接执行的动画计划。"""
    text = prompt.strip().lower()

    # 动作识别按优先级排列，避免“快跑”被识别为普通行走。
    if any(word in text for word in ("停止", "暂停", "reset", "stop")):
        action: Action = "stop"
    elif any(word in text for word in ("跑", "奔", "run", "sprint")):
        action = "run"
    elif any(word in text for word in ("走", "步行", "walk")):
        action = "walk"
    elif any(word in text for word in ("挥手", "招手", "摆手", "wave")):
        action = "wave"
    elif any(word in text for word in ("跳", "jump", "hop")):
        action = "jump"
    elif any(word in text for word in ("转身", "旋转", "转一圈", "turn", "rotate")):
        action = "turn"
    else:
        action = "idle"

    # 出现节点/关节线索时驱动普通节点；否则骨骼动作驱动骨骼，其余驱动根节点。
    has_node_hint = any(word in text for word in NODE_HINTS)
    mode: Mode = "node" if has_node_hint else ("skeleton" if action in ("wave", "walk", "run") else "transform")

    # 时长支持“3 秒”“2s”，并限制在合理范围内。
    duration_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:秒|s\b)", text)
    duration = float(duration_match.group(1)) if duration_match else 4.0
    duration = min(30.0, max(0.5, duration))

    # 速度支持“1.5 倍”，也兼容“快一点”“慢一点”等模糊表达。
    speed_match = re.search(r"(\d+(?:\.\d+)?)\s*倍", text)
    speed = float(speed_match.group(1)) if speed_match else 1.0
    if any(word in text for word in ("很快", "飞快", "快一点", "快些", "fast", "quick")):
        speed = max(speed, 1.5)
    if any(word in text for word in ("很慢", "慢一点", "慢些", "slow")):
        speed = min(speed, 0.6)

    loop = bool(re.search(r"循环|一直|重复|loop|repeat", text)) or action in ("walk", "run")

    return PlanResponse(
        action=action,
        mode=mode,
        duration=duration,
        loop=loop,
        speed=speed,
        boneKeywords=KEYWORDS[action],
        nodeKeywords=list(NODE_KEYWORDS) if mode == "node" else None,
        message=f"已识别动作：{ACTION_LABELS[action]}{'（节点）' if mode == 'node' else ''}",
    )


def parse_skeleton_plan(description: str) -> SkeletonPlanResponse:
    """将第一步描述解析为骨架构建计划；实际建骨与蒙皮在浏览器完成。"""
    text = description.strip().lower()
    # 部位词优先；动作词补充该动作通常涉及的部位，保证骨架与描述一致。
    roles: List[SkeletonRole] = ["hips", "spine"]
    wants_head = any(word in text for word in ("head", "头", "颈部", "neck"))
    wants_arm = any(word in text for word in (
        "arm", "hand", "shoulder", "臂", "手", "肩", "wave", "挥手", "招手", "摆手",
        "跑步", "行走", "walk", "run", "sprint",
    ))
    wants_leg = any(word in text for word in (
        "leg", "thigh", "calf", "foot", "腿", "脚", "跑步", "行走", "walk", "run",
        "sprint", "跳跃", "跳", "jump",
    ))
    if wants_head:
        roles.append("head")
    if wants_arm:
        roles.extend(["leftArm", "rightArm"])
    if wants_leg:
        roles.extend(["leftLeg", "rightLeg"])

    keywords = ["root", "torso", "躯干"]
    if "head" in roles:
        keywords.extend(["head", "头"])
    if "leftArm" in roles:
        keywords.extend(["arm", "shoulder", "hand", "臂", "肩", "手"])
    if "leftLeg" in roles:
        keywords.extend(["leg", "thigh", "foot", "腿", "脚"])

    role_names = {
        "hips": "髋部", "spine": "脊柱", "head": "头部", "leftArm": "左臂", "rightArm": "右臂",
        "leftLeg": "左腿", "rightLeg": "右腿",
    }
    return SkeletonPlanResponse(
        roles=roles,
        boneKeywords=keywords,
        constraints={"keepHeadOnSpine": True, "preferFullSkeleton": False},
        message=f"已解析骨架需求：{'、'.join(role_names[role] for role in roles)}",
    )


app = FastAPI(title="Agent Animation API", version="0.1.0")

# 前端开发服务器同源代理不需要 CORS，这里保留以便直接调试后端。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/skeleton-plan", response_model=SkeletonPlanResponse)
def skeleton_plan(request: SkeletonPlanRequest) -> SkeletonPlanResponse:
    return parse_skeleton_plan(request.description)


@app.post("/api/animation-plan", response_model=PlanResponse)
def animation_plan(request: PlanRequest) -> PlanResponse:
    return parse_prompt(request.prompt)


RUNTIME_DIR = Path(__file__).resolve().parents[2] / "agentmodel" / "packages" / "runtime"
SKELETON_CLI = RUNTIME_DIR / "scripts" / "build-skeleton-cli.mjs"
VALID_WEIGHT_STRATEGIES = {"distance", "heat", "laplacian", "ai"}


@app.post("/api/skeleton-build", response_model=SkeletonBuildResponse)
def skeleton_build(request: SkeletonBuildRequest) -> SkeletonBuildResponse:
    """可选验证入口：调用 runtime 的正式骨骼构建接口并返回 GLB。"""
    if request.strategy not in VALID_WEIGHT_STRATEGIES:
        raise HTTPException(status_code=400, detail=f"不支持的权重策略：{request.strategy}")
    if not SKELETON_CLI.exists():
        raise HTTPException(status_code=500, detail=f"缺少骨骼构建 CLI：{SKELETON_CLI}")

    payload = {
        "description": request.description,
        "meshes": [mesh.model_dump() for mesh in request.meshes],
        "strategy": request.strategy,
        "weightThreshold": request.weightThreshold,
        "outputFormat": "glb",
    }
    if request.sourceGltfBase64:
        payload["sourceGltf"] = request.sourceGltfBase64
    if request.existingSkeleton is not None:
        payload["existingSkeleton"] = request.existingSkeleton
    if request.preserveNodeIndices is not None:
        payload["preserveNodeIndices"] = request.preserveNodeIndices
    pnpm = shutil.which("pnpm") or shutil.which("pnpm.cmd") or "pnpm"
    with tempfile.TemporaryDirectory() as temp_dir:
        input_path = Path(temp_dir) / "request.json"
        output_path = Path(temp_dir) / "skeleton.glb"
        input_path.write_text(json.dumps(payload), encoding="utf-8")
        try:
            completed = subprocess.run(
                [pnpm, "--dir", str(RUNTIME_DIR), "exec", "tsx", str(SKELETON_CLI), str(input_path), str(output_path)],
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
        except subprocess.TimeoutExpired as error:
            raise HTTPException(status_code=504, detail="骨骼构建超时") from error
        if completed.returncode != 0:
            raise HTTPException(status_code=500, detail=completed.stderr.strip()[-800:] or "骨骼构建失败")
        if not output_path.exists():
            raise HTTPException(status_code=500, detail="骨骼构建未生成 GLB")
        try:
            report = json.loads(completed.stdout.strip())
        except json.JSONDecodeError as error:
            raise HTTPException(status_code=500, detail="骨骼构建报告解析失败") from error
        glb_base64 = base64.b64encode(output_path.read_bytes()).decode("ascii")

    return SkeletonBuildResponse(
        glb_base64=glb_base64,
        report=report,
        message="已生成带骨骼与蒙皮的 glTF（无动画通道）",
    )
