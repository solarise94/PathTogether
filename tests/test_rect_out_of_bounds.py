# -*- coding: utf-8 -*-
"""人工矩形允许部分超框（保交集）+ 裁图导出补白底全链路测试。

覆盖：
  1. share_shared 纯函数：rect 允许负坐标、arrow/freehand/polygon 仍要求 >=0；
     _validate_rect_bounds 默认严格图内，allow_partial_oob=True 允许四边/全包超框、
     拒绝完全脱离切片；
  2. 主站人工标注（POST /api/annotation、PATCH /api/annotation/id/<id>、
     PATCH /api/annotation/<token>/<index>）：超上/下/左/右/全包保存成功，完全脱离 400；
  3. AI 标注（/internal/ai/annotate 与 plugin v1 annotate）：负坐标与右/下越界仍 400；
  4. 分享页 preset_only（6.5×6.5mm 窄长切片超框创建与平移编辑通过、脱离切片拒绝）；
  5. 主站与分享页 /api/crop（w/h 与 size 兼容分支）：
     - 输出尺寸精确等于 w×h；
     - read_region 仅收到图内交集坐标，绝不传负坐标；
     - 超框区像素为纯白 (255, 255, 255)，图内交集像素与原图逐像素一致；
     - RGBA 透明像素合成到白底而非黑底；
     - crop_guard 按完整输出画布 w*h 限流与硬闸（解码前拒绝）；
     - 负坐标下载文件名安全合法；
  6. GeoJSON 导出（annotation_export.py）：含负坐标与越界矩形正常导出为 5 点闭合 Polygon。
"""
import io
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import _bootstrap  # noqa: E402,F401
UPLOAD_DIR = _bootstrap.UPLOAD_DIR
import pytest  # noqa: E402
from PIL import Image  # noqa: E402

import annotation_export  # noqa: E402
import app as app_mod  # noqa: E402
import crop_guard  # noqa: E402
import share_server as share_srv  # noqa: E402
import share_shared  # noqa: E402
import share_store  # noqa: E402
import user_store  # noqa: E402
from _pt_helpers import csrf_client, isolate_app, register_slide_row  # noqa: E402

# 窄长切片场景：1000 × 585 px @ 10 µm/px (= 10.00 × 5.85 mm)，高度小于 6.5mm (650px)
NARROW_W = 1000
NARROW_H = 585
NARROW_MPP = 10.0


@pytest.fixture(autouse=True)
def _isolate(monkeypatch, tmp_path):
    _, up_dir = isolate_app(monkeypatch, tmp_path, UPLOAD_DIR, clear_stores=True)
    for child in up_dir.iterdir():
        if child.is_file():
            child.unlink()
    monkeypatch.setattr(crop_guard, "CROP_MAX_PIXELS", 4096 ** 2)
    monkeypatch.setattr(crop_guard, "_PIXEL_WINDOW",
                        crop_guard.SlidingPixelWindow(crop_guard.CROP_PIXEL_BUDGET_PER_MIN))
    monkeypatch.setattr(crop_guard, "_CONCURRENCY_GATE",
                        crop_guard._ConcurrencyGate(crop_guard.CROP_MAX_CONCURRENT))
    monkeypatch.setattr(app_mod, "_annotation_slide_bounds",
                        lambda safe, path=None: (float(NARROW_W), float(NARROW_H)))
    monkeypatch.setattr(share_srv, "_slide_dims_and_mpp",
                        lambda safe, path=None: (NARROW_W, NARROW_H, NARROW_MPP, NARROW_MPP))
    yield


def _touch(name="narrow.svs"):
    p = Path(UPLOAD_DIR) / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"svs-stub")
    register_slide_row(name)
    return name


def _setup_owner(slide="narrow.svs"):
    owner = user_store.create_user("owner@x.com", "ownerpass123456", role="owner")
    share_store.set_owner_user_id(owner["user_id"])
    share_store.set_slide_meta(slide, owner_user_id=owner["user_id"])
    return owner


def _client():
    app_mod.app.config["TESTING"] = True
    app_mod.AUTH_ENABLED = True
    c = csrf_client(app_mod.app.test_client())
    r = c.post("/login", data={"username": "owner@x.com",
                               "password": "ownerpass123456"})
    assert r.status_code in (200, 302), r.get_data(as_text=True)
    return c


def _share_client():
    share_srv.app.config["TESTING"] = True
    return share_srv.app.test_client()


@contextmanager
def _borrow_pair_ctx(pair):
    yield pair


def _mock_textured_slide(mod, dims=(200, 120), mode="RGB", transparent_origin=False):
    """生成带位置编码像素的 fake osr，并记录每次 read_region 参数。"""
    w_slide, h_slide = dims
    calls = []
    osr = mock.Mock(dimensions=(w_slide, h_slide))

    def _read_region(xy, level, size):
        rx, ry = xy
        rw, rh = size
        calls.append((rx, ry, level, rw, rh))
        assert rx >= 0 and ry >= 0, "不得把负坐标传给 osr.read_region"
        assert rx + rw <= w_slide and ry + rh <= h_slide, "read_region 不得越界"
        img = Image.new(mode, (rw, rh))
        px = img.load()
        for dy in range(rh):
            for dx in range(rw):
                gx = rx + dx
                gy = ry + dy
                if mode == "RGBA":
                    if transparent_origin and gx == 0 and gy == 0:
                        px[dx, dy] = (0, 0, 0, 0)
                    else:
                        px[dx, dy] = ((gx * 3 + 17) % 250, (gy * 5 + 31) % 250, 120, 255)
                else:
                    px[dx, dy] = ((gx * 3 + 17) % 250, (gy * 5 + 31) % 250, 120)
        return img

    osr.read_region.side_effect = _read_region
    pair = {"osr": osr}
    fake_entry = {"pool": None, "sem": None}
    p1 = mock.patch.object(mod, "_get_slide", return_value=fake_entry)
    p2 = mock.patch.object(mod.slide_cache, "borrow_pair",
                           side_effect=lambda _e: _borrow_pair_ctx(pair))
    if mod is app_mod:
        p3 = mock.patch.object(app_mod, "_resolve_pair_context",
                               side_effect=lambda *a, **k: (None, None))
        p4 = mock.patch.object(app_mod, "_region_view",
                               side_effect=lambda p, c, f: p["osr"])
    else:
        p3 = mock.patch.object(share_srv, "_resolve_pair",
                               side_effect=lambda *a, **k: (None, None))
        p4 = mock.patch.object(share_srv, "_region_view",
                               side_effect=lambda p, c, f: p["osr"])
    return (p1, p2, p3, p4), osr, calls


# =========================================================================== #
# 1. share_shared 纯函数契约
# =========================================================================== #
def test_validate_geom_allows_negative_rect_but_keeps_other_types_non_negative():
    g = share_shared._validate_geom("rect", {"x": -120, "y": -32, "w": 650, "h": 650})
    assert (g["x"], g["y"], g["w"], g["h"]) == (-120, -32, 650, 650)

    g_v1 = share_shared._validate_geom("rect", {"x": -10, "y": -20, "side_px": 100})
    assert (g_v1["x"], g_v1["y"], g_v1["side_px"]) == (-10, -20, 100)

    # arrow / freehand / polygon 仍强制 >= 0
    with pytest.raises(ValueError):
        share_shared._validate_geom("arrow", {"x1": -1, "y1": 0, "x2": 10, "y2": 10})
    with pytest.raises(ValueError):
        share_shared._validate_geom("freehand", {"points": [[-1, 0], [10, 0], [10, 10]]})
    with pytest.raises(ValueError):
        share_shared._validate_geom("polygon", {"points": [[-1, 0], [10, 0], [10, 10]]})


def test_validate_rect_bounds_strict_default_vs_partial_oob():
    # 默认严格图内（不误放宽）
    assert share_shared._validate_rect_bounds(-10, 0, 100, 100, 1000, 585) is not None
    assert share_shared._validate_rect_bounds(0, 500, 100, 100, 1000, 585) is not None

    # allow_partial_oob=True：四边超框与全包切片均放行
    for rx, ry, rw, rh in (
        (-50, 10, 100, 100),       # 超左
        (950, 10, 100, 100),       # 超右
        (10, -50, 100, 100),       # 超上
        (10, 520, 100, 100),       # 超下
        (175, -32, 650, 650),      # 窄切片上下同超
        (-100, -100, 1300, 900),   # 全包切片
        (-99, 0, 100, 10),         # 左边 1px 交集
        (999, 584, 100, 100),      # 右下角 1×1px 交集
    ):
        assert share_shared._validate_rect_bounds(
            rx, ry, rw, rh, 1000, 585, allow_partial_oob=True) is None

    # 完全脱离切片（无交集）拒绝
    for rx, ry, rw, rh in (
        (-100, 0, 100, 100),       # x+w == 0
        (1000, 0, 100, 100),       # x == W
        (0, -100, 100, 100),       # y+h == 0
        (0, 585, 100, 100),        # y == H
        (-500, -500, 100, 100),
    ):
        err = share_shared._validate_rect_bounds(
            rx, ry, rw, rh, 1000, 585, allow_partial_oob=True)
        assert err is not None and "无有效交集" in err


# =========================================================================== #
# 2. 主站人工矩形创建 & PATCH（四边/全包成功，脱离拒绝）
# =========================================================================== #
@pytest.mark.parametrize("rx,ry,rw,rh", [
    (-40, 20, 200, 200),         # 左超框
    (900, 20, 200, 200),         # 右超框
    (100, -40, 200, 200),        # 上超框
    (100, 480, 200, 200),        # 下超框
    (175, -32, 650, 650),        # 6.5×6.5mm 窄切片上下双超
    (-80, -60, 1200, 800),       # 全包切片
])
def test_human_post_and_patch_all_oob_sides(rx, ry, rw, rh):
    _touch()
    _setup_owner()
    c = _client()
    r = c.post("/api/annotation", json={
        "slide": "narrow.svs", "type": "rect", "label": "OOB",
        "x": rx, "y": ry, "w": rw, "h": rh,
    })
    assert r.status_code == 200, r.get_data(as_text=True)
    aid = r.get_json()["annotation_id"]
    stored = share_store.get_roi_by_annotation_id(aid)
    assert (stored["x"], stored["y"], stored["w"], stored["h"]) == (rx, ry, rw, rh)

    # PATCH /api/annotation/id/<id> 移到另一个超框位置 → 200
    r2 = c.patch("/api/annotation/id/%s" % aid, json={
        "geom": {"x": -10, "y": -15, "w": rw, "h": rh},
    })
    assert r2.status_code == 200, r2.get_data(as_text=True)
    updated = share_store.get_roi_by_annotation_id(aid)
    assert (updated["x"], updated["y"], updated["w"], updated["h"]) == (-10, -15, rw, rh)

    # PATCH /api/annotation/id/<id> 完全脱离切片 → 400
    r3 = c.patch("/api/annotation/id/%s" % aid, json={
        "geom": {"x": NARROW_W, "y": 0, "w": 100, "h": 100},
    })
    assert r3.status_code == 400


# =========================================================================== #
# 3. AI 标注仍保持严格图内校验（负坐标与右/下超界 400）
# =========================================================================== #
def test_ai_annotate_still_rejects_any_oob(monkeypatch):
    _touch()
    monkeypatch.setattr(app_mod, "_require_internal", lambda: None)
    monkeypatch.setattr(app_mod, "_demo_public_mode", lambda: False)
    monkeypatch.setattr(app_mod, "_audit", lambda *a, **k: None)
    monkeypatch.setattr(app_mod, "_ai_write_revision", lambda gate, safe: "rev0")
    monkeypatch.setattr(app_mod, "_require_plugin_token",
                        lambda scope=None: ({"sub": "inst1"}, None))
    grant = {"grant_id": "g1", "slide": "narrow.svs", "installation_id": "inst1",
             "created_by_user_id": "u1", "session_id": "sess1"}
    monkeypatch.setattr(app_mod, "_verify_run_grant",
                        lambda *a, **k: (True, ""))
    monkeypatch.setattr(app_mod.share_store, "get_run_grant", lambda gid: grant)
    monkeypatch.setattr(app_mod, "_archived_slide_names", lambda: [])
    monkeypatch.setattr(app_mod.share_store, "get_plugin_installation",
                        lambda iid: {"plugin_id": "histopilot", "version": "0"})

    c = app_mod.app.test_client()
    for bad in (
        {"x": -10, "y": 10, "width_px": 100, "height_px": 100},
        {"x": 10, "y": -32, "width_px": 650, "height_px": 650},
        {"x": 950, "y": 10, "width_px": 100, "height_px": 100},
        {"x": 10, "y": 500, "width_px": 100, "height_px": 100},
    ):
        r_int = c.post("/internal/ai/annotate",
                       json=dict({"slide": "narrow.svs", "label": "AI"}, **bad))
        assert r_int.status_code == 400, (bad, r_int.get_data(as_text=True))
        r_plg = c.post("/api/plugin/v1/slides/narrow.svs/annotations",
                       json=dict({"label": "AI", "session_id": "sess1"}, **bad),
                       headers={"X-Run-Grant": "g1"})
        assert r_plg.status_code == 400, (bad, r_plg.get_data(as_text=True))


# =========================================================================== #
# 4. 分享页 preset_only：6.5×6.5mm 窄切片超框允许，脱离拒绝
# =========================================================================== #
def test_share_preset_only_65mm_oob_allowed_and_disjoint_rejected():
    _touch()
    _setup_owner()
    tok = share_store.create_share(["narrow.svs"], 1, roi_sizes=[6.0, 6.5])["token"]
    sc = _share_client()

    # 6.5mm @ 10µm/px = 650px > NARROW_H (585px)，居中放置 y=-32 合法
    r = sc.post("/s/%s/api/roi" % tok, json={
        "slide": "narrow.svs", "type": "rect", "label": "Dr.A",
        "x": 175, "y": -32, "side_px": 650, "size_mm": 6.5,
    })
    assert r.status_code == 200, r.get_data(as_text=True)

    # 通过 by-id PATCH 拖到左上角超框 (x=-200, y=-32) 仍为 6.5mm 正方形 → 200
    rois = share_store.list_rois(tok)
    aid = rois[0]["annotation_id"]
    r2 = sc.patch("/s/%s/api/roi/id/%s" % (tok, aid), json={
        "geom": {"x": -200, "y": -32, "w": 650, "h": 650},
    })
    assert r2.status_code == 200, r2.get_data(as_text=True)
    got = r2.get_json()
    assert (got["x"], got["y"], got["w"], got["h"]) == (-200, -32, 650, 650)

    # 完全脱离切片 → 400
    r3 = sc.post("/s/%s/api/roi" % tok, json={
        "slide": "narrow.svs", "type": "rect", "label": "Dr.A",
        "x": -650, "y": 0, "side_px": 650, "size_mm": 6.5,
    })
    assert r3.status_code == 400

    # preset_only 下仍拒绝非预设尺寸（如 650×585 非正方形）→ 403
    r4 = sc.post("/s/%s/api/roi" % tok, json={
        "slide": "narrow.svs", "type": "rect", "label": "Dr.A",
        "x": 0, "y": 0, "w": 650, "h": 585, "size_mm": 6.5,
    })
    assert r4.status_code == 403


# =========================================================================== #
# 5. 主站与分享页 /api/crop 超框补白底逐像素验证 + crop_guard 完整画布闸门
# =========================================================================== #
@pytest.mark.parametrize("query,expect_size,expect_call,x0,y0", [
    # 窄切片 200×120：上下双超 (x=20, y=-15, w=150, h=150)
    ("x=20&y=-15&w=150&h=150", (150, 150), (20, 0, 0, 150, 120), 20, -15),
    # 旧 size 分支上下双超，同样输出完整 150×150 不缩水
    ("x=20&y=-15&size=150", (150, 150), (20, 0, 0, 150, 120), 20, -15),
    # 四边全包切片 (x=-10, y=-20, w=230, h=160)
    ("x=-10&y=-20&w=230&h=160", (230, 160), (0, 0, 0, 200, 120), -10, -20),
    # 左上角超框
    ("x=-30&y=-10&w=80&h=60", (80, 60), (0, 0, 0, 50, 50), -30, -10),
    # 右下角超框
    ("x=170&y=90&w=60&h=50", (60, 50), (170, 90, 0, 30, 30), 170, 90),
])
def test_main_and_share_crop_white_padding_pixels(query, expect_size, expect_call, x0, y0):
    _touch()
    _setup_owner()
    tok = share_store.create_share(["narrow.svs"], 1)["token"]
    c = _client()
    sc = _share_client()
    slide_w, slide_h = 200, 120

    for is_share in (False, True):
        mod = share_srv if is_share else app_mod
        patches, _osr, calls = _mock_textured_slide(mod, dims=(slide_w, slide_h), mode="RGB")
        with patches[0], patches[1], patches[2], patches[3]:
            url = (("/s/%s/api/slide/narrow.svs/crop?" % tok) if is_share
                   else "/api/slide/narrow.svs/crop?") + query
            r = (sc if is_share else c).get(url)
            assert r.status_code == 200, r.get_data(as_text=True)
            assert calls == [expect_call]
            cd = r.headers.get("Content-Disposition", "")
            assert ".png" in cd and "\n" not in cd and "\r" not in cd
            if x0 < 0:
                assert str(x0) in cd

            img = Image.open(io.BytesIO(r.get_data()))
            assert img.mode == "RGB"
            assert img.size == expect_size
            out_w, out_h = expect_size
            # 抽样 + 全边界核验：超框区必须 (255,255,255)，图内区精确等于原图编码像素
            for oy in range(0, out_h, 7):
                for ox in range(0, out_w, 7):
                    gx = x0 + ox
                    gy = y0 + oy
                    got = img.getpixel((ox, oy))
                    if 0 <= gx < slide_w and 0 <= gy < slide_h:
                        assert got == ((gx * 3 + 17) % 250, (gy * 5 + 31) % 250, 120)
                    else:
                        assert got == (255, 255, 255)


def test_crop_rgba_transparent_pixels_composited_on_white():
    """RGBA 读出结果含透明像素时必须合成到纯白底，不能变黑底。"""
    _touch()
    _setup_owner()
    c = _client()
    patches, _osr, _calls = _mock_textured_slide(
        app_mod, dims=(100, 80), mode="RGBA", transparent_origin=True)
    with patches[0], patches[1], patches[2], patches[3]:
        # 图内无越界分支
        r_in = c.get("/api/slide/narrow.svs/crop?x=0&y=0&w=20&h=20")
        assert r_in.status_code == 200
        img_in = Image.open(io.BytesIO(r_in.get_data()))
        assert img_in.getpixel((0, 0)) == (255, 255, 255)
        assert img_in.getpixel((1, 0)) == ((3 + 17) % 250, 31, 120)
        # 超框分支
        r_oob = c.get("/api/slide/narrow.svs/crop?x=-5&y=-5&w=20&h=20")
        assert r_oob.status_code == 200
        img_oob = Image.open(io.BytesIO(r_oob.get_data()))
        assert img_oob.getpixel((0, 0)) == (255, 255, 255)  # 越界区白底
        assert img_oob.getpixel((5, 5)) == (255, 255, 255)  # 图内 (0,0) 透明合成白底
        assert img_oob.getpixel((6, 5)) == ((3 + 17) % 250, 31, 120)


def test_crop_guard_enforces_full_output_canvas_before_decode(monkeypatch):
    """即便与切片交集只有 10×10，超大白底输出画布仍必须在解码前被 crop_guard 拦截。"""
    _touch()
    _setup_owner()
    tok = share_store.create_share(["narrow.svs"], 1)["token"]
    c = _client()
    sc = _share_client()

    # 1) 硬闸 CROP_MAX_PIXELS（10×10 交集，但输出 5000×5000 = 25M > 4096²）→ 413 且零解码
    for is_share in (False, True):
        mod = share_srv if is_share else app_mod
        patches, osr, _calls = _mock_textured_slide(mod, dims=(200, 120))
        with patches[0], patches[1], patches[2], patches[3]:
            url = (("/s/%s/api/slide/narrow.svs/crop?x=-4990&y=-4990&w=5000&h=5000" % tok)
                   if is_share else
                   "/api/slide/narrow.svs/crop?x=-4990&y=-4990&w=5000&h=5000")
            r = (sc if is_share else c).get(url)
            assert r.status_code == 413
            assert r.get_json()["code"] == "crop_too_large"
            assert osr.read_region.call_count == 0

    # 2) 每分钟预算按完整 w*h 计：预算 50_000，交集仅 10×10 但输出 300×300=90_000 → 429
    monkeypatch.setattr(crop_guard, "_PIXEL_WINDOW",
                        crop_guard.SlidingPixelWindow(50_000))
    patches, osr, _calls = _mock_textured_slide(app_mod, dims=(200, 120))
    with patches[0], patches[1], patches[2], patches[3]:
        r = c.get("/api/slide/narrow.svs/crop?x=-290&y=-290&w=300&h=300")
        assert r.status_code == 429
        assert r.get_json()["code"] == "crop_rate_limited"
        assert osr.read_region.call_count == 0

    # 3) 完全脱离切片 → 400 且零解码
    patches, osr, _calls = _mock_textured_slide(app_mod, dims=(200, 120))
    with patches[0], patches[1], patches[2], patches[3]:
        r = c.get("/api/slide/narrow.svs/crop?x=-100&y=0&w=100&h=100")
        assert r.status_code == 400
        assert osr.read_region.call_count == 0


# =========================================================================== #
# 6. GeoJSON 导出含负坐标与越界矩形
# =========================================================================== #
def test_geojson_export_preserves_negative_and_oob_rect():
    item = {
        "annotation_id": "11111111-2222-4333-8444-555555555555",
        "slide_id": "sld_narrow01",
        "type": "rect",
        "x": -50,
        "y": -32,
        "w": 650,
        "h": 650,
        "label": "6.5mm OOB",
        "source": "human",
        "review_status": "none",
    }
    feat = annotation_export.build_feature(item)
    assert feat is not None
    assert feat["geometry"] == {
        "type": "Polygon",
        "coordinates": [[
            [-50, -32],
            [600, -32],
            [600, 618],
            [-50, 618],
            [-50, -32],
        ]],
    }


# =========================================================================== #
# 7. Reviewer 回归集：id-only 真实切片（无旧别名）边界校验、AI、分享编辑、
#    局部 PATCH、多通道裁图并发槽、各向异性 MPP、非矩形右/下边界
# =========================================================================== #
def _make_narrow_tiff_bytes(w=1100, h=585, mpp_x=10.0, mpp_y=10.0):
    """生成带真实物理分辨率（TIFF ResolutionUnit=CENTIMETER）的合成 TIFF。"""
    import numpy as np
    import tifffile

    buf = io.BytesIO()
    arr = np.full((h, w, 3), 180, dtype=np.uint8)
    # 1 cm = 10_000 µm → pixels_per_cm = 10_000 / mpp
    res = (10000.0 / float(mpp_x), 10000.0 / float(mpp_y))
    tifffile.imwrite(
        buf, arr, photometric="rgb", tile=(32, 32),
        resolution=res, resolutionunit="CENTIMETER",
    )
    return buf.getvalue()


def test_id_only_slide_human_rect_rejects_zero_intersection_and_fail_closed(monkeypatch):
    """Blocker 1：无旧别名 id-only 切片主站人工矩形走 descriptor 读真实尺寸，
    零交集 POST/PATCH 均 400，且真实切片尺寸读取失败时 fail-closed 拒绝。"""
    from _pt_helpers import publish_test_slide

    owner = _setup_owner()
    sid = publish_test_slide(
        "id-only-narrow.tif", _make_narrow_tiff_bytes(w=1100, h=585),
        owner_user_id=owner["user_id"], upload_dir=app_mod.UPLOAD_DIR,
    )
    # 还原真实 _annotation_slide_bounds（不走 autouse fixture mock）
    monkeypatch.setattr(app_mod, "_annotation_slide_bounds",
                        app_mod._DEFAULT_ANNOTATION_SLIDE_BOUNDS)
    with app_mod.slide_cache._info_cache_lock:
        app_mod.slide_cache._info_cache.clear()

    c = _client()
    # 零交集 POST → 400
    for bad in (
        {"x": -100, "y": 10, "w": 100, "h": 100},
        {"x": 1100, "y": 10, "w": 100, "h": 100},
        {"x": 10, "y": 585, "w": 100, "h": 100},
        {"x": 10, "y": -100, "w": 100, "h": 100},
    ):
        r = c.post("/api/annotation", json=dict(
            {"slide_id": sid, "type": "rect", "label": "H"}, **bad))
        assert r.status_code == 400, (bad, r.get_data(as_text=True))
        assert "无有效交集" in r.get_json()["error"]

    # 有效超框 POST → 200
    ok = c.post("/api/annotation", json={
        "slide_id": sid, "type": "rect", "label": "H",
        "x": 225, "y": -32, "w": 650, "h": 650,
    })
    assert ok.status_code == 200, ok.get_data(as_text=True)
    aid = ok.get_json()["annotation_id"]
    idx = ok.get_json()["index"]

    # 按 ID PATCH 到零交集 → 400
    rp1 = c.patch("/api/annotation/id/%s" % aid, json={
        "geom": {"x": 1100, "y": 0, "w": 100, "h": 100},
    })
    assert rp1.status_code == 400, rp1.get_data(as_text=True)

    # 按索引 PATCH 到零交集 → 400
    rp2 = c.patch("/api/annotation/admin/%d" % idx, json={
        "geom": {"x": -100, "y": 0, "w": 100, "h": 100},
    })
    assert rp2.status_code == 400, rp2.get_data(as_text=True)

    # 真实切片尺寸读取失败 → fail-closed 400
    with mock.patch.object(app_mod, "_slide_info_dict_desc", return_value={}):
        rf = c.post("/api/annotation", json={
            "slide_id": sid, "type": "rect", "label": "H",
            "x": 10, "y": 10, "w": 100, "h": 100,
        })
        assert rf.status_code == 400, rf.get_data(as_text=True)
        assert "无法读取切片尺寸" in rf.get_json()["error"]


def test_id_only_slide_ai_annotate_rejects_right_bottom_overflow_and_fail_closed(monkeypatch):
    """Blocker 2：无旧别名 id-only 切片上 /internal/ai/annotate 与 plugin v1 by-id
    均走已解析 desc 严格校验右/下边界，且读尺寸失败时 fail-closed 拒绝。"""
    from _pt_helpers import publish_test_slide

    owner = _setup_owner()
    sid = publish_test_slide(
        "id-only-ai.tif", _make_narrow_tiff_bytes(w=1100, h=585),
        owner_user_id=owner["user_id"], upload_dir=app_mod.UPLOAD_DIR,
    )
    monkeypatch.setattr(app_mod, "_annotation_slide_bounds",
                        app_mod._DEFAULT_ANNOTATION_SLIDE_BOUNDS)
    with app_mod.slide_cache._info_cache_lock:
        app_mod.slide_cache._info_cache.clear()
    monkeypatch.setattr(app_mod, "_require_internal", lambda: None)
    monkeypatch.setattr(app_mod, "_demo_public_mode", lambda: False)
    monkeypatch.setattr(app_mod, "_audit", lambda *a, **k: None)
    monkeypatch.setattr(app_mod, "_ai_write_revision", lambda gate, safe: "rev0")
    monkeypatch.setattr(app_mod, "_require_plugin_token",
                        lambda scope=None: ({"sub": "inst1"}, None))
    grant = {"grant_id": "g1", "slide": "", "slide_id": sid,
             "installation_id": "inst1", "created_by_user_id": owner["user_id"],
             "session_id": "sess1"}
    monkeypatch.setattr(app_mod, "_verify_run_grant", lambda *a, **k: (True, ""))
    monkeypatch.setattr(app_mod.share_store, "get_run_grant", lambda gid: grant)
    monkeypatch.setattr(app_mod, "_archived_slide_names", lambda: [])
    monkeypatch.setattr(app_mod.share_store, "get_plugin_installation",
                        lambda iid: {"plugin_id": "histopilot", "version": "0"})

    c = app_mod.app.test_client()
    for bad in (
        {"x": 1050, "y": 10, "width_px": 100, "height_px": 100},  # 右越界
        {"x": 10, "y": 550, "width_px": 100, "height_px": 100},   # 下越界
        {"x": 1100, "y": 0, "width_px": 50, "height_px": 50},     # 原点即越界
    ):
        r1 = c.post("/internal/ai/annotate",
                    json=dict({"slide_id": sid, "label": "AI"}, **bad))
        assert r1.status_code == 400, (bad, r1.get_data(as_text=True))
        r2 = c.post("/api/plugin/v1/slides/by-id/%s/annotations" % sid,
                    json=dict({"label": "AI", "session_id": "sess1"}, **bad),
                    headers={"X-Run-Grant": "g1"})
        assert r2.status_code == 400, (bad, r2.get_data(as_text=True))

    # 合法贴边（1000+100==1100, 485+100==585）→ 200
    ok_int = c.post("/internal/ai/annotate", json={
        "slide_id": sid, "label": "AI",
        "x": 1000, "y": 485, "width_px": 100, "height_px": 100,
    })
    assert ok_int.status_code == 200, ok_int.get_data(as_text=True)
    ok_plg = c.post("/api/plugin/v1/slides/by-id/%s/annotations" % sid, json={
        "label": "AI", "session_id": "sess1",
        "x": 1000, "y": 485, "width_px": 100, "height_px": 100,
    }, headers={"X-Run-Grant": "g1"})
    assert ok_plg.status_code == 200, ok_plg.get_data(as_text=True)

    # 真实切片读尺寸失败 → fail-closed 400
    with mock.patch.object(app_mod, "_slide_info_dict_desc", return_value={}):
        rf = c.post("/api/plugin/v1/slides/by-id/%s/annotations" % sid, json={
            "label": "AI", "session_id": "sess1",
            "x": 10, "y": 10, "width_px": 50, "height_px": 50,
        }, headers={"X-Run-Grant": "g1"})
        assert rf.status_code == 400, rf.get_data(as_text=True)


def test_share_id_only_slide_rect_edit_position_succeeds(monkeypatch):
    """Major 4：无旧别名 id-only 切片在分享页新建后，按索引与按 ID PATCH 移动位置均 200（不再 404）。"""
    from _pt_helpers import publish_test_slide

    owner = _setup_owner()
    sid = publish_test_slide(
        "id-only-share.tif",
        _make_narrow_tiff_bytes(w=1100, h=585, mpp_x=10.0, mpp_y=10.0),
        owner_user_id=owner["user_id"], upload_dir=app_mod.UPLOAD_DIR,
    )
    # 还原真实 _slide_dims_and_mpp（真实按资产路径读 TIFF 尺寸与 MPP）
    monkeypatch.setattr(share_srv, "_slide_dims_and_mpp",
                        _ORIG_SHARE_SLIDE_DIMS_AND_MPP)
    share_srv.slide_cache._slide_cache.clear()

    c = _client()
    r_sh = c.post("/api/share/create", json={
        "slide_ids": [sid], "expires_hours": 24, "roi_sizes": [6.5],
    })
    assert r_sh.status_code == 200, r_sh.get_data(as_text=True)
    tok = r_sh.get_json()["token"]

    sc = _share_client()
    r_create = sc.post("/s/%s/api/roi" % tok, json={
        "slide_id": sid, "type": "rect", "label": "Guest",
        "x": 225, "y": -32, "w": 650, "h": 650, "size_mm": 6.5,
    })
    assert r_create.status_code == 200, r_create.get_data(as_text=True)
    idx = r_create.get_json()["index"]
    aid = share_store.list_rois(tok)[0]["annotation_id"]

    # 按索引编辑位置 → 200（此前因按名查平铺路径返回 404）
    r_idx = sc.patch("/s/%s/api/roi/%d" % (tok, idx), json={
        "geom": {"x": 100, "y": -32, "w": 650, "h": 650},
    })
    assert r_idx.status_code == 200, r_idx.get_data(as_text=True)
    assert r_idx.get_json()["x"] == 100

    # 按 ID 局部 PATCH 仅改 x, y → 200
    r_id = sc.patch("/s/%s/api/roi/id/%s" % (tok, aid), json={
        "geom": {"x": -120, "y": -32},
    })
    assert r_id.status_code == 200, r_id.get_data(as_text=True)
    assert (r_id.get_json()["x"], r_id.get_json()["w"], r_id.get_json()["h"]) == (-120, 650, 650)

    # 移至零交集 → 400
    r_bad = sc.patch("/s/%s/api/roi/%d" % (tok, idx), json={
        "geom": {"x": -650, "y": 0, "w": 650, "h": 650},
    })
    assert r_bad.status_code == 400, r_bad.get_data(as_text=True)


_ORIG_SHARE_SLIDE_DIMS_AND_MPP = share_srv._slide_dims_and_mpp


def test_patch_by_id_partial_geom_merges_and_persists():
    """Major 5：主站按 ID PATCH 仅传局部 geom（如只传 x,y 或只传 side_px）在行锁内合并并持久化。"""
    _touch()
    _setup_owner()
    c = _client()

    # 1) v2 非正方形：仅传 x, y → 200，保留原 w/h
    r_v2 = c.post("/api/annotation", json={
        "slide": "narrow.svs", "type": "rect", "label": "V2",
        "x": 10, "y": 20, "w": 320, "h": 170,
    })
    assert r_v2.status_code == 200
    aid_v2 = r_v2.get_json()["annotation_id"]
    rev_v2 = r_v2.get_json()["revision"]

    rp = c.patch("/api/annotation/id/%s" % aid_v2, json={
        "geom": {"x": -40, "y": 35},
        "expected_revision": rev_v2,
    })
    assert rp.status_code == 200, rp.get_data(as_text=True)
    stored = share_store.get_roi_by_annotation_id(aid_v2)
    assert (stored["x"], stored["y"], stored["w"], stored["h"]) == (-40, 35, 320, 170)
    assert stored["revision"] == rev_v2 + 1

    # CAS 旧 revision 仍拒绝 409
    r_cas = c.patch("/api/annotation/id/%s" % aid_v2, json={
        "geom": {"x": 0, "y": 0}, "expected_revision": rev_v2,
    })
    assert r_cas.status_code == 409

    # 非正方形只传 side_px 仍 400 拒绝
    r_bad_side = c.patch("/api/annotation/id/%s" % aid_v2, json={
        "geom": {"side_px": 100},
    })
    assert r_bad_side.status_code == 400

    # 2) v1 正方形：只传 side_px，再只传 x, y → 均 200
    r_v1 = c.post("/api/annotation", json={
        "slide": "narrow.svs", "type": "rect", "label": "V1",
        "x": 15, "y": 25, "side_px": 100,
    })
    assert r_v1.status_code == 200
    aid_v1 = r_v1.get_json()["annotation_id"]

    rp_side = c.patch("/api/annotation/id/%s" % aid_v1, json={
        "geom": {"side_px": 160},
    })
    assert rp_side.status_code == 200, rp_side.get_data(as_text=True)
    st1 = share_store.get_roi_by_annotation_id(aid_v1)
    assert (st1["x"], st1["y"], st1["side_px"]) == (15, 25, 160)

    rp_xy = c.patch("/api/annotation/id/%s" % aid_v1, json={
        "geom": {"x": -30, "y": 10},
    })
    assert rp_xy.status_code == 200, rp_xy.get_data(as_text=True)
    st2 = share_store.get_roi_by_annotation_id(aid_v1)
    assert (st2["x"], st2["y"], st2["side_px"]) == (-30, 10, 160)


def test_crop_guard_multichannel_hard_limit_and_png_encode_holds_slot(monkeypatch):
    """Major 7：四通道硬上限按 w*h*channels 在解码前拒绝 413；PNG 编码期间持续持有并发槽。"""
    import threading

    # 1) 纯函数：10×10 单通道过 100 上限，4 通道 (400 > 100) 拒绝
    crop_guard.check_pixel_limit(10, 10, max_pixels=100, channels=1)
    with pytest.raises(crop_guard.CropTooLargeError):
        crop_guard.check_pixel_limit(10, 10, max_pixels=100, channels=4)

    _touch()
    _setup_owner()
    tok = share_store.create_share(["narrow.svs"], 1)["token"]
    c = _client()
    sc = _share_client()

    # 2) 主站 + 分享页：4 通道 + CROP_MAX_PIXELS=100，10×10 裁图解码前 413
    monkeypatch.setattr(crop_guard, "CROP_MAX_PIXELS", 100)
    four_ctx = {"active_channels": [{"i": 0}, {"i": 1}, {"i": 2}, {"i": 3}]}
    for is_share in (False, True):
        mod = share_srv if is_share else app_mod
        patches, osr, _calls = _mock_textured_slide(mod, dims=(200, 120))
        ctx_patch = mock.patch.object(
            mod, "_resolve_pair" if is_share else "_resolve_pair_context",
            side_effect=lambda *a, **k: (four_ctx, "fp4ch000"),
        )
        with patches[0], patches[1], ctx_patch, patches[3]:
            url = (("/s/%s/api/slide/narrow.svs/crop?x=-2&y=-2&w=10&h=10" % tok)
                   if is_share else
                   "/api/slide/narrow.svs/crop?x=-2&y=-2&w=10&h=10")
            r = (sc if is_share else c).get(url)
            assert r.status_code == 413, r.get_data(as_text=True)
            assert r.get_json()["code"] == "crop_too_large"
            assert osr.read_region.call_count == 0

    # 3) 并发设 1，首个请求暂停在 PNG 编码阶段时，第二个并发请求必须返回 429 crop_busy
    monkeypatch.setattr(crop_guard, "CROP_MAX_PIXELS", 4096 ** 2)
    for is_share in (False, True):
        monkeypatch.setattr(crop_guard, "_CONCURRENCY_GATE",
                            crop_guard._ConcurrencyGate(1))
        entered_save = threading.Event()
        release_save = threading.Event()
        orig_save = Image.Image.save

        def _slow_save(self, fp, format=None, **kwargs):
            if format == "PNG" and not entered_save.is_set():
                entered_save.set()
                release_save.wait(timeout=5.0)
            return orig_save(self, fp, format=format, **kwargs)

        mod = share_srv if is_share else app_mod
        patches, _osr, _calls = _mock_textured_slide(mod, dims=(200, 120))
        url = (("/s/%s/api/slide/narrow.svs/crop?x=0&y=0&w=20&h=20" % tok)
               if is_share else
               "/api/slide/narrow.svs/crop?x=0&y=0&w=20&h=20")
        first_status = []

        def _run_first():
            cli = _share_client() if is_share else _client()
            resp = cli.get(url)
            first_status.append(resp.status_code)

        with patches[0], patches[1], patches[2], patches[3], \
                mock.patch.object(Image.Image, "save", _slow_save):
            t = threading.Thread(target=_run_first)
            t.start()
            assert entered_save.wait(timeout=5.0), "首个请求未进入 PNG 编码阶段"
            # 编码期间槽仍被占用 → 第二个请求 429 crop_busy
            r_busy = (_share_client() if is_share else _client()).get(url)
            assert r_busy.status_code == 429, r_busy.get_data(as_text=True)
            assert r_busy.get_json()["code"] == "crop_busy"
            release_save.set()
            t.join(timeout=5.0)
            assert first_status == [200]
            # 编码结束释放槽 → 后续请求恢复 200
            r_after = (_share_client() if is_share else _client()).get(url)
            assert r_after.status_code == 200


def test_share_anisotropic_mpp_preset_validation(monkeypatch):
    """Major 8：各向异性 MPP（mpp_x=10, mpp_y=8.333）下 6.5mm 对应 650×780 px，
    双轴分别核验通过；失真的 650×650 px 与谎报 size_mm 均 403 拒绝。"""
    _touch()
    _setup_owner()
    monkeypatch.setattr(
        share_srv, "_slide_dims_and_mpp",
        lambda safe, path=None: (1100, 585, 10.0, 8.333333),
    )
    tok = share_store.create_share(["narrow.svs"], 1, roi_sizes=[6.5])["token"]
    sc = _share_client()

    # 6.5mm @ (10.0, 8.333333) = (650, 780) px → 200（即使上下超框）
    r_ok = sc.post("/s/%s/api/roi" % tok, json={
        "slide": "narrow.svs", "type": "rect", "label": "Aniso",
        "x": 225, "y": -97, "w": 650, "h": 780, "size_mm": 6.5,
    })
    assert r_ok.status_code == 200, r_ok.get_data(as_text=True)
    aid = share_store.list_rois(tok)[0]["annotation_id"]

    # 失真正方形 650×650（实际 6.50×5.42 mm）→ 403
    r_distorted = sc.post("/s/%s/api/roi" % tok, json={
        "slide": "narrow.svs", "type": "rect", "label": "Aniso",
        "x": 225, "y": -32, "w": 650, "h": 650, "size_mm": 6.5,
    })
    assert r_distorted.status_code == 403

    # PATCH 保持 650×780 移位 → 200；改为 650×650 → 403
    r_p_ok = sc.patch("/s/%s/api/roi/id/%s" % (tok, aid), json={
        "geom": {"x": 100, "y": -97, "w": 650, "h": 780},
    })
    assert r_p_ok.status_code == 200, r_p_ok.get_data(as_text=True)
    r_p_bad = sc.patch("/s/%s/api/roi/id/%s" % (tok, aid), json={
        "geom": {"x": 100, "y": -32, "w": 650, "h": 650},
    })
    assert r_p_bad.status_code == 403


def test_non_rect_human_annotations_enforce_upper_bounds():
    """Major 9：人工 arrow / freehand / polygon 补齐右/下边界校验（严格图内 0..W, 0..H）。"""
    _touch()
    _setup_owner()
    tok = share_store.create_share(["narrow.svs"], 1)["token"]
    c = _client()
    sc = _share_client()

    # NARROW_W=1000, NARROW_H=585
    bad_cases = [
        {"type": "arrow", "x1": 10, "y1": 10, "x2": 1001, "y2": 100},
        {"type": "arrow", "x1": 10, "y1": 10, "x2": 100, "y2": 586},
        {"type": "freehand", "points": [[10, 10], [500, 200], [1001, 100]]},
        {"type": "freehand", "points": [[10, 10], [500, 200], [100, 586]]},
        {"type": "polygon", "points": [[10, 10], [1001, 10], [500, 200]]},
        {"type": "polygon", "points": [[10, 10], [200, 10], [100, 586]]},
    ]
    for payload in bad_cases:
        rm = c.post("/api/annotation", json=dict({"slide": "narrow.svs", "label": "NR"}, **payload))
        assert rm.status_code == 400, ("main", payload, rm.get_data(as_text=True))
        rs = sc.post("/s/%s/api/roi" % tok, json=dict({"slide": "narrow.svs", "label": "NR"}, **payload))
        assert rs.status_code == 400, ("share", payload, rs.get_data(as_text=True))

    # 合法贴边（x==1000, y==585）→ 200；再 PATCH 越界 → 400
    r_ok = c.post("/api/annotation", json={
        "slide": "narrow.svs", "label": "NR",
        "type": "arrow", "x1": 0, "y1": 0, "x2": NARROW_W, "y2": NARROW_H,
    })
    assert r_ok.status_code == 200, r_ok.get_data(as_text=True)
    aid = r_ok.get_json()["annotation_id"]
    r_patch_bad = c.patch("/api/annotation/id/%s" % aid, json={
        "geom": {"x1": 0, "y1": 0, "x2": NARROW_W + 1, "y2": 100},
    })
    assert r_patch_bad.status_code == 400
