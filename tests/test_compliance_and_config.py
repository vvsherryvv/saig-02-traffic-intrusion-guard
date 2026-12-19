"""CI-safe static, configuration, and compliance red-line checks (no large weights required)."""
from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_python_sources_parse_cleanly():
    for rel in ['app/main.py', 'app/engine.py']:
        p = ROOT / rel
        assert p.is_file(), f"Missing source file: {rel}"
        ast.parse(p.read_text(encoding="utf-8"), filename=rel)


def test_edge_config_declares_offline_compliance():
    cfg = (ROOT / "configs/edge_config.yaml").read_text(encoding="utf-8")
    for line in (
        "offline_only: true",
        "face_recognition: false",
        "plate_recognition: false",
        "auto_enforcement: false",
        "human_review_required: true",
    ):
        assert line in cfg, f"Missing compliance declaration: {line}"


def test_no_face_or_plate_recognition_imports():
    tree = ast.parse((ROOT / "app/main.py").read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(a.name.split(".")[0].lower() for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module.split(".")[0].lower())
    assert not (imported & {'easyocr', 'insightface', 'deepface', 'hyperlpr', 'face_recognition'})
