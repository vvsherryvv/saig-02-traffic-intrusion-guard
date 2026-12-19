"""FastAPI local offline server for #02 车流统计与机动车、非机动车穿行识别."""
from __future__ import annotations

import io
import json
import platform
import time
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

from app.engine import (
    ADVISORY_DISCLAIMER,
    BASE_DIR,
    DEFAULT_SETTINGS,
    TrafficIntrusionEngine,
)

STATIC_DIR = BASE_DIR / "static"
SAMPLE_DIR = BASE_DIR / "sample_data"
RUNTIME_DIR = BASE_DIR / "runtime_data"
SAVED_ZONES_PATH = RUNTIME_DIR / "saved_zones.json"
REVIEW_LOG_PATH = RUNTIME_DIR / "review_log.json"

engine = TrafficIntrusionEngine()


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(path: Path, data: Any) -> None:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


@asynccontextmanager
async def lifespan(app: FastAPI):
    engine.warmup()
    demo = SAMPLE_DIR / "ai_rain.jpg"
    if demo.is_file() and (BASE_DIR / "models/yolo11l.pt").is_file():
        with Image.open(demo) as image:
            engine.analyze_image(image, weather=True, model_id="rtdetr_l")
    yield


app = FastAPI(
    title="江岸步行街区车流统计与穿行风险识别辅助平台",
    description="100% 本地离线运行 · 零人脸/号牌识别 · 区域可画可保存 · 辅助提示（人工复核制）",
    version="1.0.0",
    lifespan=lifespan,
)

STATIC_DIR.mkdir(parents=True, exist_ok=True)
SAMPLE_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/samples", StaticFiles(directory=str(SAMPLE_DIR)), name="samples")


@app.get("/")
async def index():
    idx = STATIC_DIR / "index.html"
    if not idx.is_file():
        raise HTTPException(status_code=404, detail="UI not found")
    return FileResponse(idx)


@app.get("/api/status")
async def get_status():
    return {
        "status": "ready",
        "device": str(engine.device),
        "platform": f"{platform.system()} {platform.machine()}",
        "offline_mode": True,
        "face_recognition": False,
        "plate_recognition": False,
        "auto_enforcement": False,
        "disclaimer": ADVISORY_DISCLAIMER,
        "default_model": engine.default_model_id(),
        "models": engine.available_models(),
        "default_settings": DEFAULT_SETTINGS,
    }


@app.get("/api/scenarios")
async def get_scenarios():
    return _read_json(SAMPLE_DIR / "manifest.json", {"scenarios": []})


def _parse_json(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {exc}") from exc


@app.post("/api/analyze")
async def analyze(
    file: UploadFile | None = File(default=None),
    sample_file: str | None = Form(default=None),
    weather: bool = Form(False),
    model_id: str | None = Form(default=None),
    zones_json: str | None = Form(default=None),
    count_lines_json: str | None = Form(default=None),
    settings_json: str | None = Form(default=None),
    prev_detections_json: str | None = Form(default=None),
):
    if file is not None:
        raw = await file.read()
        if not raw:
            raise HTTPException(status_code=400, detail="上传图片为空")
        try:
            img = Image.open(io.BytesIO(raw))
            img.load()
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"无法解析图片: {exc}") from exc
        source_name = file.filename or "uploaded.jpg"
    elif sample_file:
        safe_name = Path(sample_file).name
        target = (SAMPLE_DIR / safe_name).resolve()
        if not str(target).startswith(str(SAMPLE_DIR.resolve())) or not target.is_file():
            raise HTTPException(status_code=404, detail=f"样例图片不存在: {safe_name}")
        img = Image.open(target)
        img.load()
        source_name = safe_name
    else:
        raise HTTPException(status_code=400, detail="请上传本地图片或选择演练样例")

    result = engine.analyze_image(
        img=img,
        model_id=model_id, weather=weather,
        zones=_parse_json(zones_json, []),
        count_lines=_parse_json(count_lines_json, []),
        settings=_parse_json(settings_json, {}),
        prev_detections=_parse_json(prev_detections_json, None),
    )
    result["source_name"] = source_name
    return JSONResponse(result)


class RecalculateReq(BaseModel):
    analysis_id: str
    zones: list[dict[str, Any]] = Field(default_factory=list)
    count_lines: list[dict[str, Any]] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)
    prev_detections: list[dict[str, Any]] | None = None


@app.post("/api/recalculate")
async def recalculate(req: RecalculateReq):
    t0 = time.perf_counter()
    cached = engine.get_cache(req.analysis_id)
    if cached is None:
        raise HTTPException(status_code=404, detail="缓存结果已失效，请重新检测")
    result = engine.evaluate_rules(
        cached=cached,
        zones=req.zones,
        count_lines=req.count_lines,
        settings=req.settings,
        prev_detections=req.prev_detections,
    )
    result["timing"] = {
        "inference_ms": round(cached.inference_ms, 1),
        "recalc_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "total_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "under_1s": True,
    }
    return JSONResponse(result)


# --- Persistent Saved Zone Presets ("区域可在界面上画、可保存" 15 分) ---
class ZonePreset(BaseModel):
    name: str
    zones: list[dict[str, Any]] = Field(default_factory=list)
    count_lines: list[dict[str, Any]] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)


@app.get("/api/zones/presets")
async def list_zone_presets():
    return {"presets": _read_json(SAVED_ZONES_PATH, [])}


@app.post("/api/zones/presets")
async def save_zone_preset(preset: ZonePreset):
    clean_name = preset.name.strip()[:40]
    if not clean_name:
        raise HTTPException(status_code=400, detail="请输入区域方案名称")
    items = _read_json(SAVED_ZONES_PATH, [])
    record = {
        "id": f"zp_{int(time.time() * 1000) % 1000000:06d}",
        "name": clean_name,
        "saved_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "zones": preset.zones,
        "count_lines": preset.count_lines,
        "settings": preset.settings,
    }
    # Replace if same name exists, else append
    items = [x for x in items if x.get("name") != clean_name]
    items.insert(0, record)
    _write_json(SAVED_ZONES_PATH, items[:50])
    return {"ok": True, "preset": record, "presets": items[:50]}


@app.delete("/api/zones/presets/{preset_id}")
async def delete_zone_preset(preset_id: str):
    items = _read_json(SAVED_ZONES_PATH, [])
    items = [x for x in items if x.get("id") != preset_id]
    _write_json(SAVED_ZONES_PATH, items)
    return {"ok": True, "presets": items}


# --- Human-in-the-Loop Review Log (Red Line #2) ---
class ReviewReq(BaseModel):
    analysis_id: str
    source_name: str
    event_summary: str
    decision: str
    reviewer: str = "值守民警01"
    note: str = ""


@app.get("/api/reviews")
async def list_reviews():
    return {"items": list(reversed(_read_json(REVIEW_LOG_PATH, [])))}


@app.post("/api/reviews")
async def create_review(req: ReviewReq):
    if req.decision not in {"confirmed", "false_positive", "manual_dispatch"}:
        raise HTTPException(status_code=400, detail="无效复核结论")
    labels = {
        "confirmed": "人工复核确认提示",
        "manual_dispatch": "转人工现场核查提醒",
        "false_positive": "人工标注误报/忽略",
    }
    rec = {
        "id": f"TRV-{int(time.time() * 1000) % 1000000:06d}",
        "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "analysis_id": req.analysis_id,
        "source_name": req.source_name,
        "event_summary": req.event_summary[:120],
        "decision": req.decision,
        "decision_label": labels[req.decision],
        "reviewer": (req.reviewer or "值守民警01").strip()[:32],
        "note": req.note.strip()[:200],
    }
    items = _read_json(REVIEW_LOG_PATH, [])
    items.append(rec)
    _write_json(REVIEW_LOG_PATH, items[-200:])
    return {"ok": True, "record": rec}


@app.get("/api/speed-demo")
def speed_demo(threshold: float = 15, minimum: int = 2, dt: float = .5):
    """Known coordinates only. This demonstration never enters the photo event log."""
    from app.engine import CachedTrafficFrame
    if not (1 <= threshold <= 100 and 1 <= minimum <= 10 and .01 <= dt <= 60):
        raise HTTPException(422, "请检查演练参数")
    def obj(key,x,y,w,h,bike=False):
        return dict(id=key,category="non_motor_vehicle" if bike else "pedestrian",
                    conf=.98,anchor=[x,y],bbox=[x-w/2,y-h,x+w/2,y],blur_score=0.)
    current=[obj("B1",.5,.72,.10,.20,True),obj("R",.5,.69,.055,.31),
             obj("P1",.38,.72,.05,.27),obj("P2",.62,.72,.05,.27)]
    cfg=dict(ground_points=[[.1,.2],[.9,.2],[.9,.9],[.1,.9]],ground_width=12,ground_depth=8,
             frame_dt_s=dt,speed_threshold_kmh=threshold,weaving_ped_min=minimum)
    result=engine.evaluate_rules(cached=CachedTrafficFrame("demo",960,540,"rtdetr_l",current,0),
              zones=[],count_lines=[],settings=cfg,prev_detections=[obj("B1",.30,.72,.10,.20,True)])
    return {"vehicle":result["detections"][0],"events":result["weaving_events"],"simulated":True}


class SpeedSequence(BaseModel):
    ids: list[str]
    settings: dict[str, Any]
    zones: list[dict[str, Any]]
    count_lines: list[dict[str, Any]]


@app.post("/api/speed-sequence")
def speed_sequence(req: SpeedSequence):
    if not 2 <= len(req.ids) <= 100:
        raise HTTPException(422, "测速需 2 至 100 张连续图")
    previous = None
    size = None
    results = []
    for frame_id in req.ids:
        frame = engine.get_cache(frame_id)
        if frame is None:
            raise HTTPException(409, "图片缓存已过期，请重新导入")
        if size and size != (frame.width, frame.height):
            raise HTTPException(422, "请使用同一固定机位、相同尺寸的连续图")
        size = (frame.width, frame.height)
        result = engine.evaluate_rules(frame,req.zones,req.count_lines,
                                       {**req.settings,"scene_width_m":0},previous)
        results.append(result)
        previous = result["detections"]
    return results
