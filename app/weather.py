"""Robust contrast recovery for veiled images, without generative reconstruction."""

import numpy as np
from PIL import Image


def restore(rgb):
    gray = rgb.convert("L")
    gray.thumbnail((320, 320))
    low, high = np.percentile(np.asarray(gray), [1, 99])
    gain = min(2.8, 245 / max(1, high - low))
    lut = np.clip((np.arange(256) - low) * gain + 5, 0, 255)
    return rgb.point(lut.round().astype(int).tolist() * 3)
