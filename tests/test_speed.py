from app.engine import CachedTrafficFrame, ground_map
from app.main import engine, SpeedSequence, speed_demo, speed_sequence


def test_speed_alert_gate():
    assert speed_demo()["vehicle"]["speed_kmh"] == 21.6
    assert speed_demo()["events"][0]["mode"] == "sequential_speed"
    assert speed_demo(dt=1.5)["vehicle"]["speed_kmh"] == 7.2
    assert not speed_demo(dt=1.5)["events"]
    assert not speed_demo(threshold=22)["events"]
    assert not speed_demo(minimum=3)["events"]


def test_perspective_sequence(monkeypatch):
    # At the near edge the full 10 m width spans 80% of the image.
    frames = {}
    for key, x in [("a", .30), ("b", .50)]:
        bike = dict(id="B", category="non_motor_vehicle", conf=.95, blur_score=0,
                    anchor=[x,.9], bbox=[x-.05,.7,x+.05,.9])
        frames[key] = CachedTrafficFrame(key,960,540,"rtdetr_l",[bike],0)
    monkeypatch.setattr(engine,"get_cache",frames.get)
    cfg = dict(ground_points=[[.3,.2],[.7,.2],[.9,.9],[.1,.9]],
               ground_width=10,ground_depth=8,frame_dt_s=.5)
    req = SpeedSequence(ids=["a","b"],settings=cfg,zones=[],count_lines=[])
    first, second = speed_sequence(req)
    assert first["detections"][0].get("speed_kmh") is None
    assert second["detections"][0]["speed_kmh"] == 18
    assert not second["weaving_events"]
    req.settings["frame_dt_s"] = 1
    assert speed_sequence(req)[1]["detections"][0]["speed_kmh"] == 9
    req.settings["frame_dt_s"] = 0
    assert speed_sequence(req)[1]["detections"][0].get("speed_kmh") is None
    req.settings["frame_dt_s"] = .5
    req.settings["ground_points"] = [[0,0]]*4
    assert ground_map(req.settings) is None
    assert speed_sequence(req)[1]["detections"][0].get("speed_kmh") is None
