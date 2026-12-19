"""End-to-end automated verification for #02 车流统计与机动车、非机动车穿行识别."""

import json

from fastapi.testclient import TestClient

from backend.app.algorithms.riders import associate_riders
from backend.app.main import app
from backend.app.services.traffic import CachedTrafficFrame, TrafficIntrusionEngine


def test_rider_association_and_parked_bike_filtering():
    dets = [
        {
            "id": "b1",
            "category": "non_motor_vehicle",
            "bbox": [0.45, 0.60, 0.55, 0.80],
            "anchor": [0.50, 0.79],
        },
        {
            "id": "p1",
            "category": "pedestrian",
            "bbox": [0.46, 0.48, 0.54, 0.76],
            "anchor": [0.50, 0.75],
        },  # rider
        {
            "id": "b2",
            "category": "non_motor_vehicle",
            "bbox": [0.85, 0.70, 0.94, 0.85],
            "anchor": [0.90, 0.84],
        },  # parked
    ]
    associate_riders(dets)
    assert dets[0]["has_rider"] is True
    assert dets[1]["is_rider"] is True
    assert dets[2]["has_rider"] is False


def test_sequential_fast_weaving_speed_detection():
    eng = TrafficIntrusionEngine()
    prev_dets = [
        {
            "id": "b1",
            "category": "non_motor_vehicle",
            "category_zh": "非机动车",
            "sublabel": "motorcycle",
            "sublabel_zh": "电动车/摩托",
            "conf": 0.85,
            "bbox": [0.30, 0.60, 0.38, 0.78],
            "anchor": [0.34, 0.77],
            "blur_score": 0.2,
        }
    ]
    curr_raw = [
        {
            "id": "b1",
            "coco_id": 3,
            "category": "non_motor_vehicle",
            "category_zh": "非机动车",
            "sublabel": "motorcycle",
            "sublabel_zh": "电动车/摩托",
            "conf": 0.85,
            "bbox": [0.45, 0.60, 0.53, 0.78],
            "anchor": [0.49, 0.77],
            "blur_score": 0.3,
        },
        {
            "id": "p1",
            "coco_id": 0,
            "category": "pedestrian",
            "category_zh": "行人",
            "sublabel": "person",
            "sublabel_zh": "行人",
            "conf": 0.85,
            "bbox": [0.40, 0.58, 0.44, 0.76],
            "anchor": [0.42, 0.75],
            "blur_score": 0.0,
        },
        {
            "id": "p2",
            "coco_id": 0,
            "category": "pedestrian",
            "category_zh": "行人",
            "sublabel": "person",
            "sublabel_zh": "行人",
            "conf": 0.85,
            "bbox": [0.54, 0.58, 0.58, 0.76],
            "anchor": [0.56, 0.75],
            "blur_score": 0.0,
        },
    ]
    curr_raw.append(
        dict(
            curr_raw[1], id="rider", bbox=[0.46, 0.43, 0.52, 0.74], anchor=[0.49, 0.74]
        )
    )
    cached = CachedTrafficFrame("cid1", 960, 540, "rtdetr_l", curr_raw, 45.0)
    res = eng.evaluate_rules(
        cached=cached,
        zones=[],
        count_lines=[],
        settings={
            "speed_threshold_kmh": 15.0,
            "scene_width_m": 18.0,
            "frame_dt_s": 0.5,
            "weaving_ped_min": 2,
        },
        prev_detections=prev_dets,
    )
    assert len(res["weaving_events"]) == 1
    assert res["weaving_events"][0]["mode"] == "sequential_speed"
    assert res["weaving_events"][0]["speed_kmh"] > 15.0


def test_api_end_to_end_intrusion_weaving_presets_and_compliance(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "backend.app.api.routes.REVIEW_LOG_PATH", tmp_path / "review.json"
    )
    monkeypatch.setattr(
        "backend.app.api.routes.SAVED_ZONES_PATH", tmp_path / "zones.json"
    )
    with TestClient(app) as client:
        st = client.get("/api/status").json()
        assert st["offline_mode"] is True
        assert st["face_recognition"] is False
        assert st["plate_recognition"] is False
        assert st["auto_enforcement"] is False

        scenarios = client.get("/api/scenarios").json()["scenarios"]
        assert len(scenarios) >= 3

        # 1. Pedestrian street e-bike weaving + parked bikes filtered out
        sc1 = scenarios[0]
        r1 = client.post(
            "/api/analyze",
            data={
                "sample_file": sc1["frames"][0]["file"],
                "model_id": "rtdetr_l",
                "zones_json": json.dumps(sc1["default_zones"]),
                "count_lines_json": json.dumps(sc1["default_count_lines"]),
            },
        )
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["timing"]["total_ms"] < 1000.0
        assert d1["counts"]["non_motor_vehicle"] >= 2
        assert d1["counts"]["parked_non_motor"] >= 1
        assert len(d1["weaving_events"]) >= 1
        assert all(
            e["event_type"] == "crowd_proximity" and e["speed_kmh"] is None
            for e in d1["weaving_events"]
        )
        assert len(d1["intrusion_events"]) >= 1

        # 2. Car intrusion into pedestrian plaza vs normal outer road (zero FP on outer road!)
        sc2 = scenarios[1]
        r2 = client.post(
            "/api/analyze",
            data={
                "sample_file": sc2["frames"][0]["file"],
                "model_id": "rtdetr_l",
                "zones_json": json.dumps(sc2["default_zones"]),
                "count_lines_json": json.dumps(sc2["default_count_lines"]),
            },
        )
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["timing"]["total_ms"] < 1000.0
        assert d2["counts"]["motor_vehicle"] >= 3
        # Plaza has 1 intruding car + 1 e-bike (<=2 intrusions), NOT the 3 outer-road vehicles!
        assert 1 <= len(d2["intrusion_events"]) <= 2

        # 3. Zone preset save, list, delete persistence
        sv = client.post(
            "/api/zones/presets",
            json={
                "name": "验收测试禁行方案",
                "zones": sc2["default_zones"],
                "count_lines": sc2["default_count_lines"],
            },
        )
        assert sv.status_code == 200
        pid = sv.json()["preset"]["id"]
        listed = client.get("/api/zones/presets").json()["presets"]
        assert any(p["id"] == pid for p in listed)
        dl = client.delete(f"/api/zones/presets/{pid}")
        assert dl.status_code == 200

        # 4. Human review log
        rev = client.post(
            "/api/reviews",
            json={
                "analysis_id": d2["analysis_id"],
                "source_name": "ai_car_intrusion_pedestrian.jpg",
                "event_summary": "机动车驶入步行广场禁行区",
                "decision": "confirmed",
                "reviewer": "验收自测员",
                "note": "人工复核确认",
            },
        )
        assert rev.status_code == 200
        assert rev.json()["ok"] is True
