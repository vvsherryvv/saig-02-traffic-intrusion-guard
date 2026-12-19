"""Local offline 3-class traffic detection, zone intrusion, and fast non-motor crowd-weaving engine.

Compliance guardrails (#02 红线):
- 100% local offline inference (zero external API or cloud uploads).
- Zero face recognition, zero license plate recognition, zero identity matching/ReID.
- All detected events are strictly advisory hints pending human review; zero auto-enforcement.
"""
from __future__ import annotations

import math
import os
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

os.environ.setdefault("ULTRALYTICS_OFFLINE", "1")
os.environ.setdefault("YOLO_OFFLINE", "1")

import cv2
import numpy as np
import torch
from PIL import Image
from scipy.optimize import linear_sum_assignment
from ultralytics import RTDETR, YOLO

BASE_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = BASE_DIR / "models"

ADVISORY_DISCLAIMER = (
    "本结果仅为 AI 辅助风险提示，须经值守民警/工作人员人工复核；系统不做自动定性、不做自动处置，不做人脸识别与号牌身份比对。"
)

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
    "inward_margin": 0.004,       # normalized polygon inward margin to suppress curb-edge false alarms
    "speed_threshold_kmh": 15.0,  # km/h threshold for fast non-motor vehicle in sequential frames
    "scene_width_m": 0.0,        # approximate visible street width in meters for speed estimation
    "frame_dt_s": 0.0,            # time gap between consecutive frames (seconds)
    "weaving_ped_min": 2,         # min nearby walking pedestrians to trigger crowd-weaving hint
}


def detect_device() -> torch.device:
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def _point_in_polygon(px: float, py: float, poly_pts: list[list[float]], margin: float = 0.0) -> tuple[bool, float]:
    """Return (is_inside_with_margin, signed_distance) using OpenCV pointPolygonTest in normalized coords."""
    if len(poly_pts) < 3:
        return False, -1.0
    contour = np.array(poly_pts, dtype=np.float32).reshape((-1, 1, 2))
    dist = float(cv2.pointPolygonTest(contour, (float(px), float(py)), True))
    return dist >= margin, dist


def _segments_intersect(a1: list[float], a2: list[float], b1: list[float], b2: list[float]) -> bool:
    def ccw(p, q, r):
        return (r[1] - p[1]) * (q[0] - p[0]) > (q[1] - p[1]) * (r[0] - p[0])
    return (ccw(a1, b1, b2) != ccw(a2, b1, b2)) and (ccw(a1, a2, b1) != ccw(a1, a2, b2))


def _box_iou(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    area_a = max(0.0, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(0.0, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / max(area_a + area_b - inter, 1e-6)


def _compute_motion_blur_ratio(gray: np.ndarray, bbox: list[float], bg_var: float) -> float:
    """Estimate local relative motion-blur score (0..1) for a non-motor vehicle crop."""
    h, w = gray.shape
    x1 = max(0, int(bbox[0] * w))
    y1 = max(0, int(bbox[1] * h))
    x2 = min(w, int(bbox[2] * w))
    y2 = min(h, int(bbox[3] * h))
    if x2 - x1 < 12 or y2 - y1 < 12:
        return 0.0
    crop = gray[y1:y2, x1:x2]
    lap_var = float(cv2.Laplacian(crop, cv2.CV_64F).var())
    # Lower relative sharpness than background suggests motion blur
    ratio = lap_var / max(bg_var, 1.0)
    return round(float(np.clip(1.0 - min(ratio, 1.2) / 1.2, 0.0, 1.0)), 3)


def associate_riders(dets: list[dict[str, Any]]) -> None:
    """Link riders to their own bicycle/motorcycle so parked bikes vs ridden e-bikes are distinguished.

    Crucially prevents false crowd-weaving alerts caused by a rider being close to their own bike.
    """
    bikes = [d for d in dets if d["category"] == "non_motor_vehicle"]
    peds = [d for d in dets if d["category"] == "pedestrian"]

    for b in bikes:
        b["has_rider"] = False
        b["rider_ids"] = []
    for p in peds:
        p["is_rider"] = False

    for b in bikes:
        bx1, by1, bx2, by2 = b["bbox"]
        bw = max(bx2 - bx1, 1e-4)
        bh = max(by2 - by1, 1e-4)
        # Expanded rider envelope above/overlapping the two-wheeler
        ex1, ex2 = bx1 - bw * 0.25, bx2 + bw * 0.25
        ey1, ey2 = max(0.0, by1 - bh * 0.85), by2 + bh * 0.15

        for p in peds:
            px1, py1, px2, py2 = p["bbox"]
            pcx = (px1 + px2) * 0.5
            pcy = (py1 + py2) * 0.5
            p_foot_y = py2
            iou = _box_iou(b["bbox"], p["bbox"])
            in_envelope = (ex1 <= pcx <= ex2) and (ey1 <= pcy <= ey2) and (p_foot_y >= by1 - bh * 0.1) and (p_foot_y <= by2 + bh * 0.22)
            # Rider box height should be comparable to bike height (not a distant tiny pedestrian)
            size_ok = (py2 - py1) >= bh * 0.45 and (py2 - py1) <= bh * 2.8
            if (iou >= 0.12 or in_envelope) and size_ok:
                b["has_rider"] = True
                b["rider_ids"].append(p["id"])
                p["is_rider"] = True


def ground_map(cfg):
    """Normalized image coordinates to a measured rectangular patch of road."""
    try:
        pts = np.asarray(cfg.get("ground_points"), dtype=np.float32)
        w, h = float(cfg.get("ground_width",0)),float(cfg.get("ground_depth",0))
        if not (0.1 <= w <= 500 and 0.1 <= h <= 500 and pts.shape == (4,2)
                and np.all((pts>=0)&(pts<=1)) and cv2.isContourConvex(pts)
                and cv2.contourArea(pts) >= .005):
            return None
        matrix = cv2.getPerspectiveTransform(pts,np.float32([[0,0],[w,0],[w,h],[0,h]]))
        return pts,matrix
    except (TypeError, ValueError, cv2.error):
        return None


def match_prev_vehicles(
    curr_dets: list[dict[str, Any]],
    prev_dets: list[dict[str, Any]] | None,
    scene_width_m: float,
    frame_dt_s: float,
    ground=None, aspect=1.0,
) -> list[dict[str, Any]]:
    """Pure coordinate + IoU matching across consecutive frames (zero ReID/identity features)."""
    if not prev_dets:
        return []

    dt = float(frame_dt_s)
    trajectories: list[dict[str, Any]] = []

    for cat in ("motor_vehicle", "non_motor_vehicle"):
        c_list = [d for d in curr_dets if d["category"] == cat]
        p_list = [d for d in prev_dets if d["category"] == cat]
        if not c_list or not p_list:
            continue

        cost = np.zeros((len(p_list), len(c_list)), dtype=np.float32)
        for i, pd in enumerate(p_list):
            for j, cd in enumerate(c_list):
                dist = math.hypot(cd["anchor"][0] - pd["anchor"][0], cd["anchor"][1] - pd["anchor"][1])
                iou = _box_iou(pd["bbox"], cd["bbox"])
                # Lower cost for closer ground anchor and higher box overlap
                cost[i, j] = dist - 0.12 * iou

        rows, cols = linear_sum_assignment(cost)
        for r, c in zip(rows, cols):
            pd, cd = p_list[r], c_list[c]
            dist = math.hypot(cd["anchor"][0] - pd["anchor"][0], cd["anchor"][1] - pd["anchor"][1])
            if dist <= 0.28:
                cd["prev_anchor"] = pd["anchor"]
                cd["displacement"] = round(dist, 4)
                speed = None
                distance = None
                if 0.01 <= dt <= 60:
                    if ground is not None:
                        pts,matrix = ground
                        anchors = np.float32([pd["anchor"],cd["anchor"]])
                        if all(cv2.pointPolygonTest(pts,tuple(map(float,p)),False)>=0 for p in anchors):
                            a,b=cv2.perspectiveTransform(anchors[None],matrix)[0]
                            distance=float(np.linalg.norm(a-b))
                    elif scene_width_m>0:
                        # Compatibility for clients explicitly supplying an orthographic scale.
                        distance=scene_width_m*math.hypot(cd["anchor"][0]-pd["anchor"][0],aspect*(cd["anchor"][1]-pd["anchor"][1]))
                # Reject near-ties between two possible matches.
                alternatives=np.concatenate([np.delete(cost[r,:],c),np.delete(cost[:,c],r)])
                if len(alternatives) and alternatives.min()-cost[r,c]<.015:
                    distance=None
                if distance is not None:
                    speed=distance*3.6/dt
                    cd.update(speed_kmh=round(speed,2),distance_m=round(distance,3),interval_s=round(dt,4),above_threshold=False)
                    cd["_speed"]=speed
                trajectories.append({
                    "det_id": cd["id"],
                    "category": cat,
                    "p1": pd["anchor"],
                    "p2": cd["anchor"],
                    "speed_kmh": cd.get("speed_kmh"),
                })
    return trajectories


@dataclass
class CachedTrafficFrame:
    analysis_id: str
    width: int
    height: int
    model_id: str
    raw_dets: list[dict[str, Any]]  # unfiltered down to conf >= 0.15 so live threshold edits work
    inference_ms: float


class TrafficIntrusionEngine:
    """Offline 3-class traffic detector + zone intrusion + fast non-motor crowd-weaving analyzer."""

    def __init__(self) -> None:
        self.device = detect_device()
        self.models: dict[str, Any] = {}
        self._cache: OrderedDict[str, CachedTrafficFrame] = OrderedDict()
        self._cache_limit = 128

    def available_models(self) -> list[dict[str, Any]]:
        out = []
        for k, meta in MODEL_REGISTRY.items():
            exists = (MODELS_DIR / meta["file"]).is_file()
            out.append({**meta, "id": k, "available": exists})
        return out

    def default_model_id(self) -> str:
        for mid in ("yolo26m", "yolo26s", "rtdetr_l", "yolo11l", "yolo11m"):
            if (MODELS_DIR / MODEL_REGISTRY[mid]["file"]).is_file():
                return mid
        return "yolo11m"

    def get_model(self, model_id: str) -> tuple[str, Any]:
        if model_id not in MODEL_REGISTRY or not (MODELS_DIR / MODEL_REGISTRY[model_id]["file"]).is_file():
            model_id = self.default_model_id()
        if model_id not in self.models:
            meta = MODEL_REGISTRY[model_id]
            wpath = str(MODELS_DIR / meta["file"])
            self.models[model_id] = RTDETR(wpath) if meta["arch"] == "rtdetr" else YOLO(wpath)
        return model_id, self.models[model_id]

    def warmup(self) -> None:
        mid = self.default_model_id()
        _, model = self.get_model(mid)
        dummy = Image.fromarray(np.zeros((480, 640, 3), dtype=np.uint8))
        model.predict(dummy, conf=0.25, imgsz=640, device=str(self.device), verbose=False)

    def _sync(self) -> None:
        if self.device.type == "mps":
            torch.mps.synchronize()
        elif self.device.type == "cuda":
            torch.cuda.synchronize()

    def _put_cache(self, entry: CachedTrafficFrame) -> None:
        self._cache[entry.analysis_id] = entry
        self._cache.move_to_end(entry.analysis_id)
        while len(self._cache) > self._cache_limit:
            self._cache.popitem(last=False)

    def get_cache(self, analysis_id: str) -> CachedTrafficFrame | None:
        return self._cache.get(analysis_id)

    def analyze_image(
        self,
        img: Image.Image,
        model_id: str | None = None,
        zones: list[dict[str, Any]] | None = None,
        count_lines: list[dict[str, Any]] | None = None,
        settings: dict[str, Any] | None = None,
        prev_detections: list[dict[str, Any]] | None = None,
        weather: bool = False,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        rgb = img.convert("RGB")
        w, h = rgb.size
        gray = cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2GRAY)
        bg_lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())

        chosen_id, model = self.get_model(model_id or self.default_model_id())

        self._sync()
        ti0 = time.perf_counter()
        # Predict all 6 relevant COCO classes down to low floor 0.18 so UI threshold edits work instantly
        res = model.predict(
            rgb,
            classes=TARGET_COCO_IDS,
            conf=0.18,
            imgsz=640 if chosen_id == "rtdetr_l" else 960,
            device=str(self.device),
            verbose=False,
        )
        views = [res[0]]
        if weather:
            from .weather import restore
            restored = restore(rgb)
            views.append(model.predict(restored, classes=TARGET_COCO_IDS, conf=0.18,
                         imgsz=640 if chosen_id == "rtdetr_l" else 960,
                         device=str(self.device), verbose=False)[0])
            other = "yolo11l" if chosen_id == "rtdetr_l" else "rtdetr_l"
            _, secondary = self.get_model(other)
            views.append(secondary.predict(restored, classes=TARGET_COCO_IDS,
                         conf=0.55, imgsz=960 if other == "yolo11l" else 640,
                         device=str(self.device), verbose=False)[0])
        self._sync()
        infer_ms = (time.perf_counter() - ti0) * 1000.0

        raw_dets: list[dict[str, Any]] = []
        for supplemental, view in enumerate(views):
            if supplemental == 1:
                original, raw_dets = raw_dets, []
            boxes = view.boxes
            if boxes is not None and len(boxes) > 0:
                xyxy = boxes.xyxy.cpu().numpy()
                confs = boxes.conf.cpu().numpy()
                clss = boxes.cls.cpu().numpy().astype(int)
                for idx, (box, conf, cid) in enumerate(zip(xyxy, confs, clss)):
                    if cid not in COCO_TO_CATEGORY:
                        continue
                    cat, cat_zh, sub = COCO_TO_CATEGORY[cid]
                    x1 = float(np.clip(box[0] / max(w, 1), 0.0, 1.0))
                    y1 = float(np.clip(box[1] / max(h, 1), 0.0, 1.0))
                    x2 = float(np.clip(box[2] / max(w, 1), 0.0, 1.0))
                    y2 = float(np.clip(box[3] / max(h, 1), 0.0, 1.0))
                    if supplemental == 2:
                        match = next((old for old in raw_dets if old["category"] == cat
                                      and _box_iou(old["bbox"], [x1, y1, x2, y2]) >= 0.35), None)
                        if match:
                            match["conf"] = max(match["conf"], round(float(conf), 3))
                            continue
                    area = (x2 - x1) * (y2 - y1)
                    if area < 0.00035:  # suppress distant micro-noise
                        continue
                    cx = (x1 + x2) * 0.5
                    # Ground-contact anchor near bottom edge of wheels/feet to eliminate perspective false alarms
                    gy = y2 - (y2 - y1) * 0.05
                    blur_score = _compute_motion_blur_ratio(gray, [x1, y1, x2, y2], bg_lap_var) if cat == "non_motor_vehicle" else 0.0
                    raw_dets.append({
                        "id": f"d{len(raw_dets)+1}",
                        "coco_id": int(cid),
                        "category": cat,
                        "category_zh": cat_zh,
                        "sublabel": sub,
                        "sublabel_zh": SUBLABEL_ZH.get(sub, sub),
                        "conf": round(float(conf), 3),
                        "bbox": [round(x1, 4), round(y1, 4), round(x2, 4), round(y2, 4)],
                        "anchor": [round(cx, 4), round(gy, 4)],
                        "blur_score": blur_score,
                    })

        analysis_id = uuid.uuid4().hex[:12]
        cached = CachedTrafficFrame(
            analysis_id=analysis_id,
            width=w,
            height=h,
            model_id=chosen_id,
            raw_dets=raw_dets,
            inference_ms=infer_ms,
        )
        self._put_cache(cached)

        payload = self.evaluate_rules(
            cached=cached,
            zones=zones or [],
            count_lines=count_lines or [],
            settings=settings,
            prev_detections=prev_detections,
        )
        if weather:
            from dataclasses import replace
            base = self.evaluate_rules(cached=replace(cached, raw_dets=original),
                                       zones=[], count_lines=[], settings=settings)
            payload["baseline"] = base["counts"]
        total_ms = (time.perf_counter() - t0) * 1000.0
        payload["timing"] = {
            "inference_ms": round(infer_ms, 1),
            "total_ms": round(total_ms, 1),
            "under_1s": total_ms < 1000.0,
        }
        return payload

    def evaluate_rules(
        self,
        cached: CachedTrafficFrame,
        zones: list[dict[str, Any]],
        count_lines: list[dict[str, Any]],
        settings: dict[str, Any] | None = None,
        prev_detections: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        cfg = {**DEFAULT_SETTINGS, **(settings or {})}
        conf_map = {
            "motor_vehicle": float(cfg["conf_motor"]),
            "non_motor_vehicle": float(cfg["conf_non_motor"]),
            "pedestrian": float(cfg["conf_pedestrian"]),
        }
        margin = float(cfg["inward_margin"])
        speed_th = float(cfg["speed_threshold_kmh"])
        ground=ground_map(cfg)
        scene_w = 0 if "ground_points" in cfg else float(cfg["scene_width_m"])
        dt_s = float(cfg["frame_dt_s"])
        weaving_ped_min = max(1, int(cfg["weaving_ped_min"]))

        # Filter detections by class-specific confidence threshold
        dets = [dict(d) for d in cached.raw_dets if d["conf"] >= conf_map[d["category"]]]
        associate_riders(dets)
        trajectories = match_prev_vehicles(dets, prev_detections, scene_w, dt_s, ground, cached.height/cached.width)
        for vehicle in dets:
            if "_speed" in vehicle:
                vehicle["above_threshold"]=vehicle.pop("_speed") >= speed_th

        # Evaluate zone intrusions using ground-contact anchor
        zone_results = []
        intrusion_events = []
        for z in zones:
            ztype = z.get("zone_type", "no_entry_zone")
            forbidden = z.get("forbidden_classes")
            if not forbidden:
                forbidden = ["motor_vehicle", "non_motor_vehicle"]
            pts = z.get("points", [])
            z_intruder_ids = []
            z_motor = 0
            z_non_motor = 0
            z_ped = 0

            for d in dets:
                inside, dist = _point_in_polygon(d["anchor"][0], d["anchor"][1], pts, margin=margin)
                if not inside:
                    continue
                if d["category"] == "pedestrian":
                    z_ped += 1
                    continue
                if d["category"] == "motor_vehicle":
                    z_motor += 1
                elif d["category"] == "non_motor_vehicle":
                    z_non_motor += 1

                if d["category"] in forbidden:
                    d.setdefault("alerts", []).append("zone_intrusion")
                    d["intrusion_zone"] = z.get("name", "禁行区")
                    z_intruder_ids.append(d["id"])
                    intrusion_events.append({
                        "event_type": "zone_intrusion",
                        "severity": "high" if d["category"] == "motor_vehicle" else "medium",
                        "title": f"{d['category_zh']}（{d['sublabel_zh']}）驶入{z.get('name', '禁行区')}",
                        "zone_id": z.get("id", "z1"),
                        "zone_name": z.get("name", "禁行区"),
                        "zone_type": ztype,
                        "det_id": d["id"],
                        "category": d["category"],
                        "category_zh": d["category_zh"],
                        "conf": d["conf"],
                        "is_advisory_only": True,
                        "requires_human_review": True,
                        "hint": "疑似车辆驶入步行/禁行区域，请值守人员人工复核现场画面",
                    })

            zone_results.append({
                "id": z.get("id", "z1"),
                "name": z.get("name", "禁行区"),
                "zone_type": ztype,
                "forbidden_classes": forbidden,
                "points": pts,
                "motor_count": z_motor,
                "non_motor_count": z_non_motor,
                "pedestrian_count": z_ped,
                "intrusion_count": len(z_intruder_ids),
                "intruder_ids": z_intruder_ids,
                "triggered": len(z_intruder_ids) > 0,
            })

        # Evaluate fast non-motor vehicle weaving through crowd
        walking_peds = [d for d in dets if d["category"] == "pedestrian" and not d.get("is_rider")]
        ped_zones = [z for z in zones if z.get("zone_type") == "pedestrian_zone"]
        weaving_events = []

        for d in dets:
            if d["category"] != "non_motor_vehicle":
                continue
            bx1, by1, bx2, by2 = d["bbox"]
            bw = max(bx2 - bx1, 0.05)
            # Proximity radius scales naturally with vehicle apparent size (perspective-aware)
            radius = max(0.14, min(0.26, bw * 2.2))
            nearby = []
            left_side = 0
            right_side = 0
            for p in walking_peds:
                dist = math.hypot(p["anchor"][0] - d["anchor"][0], p["anchor"][1] - d["anchor"][1])
                if dist <= radius:
                    nearby.append(p)
                    if p["anchor"][0] < d["anchor"][0]:
                        left_side += 1
                    else:
                        right_side += 1

            in_ped_zone = any(
                _point_in_polygon(d["anchor"][0], d["anchor"][1], pz.get("points", []), margin=0.0)[0]
                for pz in ped_zones
            )
            has_rider = bool(d.get("has_rider"))
            speed_kmh = d.get("speed_kmh")
            d["nearby_pedestrians"] = len(nearby)
            d["in_pedestrian_zone"] = in_ped_zone

            # Case A: Sequential multi-frame speed measurement
            if speed_kmh is not None:
                is_fast = d["above_threshold"]
                if is_fast and len(nearby) >= weaving_ped_min and has_rider:
                    d.setdefault("alerts", []).append("fast_weaving")
                    weaving_events.append({
                        "event_type": "fast_weaving",
                        "mode": "sequential_speed",
                        "severity": "high",
                        "title": f"疑似非机动车高速穿行人群（估算 {speed_kmh:.1f} km/h · 贴近 {len(nearby)} 名行人）",
                        "det_id": d["id"],
                        "speed_kmh": speed_kmh,
                        "nearby_pedestrians": len(nearby),
                        "has_rider": has_rider,
                        "blur_score": d["blur_score"],
                        "is_advisory_only": True,
                        "requires_human_review": True,
                        "hint": "连续帧测算车速偏高且近距穿行人群，请立即人工复核并视情引导降速/推行",
                    })
            else:
                # Case B: Single-frame risk inference (must have active rider to avoid parked-bike false alarms!)
                surrounded = (left_side >= 1 and right_side >= 1 and len(nearby) >= weaving_ped_min)
                dense_near = len(nearby) >= max(weaving_ped_min + 1, 3)
                in_zone_near = in_ped_zone and len(nearby) >= weaving_ped_min
                if has_rider and (surrounded or dense_near or in_zone_near):
                    # Estimate indicative risk score from crowd proximity + blur cue + pedestrian zone
                    risk_score = min(99, int(55 + len(nearby) * 8 + d["blur_score"] * 20 + (12 if in_ped_zone else 0)))
                    d.setdefault("alerts", []).append("crowd_proximity")
                    d["weaving_risk_score"] = risk_score
                    weaving_events.append({
                        "event_type": "crowd_proximity",
                        "mode": "single_frame_cue",
                        "severity": "high" if (in_ped_zone or risk_score >= 78) else "medium",
                        "title": f"疑似非机动车穿行人群（骑行中 · 贴近 {len(nearby)} 名行人 · 风险指数 {risk_score}）",
                        "det_id": d["id"],
                        "speed_kmh": None,
                        "nearby_pedestrians": len(nearby),
                        "has_rider": True,
                        "blur_score": d["blur_score"],
                        "risk_score": risk_score,
                        "is_advisory_only": True,
                        "requires_human_review": True,
                        "hint": "仅有位置线索，无法确认车速或穿行方向，请人工复核",
                    })

        # Evaluate count-line traffic flow crossings (cross-frame)
        line_results = []
        for cl in count_lines:
            p1, p2 = cl.get("p1", [0.1, 0.65]), cl.get("p2", [0.9, 0.65])
            m_cross = 0
            nm_cross = 0
            for tr in trajectories:
                if _segments_intersect(tr["p1"], tr["p2"], p1, p2):
                    if tr["category"] == "motor_vehicle":
                        m_cross += 1
                    elif tr["category"] == "non_motor_vehicle":
                        nm_cross += 1
            line_results.append({
                "id": cl.get("id", "c1"),
                "name": cl.get("name", "车流统计断面"),
                "p1": p1,
                "p2": p2,
                "motor_crossed": m_cross,
                "non_motor_crossed": nm_cross,
                "total_crossed": m_cross + nm_cross,
            })

        motor_n = sum(1 for d in dets if d["category"] == "motor_vehicle")
        non_motor_n = sum(1 for d in dets if d["category"] == "non_motor_vehicle")
        ped_n = sum(1 for d in dets if d["category"] == "pedestrian")
        rider_n = sum(1 for d in dets if d["category"] == "pedestrian" and d.get("is_rider"))
        parked_nm_n = sum(1 for d in dets if d["category"] == "non_motor_vehicle" and not d.get("has_rider"))

        all_events = weaving_events + intrusion_events
        if any(e["severity"] == "high" for e in all_events):
            alert_level = {"code": "high", "label": "高风险穿行/闯入提示", "color": "#ef4444"}
        elif len(all_events) > 0:
            alert_level = {"code": "medium", "label": "一般闯入/穿行风险提示", "color": "#f97316"}
        else:
            alert_level = {"code": "safe", "label": "通行态势正常", "color": "#10b981"}

        return {
            "ground_valid":ground is not None,
            "analysis_id": cached.analysis_id,
            "model_id": cached.model_id,
            "model_name": MODEL_REGISTRY[cached.model_id]["name"],
            "device": str(self.device),
            "image_size": {"width": cached.width, "height": cached.height},
            "counts": {
                "motor_vehicle": motor_n,
                "non_motor_vehicle": non_motor_n,
                "pedestrian": ped_n,
                "walking_pedestrian": ped_n - rider_n,
                "rider_count": rider_n,
                "parked_non_motor": parked_nm_n,
                "total_vehicles": motor_n + non_motor_n,
            },
            "alert_level": {**alert_level, "is_advisory_only": True, "requires_human_review": True},
            "events": all_events,
            "intrusion_events": intrusion_events,
            "weaving_events": weaving_events,
            "zones": zone_results,
            "count_lines": line_results,
            "trajectories": trajectories,
            "detections": dets,
            "settings": cfg,
            "compliance": {
                "offline_only": True,
                "face_recognition": False,
                "plate_recognition": False,
                "identity_matching": False,
                "auto_enforcement": False,
                "disclaimer": ADVISORY_DISCLAIMER,
            },
        }
