# -*- coding: utf-8 -*-
"""slide_naming：显示名只按独立通道数决定（.tif / .ome.tif）。

产品规则（2026-11-16）：单色进入一律 `.tif`，多色一律 `.ome.tif`，
不再为 KFB / KFBF / 任何来源格式开特例。RGB(A) 与 YCbCr 是同一幅颜色
图像的样本，T/Z 堆叠也不是独立通道。
"""

from __future__ import annotations

import numpy as np
import pytest

tifffile = pytest.importorskip("tifffile")

import slide_naming  # noqa: E402


def _write(tmp_path, name, data, *, photometric=None, ome=False):
    path = tmp_path / name
    kwargs = {"metadata": None}
    if photometric is not None:
        kwargs["photometric"] = photometric
    if ome:
        kwargs["ome"] = True
    tifffile.imwrite(str(path), data, **kwargs)
    return path


def test_rgb_stays_tif_even_when_stored_as_ome(tmp_path):
    """单幅 RGB 是一个颜色图像：OME-XML 封装不改后缀。"""
    data = np.zeros((64, 96, 3), dtype=np.uint8)
    path = _write(tmp_path, "rgb.ome.tif", data, photometric="rgb", ome=True)
    assert slide_naming.canonical_tiff_name(path, "rgb.ome.tif") == "rgb.tif"


def test_multichannel_becomes_ome(tmp_path):
    data = np.zeros((4, 64, 96), dtype=np.uint8)
    path = _write(tmp_path, "fl.tif", data, ome=True)
    assert slide_naming.canonical_tiff_name(path, "fl.tif") == "fl.ome.tif"


def test_existing_ome_name_is_not_doubled(tmp_path):
    data = np.zeros((4, 64, 96), dtype=np.uint8)
    path = _write(tmp_path, "scan.ome.tif", data, ome=True)
    assert slide_naming.canonical_tiff_name(path, "scan.ome.tif") == "scan.ome.tif"


def test_single_channel_stack_stays_tif(tmp_path):
    data = np.zeros((1, 32, 48), dtype=np.uint8)
    path = _write(tmp_path, "one.tif", data, ome=True)
    assert slide_naming.canonical_tiff_name(path, "one.tif") == "one.tif"


def test_uppercase_suffix_is_handled(tmp_path):
    data = np.zeros((3, 64, 96), dtype=np.uint8)
    path = _write(tmp_path, "UP.TIF", data, ome=True)
    assert slide_naming.canonical_tiff_name(path, "UP.TIF") == "UP.ome.tif"


def test_non_tiff_name_is_ignored(tmp_path):
    path = _write(tmp_path, "x.svs", np.zeros((16, 16, 3), dtype=np.uint8))
    assert slide_naming.canonical_tiff_name(path, "x.svs") is None
