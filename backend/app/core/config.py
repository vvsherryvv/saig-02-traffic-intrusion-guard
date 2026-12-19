from __future__ import annotations

from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[3]
MODELS_DIR = BASE_DIR / "models"

ADVISORY_DISCLAIMER = "本结果仅为 AI 辅助风险提示，须经值守民警/工作人员人工复核；系统不做自动定性、不做自动处置，不做人脸识别与号牌身份比对。"

# COCO class IDs -> 3 target public-safety categories
COCO_TO_CATEGORY = {
    0: ("pedestrian", "行人", "person"),
    1: ("non_motor_vehicle", "非机动车", "bicycle"),
    3: ("non_motor_vehicle", "非机动车", "motorcycle"),
    2: ("motor_vehicle", "机动车", "car"),
    5: ("motor_vehicle", "机动车", "bus"),
    7: ("motor_vehicle", "机动车", "truck"),
}
TARGET_COCO_IDS = sorted(COCO_TO_CATEGORY.keys())

SUBLABEL_ZH = {
    "person": "行人",
    "bicycle": "自行车",
    "motorcycle": "电动车/摩托",
    "car": "小客车",
    "bus": "公交/大巴",
    "truck": "货车",
}

MODEL_REGISTRY = {
    "yolo26m": {
        "name": "YOLO26-M (NMS-Free 端侧小目标 · 推荐)",
        "file": "yolo26m.pt",
        "arch": "yolo",
        "license": "AGPL-3.0 (Ultralytics)",
        "desc": "端到端无 NMS + 去 DFL + STAL 小目标增强，VisDrone 高空斜俯拍 F1 与小目标召回全面优于 YOLO11",
    },
    "yolo26s": {
        "name": "YOLO26-S (纯CPU/多路端侧极速)",
        "file": "yolo26s.pt",
        "arch": "yolo",
        "license": "AGPL-3.0 (Ultralytics)",
        "desc": "仅 20.4 MB，纯 CPU 推理约 45 ms（较 YOLO11l 快 2.3 倍），适合无卡工控机多路巡检",
    },
    "rtdetr_l": {
        "name": "RT-DETR-L (Apache-2.0 · 商用友好)",
        "file": "rtdetr-l.pt",
        "arch": "rtdetr",
        "license": "Apache-2.0 (Baidu PaddleDetection / Ultralytics)",
        "desc": "端到端 Transformer 检测器，商用/分发许可友好",
    },
    "yolo11l": {
        "name": "YOLO11-L (历史基线对照)",
        "file": "yolo11l.pt",
        "arch": "yolo",
        "license": "AGPL-3.0 (Ultralytics)",
        "desc": "上一代大参数量 CNN 基线模型，用于选型对照",
    },
    "yolo11m": {
        "name": "YOLO11-M (历史轻量对照)",
        "file": "yolo11m.pt",
        "arch": "yolo",
        "license": "AGPL-3.0 (Ultralytics)",
        "desc": "上一代轻量模型，用于与 YOLO26 同档位对比",
    },
}

DEFAULT_SETTINGS = {
    "conf_motor": 0.48,
    "conf_non_motor": 0.42,
    "conf_pedestrian": 0.48,
    "inward_margin": 0.004,  # normalized polygon inward margin to suppress curb-edge false alarms
    "speed_threshold_kmh": 15.0,  # km/h threshold for fast non-motor vehicle in sequential frames
    "scene_width_m": 0.0,  # approximate visible street width in meters for speed estimation
    "frame_dt_s": 0.0,  # time gap between consecutive frames (seconds)
    "weaving_ped_min": 2,  # min nearby walking pedestrians to trigger crowd-weaving hint
}
