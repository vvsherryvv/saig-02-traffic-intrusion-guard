from __future__ import annotations

import math
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np
import torch
from PIL import Image
from ultralytics import RTDETR, YOLO

from backend.app.algorithms.calibration import ground_map
from backend.app.algorithms.geometry import (
    _box_iou,
    _point_in_polygon,
    _segments_intersect,
)
from backend.app.algorithms.motion import _compute_motion_blur_ratio
from backend.app.algorithms.riders import associate_riders
from backend.app.algorithms.tracking import match_prev_vehicles
from backend.app.core.config import (
    ADVISORY_DISCLAIMER,
    COCO_TO_CATEGORY,
    DEFAULT_SETTINGS,
    MODEL_REGISTRY,
    MODELS_DIR,
    SUBLABEL_ZH,
    TARGET_COCO_IDS,
)
from backend.app.infrastructure.device import detect_device


@dataclass
class CachedTrafficFrame:
    analysis_id: str
    width: int
    height: int
    model_id: str
    raw_dets: list[
        dict[str, Any]
    ]  # unfiltered down to conf >= 0.15 so live threshold edits work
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
        if (
            model_id not in MODEL_REGISTRY
            or not (MODELS_DIR / MODEL_REGISTRY[model_id]["file"]).is_file()
        ):
            model_id = self.default_model_id()
        if model_id not in self.models:
            meta = MODEL_REGISTRY[model_id]
            wpath = str(MODELS_DIR / meta["file"])
            self.models[model_id] = (
                RTDETR(wpath) if meta["arch"] == "rtdetr" else YOLO(wpath)
            )
        return model_id, self.models[model_id]

    def warmup(self) -> None:
        mid = self.default_model_id()
        _, model = self.get_model(mid)
        dummy = Image.fromarray(np.zeros((480, 640, 3), dtype=np.uint8))
        model.predict(
            dummy, conf=0.25, imgsz=640, device=str(self.device), verbose=False
        )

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
            from backend.app.algorithms.weather import restore

            restored = restore(rgb)
            views.append(
                model.predict(
                    restored,
                    classes=TARGET_COCO_IDS,
                    conf=0.18,
                    imgsz=640 if chosen_id == "rtdetr_l" else 960,
                    device=str(self.device),
                    verbose=False,
                )[0]
            )
            other = "yolo11l" if chosen_id == "rtdetr_l" else "rtdetr_l"
            _, secondary = self.get_model(other)
            views.append(
                secondary.predict(
                    restored,
                    classes=TARGET_COCO_IDS,
                    conf=0.55,
                    imgsz=960 if other == "yolo11l" else 640,
                    device=str(self.device),
                    verbose=False,
                )[0]
            )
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
                        match = next(
                            (
                                old
                                for old in raw_dets
                                if old["category"] == cat
                                and _box_iou(old["bbox"], [x1, y1, x2, y2]) >= 0.35
                            ),
                            None,
                        )
                        if match:
                            match["conf"] = max(match["conf"], round(float(conf), 3))
                            continue
                    area = (x2 - x1) * (y2 - y1)
                    if area < 0.00035:  # suppress distant micro-noise
                        continue
                    cx = (x1 + x2) * 0.5
                    # Ground-contact anchor near bottom edge of wheels/feet to eliminate perspective false alarms
                    gy = y2 - (y2 - y1) * 0.05
                    blur_score = (
                        _compute_motion_blur_ratio(gray, [x1, y1, x2, y2], bg_lap_var)
                        if cat == "non_motor_vehicle"
                        else 0.0
                    )
                    raw_dets.append(
                        {
                            "id": f"d{len(raw_dets) + 1}",
                            "coco_id": int(cid),
                            "category": cat,
                            "category_zh": cat_zh,
                            "sublabel": sub,
                            "sublabel_zh": SUBLABEL_ZH.get(sub, sub),
                            "conf": round(float(conf), 3),
                            "bbox": [
                                round(x1, 4),
                                round(y1, 4),
                                round(x2, 4),
                                round(y2, 4),
                            ],
                            "anchor": [round(cx, 4), round(gy, 4)],
                            "blur_score": blur_score,
                        }
                    )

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

            base = self.evaluate_rules(
                cached=replace(cached, raw_dets=original),
                zones=[],
                count_lines=[],
                settings=settings,
            )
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
        ground = ground_map(cfg)
        scene_w = 0 if "ground_points" in cfg else float(cfg["scene_width_m"])
        dt_s = float(cfg["frame_dt_s"])
        weaving_ped_min = max(1, int(cfg["weaving_ped_min"]))

        # Filter detections by class-specific confidence threshold
        dets = [
            dict(d) for d in cached.raw_dets if d["conf"] >= conf_map[d["category"]]
        ]
        associate_riders(dets)
        trajectories = match_prev_vehicles(
            dets, prev_detections, scene_w, dt_s, ground, cached.height / cached.width
        )
        for vehicle in dets:
            if "_speed" in vehicle:
                vehicle["above_threshold"] = vehicle.pop("_speed") >= speed_th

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
                inside, dist = _point_in_polygon(
                    d["anchor"][0], d["anchor"][1], pts, margin=margin
                )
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
                    intrusion_events.append(
                        {
                            "event_type": "zone_intrusion",
                            "severity": "high"
                            if d["category"] == "motor_vehicle"
                            else "medium",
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
                        }
                    )

            zone_results.append(
                {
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
                }
            )

        # Evaluate fast non-motor vehicle weaving through crowd
        walking_peds = [
            d for d in dets if d["category"] == "pedestrian" and not d.get("is_rider")
        ]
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
                dist = math.hypot(
                    p["anchor"][0] - d["anchor"][0], p["anchor"][1] - d["anchor"][1]
                )
                if dist <= radius:
                    nearby.append(p)
                    if p["anchor"][0] < d["anchor"][0]:
                        left_side += 1
                    else:
                        right_side += 1

            in_ped_zone = any(
                _point_in_polygon(
                    d["anchor"][0], d["anchor"][1], pz.get("points", []), margin=0.0
                )[0]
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
                    weaving_events.append(
                        {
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
                        }
                    )
            else:
                # Case B: Single-frame risk inference (must have active rider to avoid parked-bike false alarms!)
                surrounded = (
                    left_side >= 1
                    and right_side >= 1
                    and len(nearby) >= weaving_ped_min
                )
                dense_near = len(nearby) >= max(weaving_ped_min + 1, 3)
                in_zone_near = in_ped_zone and len(nearby) >= weaving_ped_min
                if has_rider and (surrounded or dense_near or in_zone_near):
                    # Estimate indicative risk score from crowd proximity + blur cue + pedestrian zone
                    risk_score = min(
                        99,
                        int(
                            55
                            + len(nearby) * 8
                            + d["blur_score"] * 20
                            + (12 if in_ped_zone else 0)
                        ),
                    )
                    d.setdefault("alerts", []).append("crowd_proximity")
                    d["weaving_risk_score"] = risk_score
                    weaving_events.append(
                        {
                            "event_type": "crowd_proximity",
                            "mode": "single_frame_cue",
                            "severity": "high"
                            if (in_ped_zone or risk_score >= 78)
                            else "medium",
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
                        }
                    )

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
            line_results.append(
                {
                    "id": cl.get("id", "c1"),
                    "name": cl.get("name", "车流统计断面"),
                    "p1": p1,
                    "p2": p2,
                    "motor_crossed": m_cross,
                    "non_motor_crossed": nm_cross,
                    "total_crossed": m_cross + nm_cross,
                }
            )

        motor_n = sum(1 for d in dets if d["category"] == "motor_vehicle")
        non_motor_n = sum(1 for d in dets if d["category"] == "non_motor_vehicle")
        ped_n = sum(1 for d in dets if d["category"] == "pedestrian")
        rider_n = sum(
            1 for d in dets if d["category"] == "pedestrian" and d.get("is_rider")
        )
        parked_nm_n = sum(
            1
            for d in dets
            if d["category"] == "non_motor_vehicle" and not d.get("has_rider")
        )

        all_events = weaving_events + intrusion_events
        if any(e["severity"] == "high" for e in all_events):
            alert_level = {
                "code": "high",
                "label": "高风险穿行/闯入提示",
                "color": "#ef4444",
            }
        elif len(all_events) > 0:
            alert_level = {
                "code": "medium",
                "label": "一般闯入/穿行风险提示",
                "color": "#f97316",
            }
        else:
            alert_level = {"code": "safe", "label": "通行态势正常", "color": "#10b981"}

        return {
            "ground_valid": ground is not None,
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
            "alert_level": {
                **alert_level,
                "is_advisory_only": True,
                "requires_human_review": True,
            },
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
