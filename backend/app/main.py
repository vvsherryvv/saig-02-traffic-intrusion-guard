"""FastAPI local offline server for #02 车流统计与机动车、非机动车穿行识别."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .api.routes import SAMPLE_DIR, STATIC_DIR, engine, router
from .core.config import BASE_DIR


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


app.include_router(router)
