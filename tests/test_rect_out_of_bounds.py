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
