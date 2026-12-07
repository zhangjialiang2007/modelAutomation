"""自然语言到动画计划的参考后端。

当前使用规则解析；接入大模型时只需替换 animation_plan 的实现，
保持 PlanResponse 结构不变即可。
"""

import re
from typing import List, Literal

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

Action = Literal["wave", "walk", "run", "jump", "turn", "idle", "stop"]


class PlanRequest(BaseModel):
    prompt: str = Field(..., min_length=1)
    bones: List[str] = Field(default_factory=list)
    clips: List[str] = Field(default_factory=list)


class PlanResponse(BaseModel):
    action: Action
    duration: float
    loop: bool
    speed: float
    boneKeywords: List[str]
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
        duration=duration,
        loop=loop,
        speed=speed,
        boneKeywords=KEYWORDS[action],
        message=f"已识别动作：{ACTION_LABELS[action]}",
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


@app.post("/api/animation-plan", response_model=PlanResponse)
def animation_plan(request: PlanRequest) -> PlanResponse:
    return parse_prompt(request.prompt)
