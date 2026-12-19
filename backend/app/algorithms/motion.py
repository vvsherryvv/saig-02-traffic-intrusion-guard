from __future__ import annotations

import cv2
import numpy as np


def _compute_motion_blur_ratio(
    gray: np.ndarray, bbox: list[float], bg_var: float
) -> float:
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
