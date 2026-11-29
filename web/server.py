#!/usr/bin/env python3
"""
Local FastAPI web server for the Hanboost T1 Pro (1.6 W) laser engraver.
Supports multi-layer bed composition (multiple images + text layers dragged/resized
independently on the 55 x 55 mm bed) plus raw G-code upload.
"""

import io
from pathlib import Path
import sys
import time
from typing import Optional
import uuid

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, Response
import numpy as np
from PIL import Image, ImageDraw, ImageOps
from pydantic import BaseModel

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import generate_design as gd  # noqa: E402
from web.grbl_manager import GrblController, gcode_bounds  # noqa: E402
from web.materials import MACHINE_SPEC, MATERIALS, MATERIALS_BY_ID  # noqa: E402

app = FastAPI(title="Hanboost T1 Pro (1.6W) Control Studio")
ctrl = GrblController()

BED_MM = 55.0
BED_MARGIN_MM = 1.0

FONTS = [
    {"id": "roboto_black", "name": "Roboto Black (Bold Sans)", "path": "/usr/share/fonts/chromeos/roboto/Roboto-Black.ttf"},
    {"id": "arial_black", "name": "Arial Black (Heavy Sans)", "path": "/usr/share/fonts/chromeos/monotype/ariblk.ttf"},
    {"id": "lato_black", "name": "Lato Black (Clean Bold)", "path": "/usr/share/fonts/truetype/lato/Lato-Black.ttf"},
    {"id": "bevan", "name": "Bevan (Bold Slab Serif)", "path": str(gd.FONT_BEVAN)},
    {"id": "alfa", "name": "Alfa Slab One (Chunky Slab)", "path": str(gd.FONT_ALFA)},
    {"id": "dejavu_serif", "name": "DejaVu Serif Bold", "path": "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"},
    {"id": "dejavu_sans", "name": "DejaVu Sans Bold", "path": "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"},
    {"id": "dejavu_mono", "name": "DejaVu Sans Mono Bold", "path": "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"},
]
FONTS_BY_ID = {f["id"]: f for f in FONTS if Path(f["path"]).exists()}

# Multi-layer scene state (starts completely empty — no default image)
scene = {
    "mode": "empty",  # "empty" | "layers" | "gcode"
    "layers": [],     # ordered bottom-to-top list of layer dicts
    "raw_gcode_title": "",
    "material_id": "cardboard",
    "feed": 950,
    "power_s": 550,
    "px_per_mm": 7.0,
    "passes": 1,
    "overscan_mm": 1.2,
    "engrave_gcode": "",
    "frame_gcode": "",
    "swatch_gcode": gd.generate_test_swatch_gcode(feed_rate=950),
    "bounds": {},
    "est_minutes": 0.0,
    "updated_ts": time.time(),
}


def _draw_tracked_text_aligned(draw, x_left, x_right, cy, text, font, align="center", tracking=0, fill=255):
    x = 0.0
    min_x, min_y = 10**9, 10**9
    max_x, max_y = -10**9, -10**9
    positions = []
    for idx, ch in enumerate(text):
        bbox = draw.textbbox((x, 0), ch, font=font)
        min_x = min(min_x, bbox[0])
        min_y = min(min_y, bbox[1])
        max_x = max(max_x, bbox[2])
        max_y = max(max_y, bbox[3])
        positions.append((ch, x))
        x += draw.textlength(ch, font=font) + (tracking if idx < len(text) - 1 else 0)

    w = max_x - min_x
    h = max_y - min_y
    if align == "left":
        ox = x_left - min_x
    elif align == "right":
        ox = x_right - w - min_x
    else:
        ox = (x_left + x_right) / 2.0 - w / 2.0 - min_x
    oy = cy - h / 2.0 - min_y
    for ch, px in positions:
        draw.text((ox + px, oy), ch, font=font, fill=fill)
    return (ox + min_x, cy - h / 2.0, ox + max_x, cy + h / 2.0)


def render_text_mask(
    text: str,
    width_mm: float,
    height_mm: float,
    px_per_mm: float,
    font_id: str = "roboto_black",
    align: str = "center",
    border_style: str = "none",
    letter_spacing_mm: float = 0.2,
) -> Image.Image:
    ss = 4
    w = max(32, int(round(width_mm * px_per_mm * ss)))
    h = max(32, int(round(height_mm * px_per_mm * ss)))
    mm = px_per_mm * ss

    img = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(img)

    font_entry = FONTS_BY_ID.get(font_id) or next(iter(FONTS_BY_ID.values()))
    font_path = Path(font_entry["path"])

    lines = [ln.strip() for ln in text.replace("\r", "").split("\n") if ln.strip()]
    if not lines:
        lines = ["TEXT"]

    if border_style == "box":
        m = 1.0 * mm
        pts = gd.rounded_rect_points(m, m, w - m, h - m, 2.0 * mm, steps=12)
        gd.draw_thick_polyline(draw, pts, width=max(2, int(round(0.75 * mm))), fill=255, closed=True)
        pad_x, pad_y = 3.0 * mm, 2.6 * mm
    elif border_style == "double":
        m1, m2 = 0.9 * mm, 2.2 * mm
        pts1 = gd.rounded_rect_points(m1, m1, w - m1, h - m1, 2.2 * mm, steps=12)
        pts2 = gd.rounded_rect_points(m2, m2, w - m2, h - m2, 1.5 * mm, steps=12)
        gd.draw_thick_polyline(draw, pts1, width=max(2, int(round(0.85 * mm))), fill=255, closed=True)
        gd.draw_thick_polyline(draw, pts2, width=max(2, int(round(0.42 * mm))), fill=255, closed=True)
        pad_x, pad_y = 4.2 * mm, 3.6 * mm
    elif border_style == "western":
        m_outer = 1.0 * mm
        outer_pts = gd.rounded_rect_points(m_outer, m_outer, w - m_outer, h - m_outer, 3.0 * mm, steps=12)
        gd.draw_symmetric_dashed_polyline(
            draw, outer_pts, target_dash=1.9 * mm, target_gap=1.25 * mm, width=max(2, int(round(0.58 * mm))), fill=255
        )
        m_main = 2.6 * mm
        r_notch = min(3.6 * mm, min(w, h) * 0.14)
        main_pts = gd.notched_rect_points(m_main, m_main, w - m_main, h - m_main, r_notch, steps=14)
        gd.draw_thick_polyline(draw, main_pts, width=max(2, int(round(1.05 * mm))), fill=255, closed=True)
        m_inner = 4.0 * mm
        inner_pts = gd.notched_rect_points(
            m_inner, m_inner, w - m_inner, h - m_inner, max(1.0 * mm, r_notch - 0.8 * mm), steps=14
        )
        gd.draw_thick_polyline(draw, inner_pts, width=max(2, int(round(0.42 * mm))), fill=255, closed=True)
        pad_x, pad_y = 5.6 * mm, 5.4 * mm
    else:
        pad_x, pad_y = 0.6 * mm, 0.6 * mm

    inner_w = max(10.0, w - 2 * pad_x)
    inner_h = max(10.0, h - 2 * pad_y)
    tracking = max(0.0, float(letter_spacing_mm)) * mm

    n = len(lines)
    slot_h = inner_h / n
    max_line_h = slot_h * (0.88 if n == 1 else 0.78)
    for i, ln in enumerate(lines):
        cy = pad_y + slot_h * (i + 0.5)
        f = gd.fit_text_font(font_path, ln, max_w=inner_w * 0.98, max_h=max_line_h, tracking=tracking)
        _draw_tracked_text_aligned(draw, pad_x, w - pad_x, cy, ln, f, align=align, tracking=tracking, fill=255)

    target_w = max(8, int(round(width_mm * px_per_mm)))
    target_h = max(8, int(round(height_mm * px_per_mm)))
    img_down = img.resize((target_w, target_h), Image.Resampling.LANCZOS)
    return img_down.point(lambda p: 255 if p >= 120 else 0, mode="L")


def render_image_mask(
    src_gray: Image.Image,
    width_mm: float,
    height_mm: float,
    px_per_mm: float,
    invert: bool,
    threshold: int,
    dither: bool,
) -> Image.Image:
    tw = max(8, int(round(width_mm * px_per_mm)))
    th = max(8, int(round(height_mm * px_per_mm)))
    gray = src_gray.resize((tw, th), Image.Resampling.LANCZOS)
    if not invert:
        gray = ImageOps.invert(gray)
    if dither:
        return gray.convert("1", dither=Image.Dither.FLOYDSTEINBERG).convert("L")
    t = max(1, min(254, int(threshold)))
    return gray.point(lambda p: 255 if p >= t else 0, mode="L")


def mask_to_transparent_png(mask: Image.Image) -> bytes:
    """Convert 1-bit L mask (255=burn, 0=empty) to crisp light-etched RGBA PNG with transparent background."""
    arr = np.array(mask, dtype=np.uint8)
    h, w = arr.shape
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    on = arr > 0
    rgba[on, 0] = 232
    rgba[on, 1] = 236
    rgba[on, 2] = 242
    rgba[on, 3] = 245
    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG")
    return buf.getvalue()


def _clamp_box(offset_x: float, offset_y: float, width_mm: float, height_mm: float):
    w = max(5.0, min(52.0, float(width_mm)))
    h = max(5.0, min(52.0, float(height_mm)))
    ox = max(BED_MARGIN_MM, min(BED_MM - BED_MARGIN_MM - w, float(offset_x)))
    oy = max(BED_MARGIN_MM, min(BED_MM - BED_MARGIN_MM - h, float(offset_y)))
    return round(ox, 2), round(oy, 2), round(w, 2), round(h, 2)


def _render_layer(layer: dict, px_per_mm: float):
    if layer["kind"] == "image":
        mask = render_image_mask(
            layer["image_gray"],
            layer["width_mm"],
            layer["height_mm"],
            px_per_mm,
            layer["invert"],
            layer["threshold"],
            layer["dither"],
        )
    else:
        mask = render_text_mask(
            layer["text"],
            layer["width_mm"],
            layer["height_mm"],
            px_per_mm,
            font_id=layer["font_id"],
            align=layer["align"],
            border_style=layer["border_style"],
            letter_spacing_mm=layer["letter_spacing_mm"],
        )
    layer["mask"] = mask
    layer["preview_png"] = mask_to_transparent_png(mask)
    layer["updated_ts"] = time.time()


def build_multipass_raster_gcode(mask, width_mm, height_mm, offset_x, offset_y, feed_rate, power_s, overscan_mm=1.2, passes=1):
    passes = max(1, min(12, int(passes)))
    single_gcode, burn_rows = gd.generate_raster_gcode(
        mask,
        width_mm=width_mm,
        height_mm=height_mm,
        offset_x=offset_x,
        offset_y=offset_y,
        feed_rate=feed_rate,
        travel_rate=1000,
        power_s=power_s,
        overscan_mm=overscan_mm,
    )
    if passes == 1:
        return single_gcode, burn_rows

    lines = single_gcode.splitlines()
    header, body, footer = [], [], []
    in_body = False
    for ln in lines:
        if ln.startswith("M4 "):
            header.append(ln)
            in_body = True
        elif not in_body:
            header.append(ln)
        elif ln.startswith("M5 ; Laser off"):
            footer.append(ln)
            in_body = False
        elif footer:
            footer.append(ln)
        else:
            body.append(ln)

    out = list(header)
    for p in range(1, passes + 1):
        out.append(f"; --- Pass {p}/{passes} ---")
        out.extend(body)
    out.extend(footer)
    return "\n".join(out) + "\n", burn_rows * passes


def rebuild_scene_gcode(rerender_all_layers: bool = False):
    """Composite all layers onto a single 55x55 mm bed bitmap and generate unified G-code."""
    res = float(scene["px_per_mm"])
    feed = int(scene["feed"])
    power_s = int(scene["power_s"])
    passes = int(scene["passes"])
    overscan = float(scene["overscan_mm"])

    scene["swatch_gcode"] = gd.generate_test_swatch_gcode(feed_rate=feed)

    if scene["mode"] == "gcode":
        scene["updated_ts"] = time.time()
        return

    if not scene["layers"]:
        scene["mode"] = "empty"
        scene["engrave_gcode"] = ""
        scene["frame_gcode"] = ""
        scene["bounds"] = {}
        scene["est_minutes"] = 0.0
        scene["updated_ts"] = time.time()
        return

    scene["mode"] = "layers"
    bed_px = int(round(BED_MM * res))
    bed_arr = np.zeros((bed_px, bed_px), dtype=np.uint8)

    min_x_mm, min_y_mm = BED_MM, BED_MM
    max_x_mm, max_y_mm = 0.0, 0.0

    for layer in scene["layers"]:
        if rerender_all_layers or layer.get("mask") is None:
            _render_layer(layer, res)

        ox, oy = layer["offset_x"], layer["offset_y"]
        w, h = layer["width_mm"], layer["height_mm"]
        min_x_mm = min(min_x_mm, ox)
        min_y_mm = min(min_y_mm, oy)
        max_x_mm = max(max_x_mm, ox + w)
        max_y_mm = max(max_y_mm, oy + h)

        m_arr = np.array(layer["mask"], dtype=np.uint8)
        mh, mw = m_arr.shape
        # Map GRBL bottom-left (ox, oy) into image top-left coordinates
        x0 = int(round(ox * res))
        y1 = bed_px - int(round(oy * res))
        y0 = y1 - mh

        # Safe clipping to bed bounds
        sx0 = max(0, -x0)
        sy0 = max(0, -y0)
        dx0 = max(0, x0)
        dy0 = max(0, y0)
        cw = min(mw - sx0, bed_px - dx0)
        ch = min(mh - sy0, bed_px - dy0)
        if cw > 0 and ch > 0:
            bed_arr[dy0 : dy0 + ch, dx0 : dx0 + cw] = np.maximum(
                bed_arr[dy0 : dy0 + ch, dx0 : dx0 + cw],
                m_arr[sy0 : sy0 + ch, sx0 : sx0 + cw],
            )

    # Crop tightly to active layers bounding box for fast, clean raster G-code
    crop_x0 = max(0, int(round(min_x_mm * res)))
    crop_x1 = min(bed_px, int(round(max_x_mm * res)))
    crop_y1 = min(bed_px, bed_px - int(round(min_y_mm * res)))
    crop_y0 = max(0, bed_px - int(round(max_y_mm * res)))

    cropped = bed_arr[crop_y0:crop_y1, crop_x0:crop_x1]
    if cropped.size == 0:
        scene["engrave_gcode"] = ""
        scene["frame_gcode"] = ""
        scene["bounds"] = {}
        scene["est_minutes"] = 0.0
        scene["updated_ts"] = time.time()
        return

    comp_w = (crop_x1 - crop_x0) / res
    comp_h = (crop_y1 - crop_y0) / res
    comp_ox = crop_x0 / res
    comp_oy = (bed_px - crop_y1) / res
    comp_img = Image.fromarray(cropped, mode="L")

    gcode, burn_rows = build_multipass_raster_gcode(
        comp_img,
        width_mm=comp_w,
        height_mm=comp_h,
        offset_x=comp_ox,
        offset_y=comp_oy,
        feed_rate=feed,
        power_s=power_s,
        overscan_mm=overscan,
        passes=passes,
    )
    frame_gc = gd.generate_frame_gcode(
        comp_w, comp_h, offset_x=comp_ox, offset_y=comp_oy, frame_power=15, loops=2
    )

    # Persist to workspace root for CLI parity
    (ROOT_DIR / "engrave.gcode").write_text(gcode)
    (ROOT_DIR / "frame_preview.gcode").write_text(frame_gc)
    (ROOT_DIR / "test_swatch.gcode").write_text(scene["swatch_gcode"])
    comp_img.save(ROOT_DIR / "bitmap_mask.png")

    est_dist_mm = burn_rows * (comp_w + 2 * overscan)
    scene["engrave_gcode"] = gcode
    scene["frame_gcode"] = frame_gc
    scene["bounds"] = gcode_bounds(gcode)
    scene["est_minutes"] = round((est_dist_mm / feed) * 1.18, 1)
    scene["updated_ts"] = time.time()


def _layer_public(layer: dict):
    out = {
        "id": layer["id"],
        "kind": layer["kind"],
        "title": layer["title"],
        "offset_x": layer["offset_x"],
        "offset_y": layer["offset_y"],
        "width_mm": layer["width_mm"],
        "height_mm": layer["height_mm"],
        "updated_ts": layer["updated_ts"],
    }
    if layer["kind"] == "text":
        out.update(
            {
                "text": layer["text"],
                "font_id": layer["font_id"],
                "align": layer["align"],
                "border_style": layer["border_style"],
                "letter_spacing_mm": layer["letter_spacing_mm"],
            }
        )
    else:
        out.update(
            {
                "invert": layer["invert"],
                "threshold": layer["threshold"],
                "dither": layer["dither"],
            }
        )
    return out


def _scene_public():
    return {
        "mode": scene["mode"],
        "layers": [_layer_public(l) for l in scene["layers"]],
        "raw_gcode_title": scene["raw_gcode_title"],
        "material_id": scene["material_id"],
        "feed": scene["feed"],
        "power_s": scene["power_s"],
        "px_per_mm": scene["px_per_mm"],
        "passes": scene["passes"],
        "bounds": scene["bounds"],
        "est_minutes": scene["est_minutes"],
        "updated_ts": scene["updated_ts"],
    }


def _find_layer(layer_id: str):
    for layer in scene["layers"]:
        if layer["id"] == layer_id:
            return layer
    return None


# ---------- Request Models ----------

class ConnectReq(BaseModel):
    port: str = "/dev/ttyUSB0"
    baud: int = 115200


class KeepaliveReq(BaseModel):
    enabled: bool
    interval_s: Optional[float] = 5.0


class JogReq(BaseModel):
    dx: float = 0.0
    dy: float = 0.0
    feed: int = 800


class RawCmdReq(BaseModel):
    cmd: str


class ParamsReq(BaseModel):
    material_id: Optional[str] = None
    feed: Optional[int] = None
    power_s: Optional[int] = None
    px_per_mm: Optional[float] = None
    passes: Optional[int] = None


class AddTextReq(BaseModel):
    text: str
    font_id: str = "roboto_black"
    align: str = "center"
    border_style: str = "none"
    letter_spacing_mm: float = 0.2
    width_mm: float = 36.0
    height_mm: float = 14.0
    offset_x: Optional[float] = None
    offset_y: Optional[float] = None


class UpdateLayerReq(BaseModel):
    offset_x: Optional[float] = None
    offset_y: Optional[float] = None
    width_mm: Optional[float] = None
    height_mm: Optional[float] = None
    center: bool = False
    # Optional text updates
    text: Optional[str] = None
    font_id: Optional[str] = None
    align: Optional[str] = None
    border_style: Optional[str] = None
    letter_spacing_mm: Optional[float] = None
    # Optional image updates
    invert: Optional[bool] = None
    threshold: Optional[int] = None
    dither: Optional[bool] = None


class RunReq(BaseModel):
    home_first: bool = True
    start_y: Optional[float] = None


# ---------- Routes ----------

@app.get("/", response_class=HTMLResponse)
def index():
    return FileResponse(WEB_DIR / "index.html")


@app.get("/app.js")
def app_js():
    return FileResponse(WEB_DIR / "app.js", media_type="application/javascript", headers={"Cache-Control": "no-store"})


@app.get("/api/machine")
def get_machine():
    return {
        "machine": MACHINE_SPEC,
        "materials": MATERIALS,
        "fonts": [{"id": f["id"], "name": f["name"]} for f in FONTS if f["id"] in FONTS_BY_ID],
    }


@app.get("/api/status")
def get_status():
    snap = ctrl.get_snapshot()
    snap["machine"] = MACHINE_SPEC
    snap["scene"] = _scene_public()
    return snap


@app.post("/api/connect")
def api_connect(req: ConnectReq):
    ok, msg = ctrl.connect(req.port, req.baud)
    return {"ok": ok, "message": msg}


@app.post("/api/disconnect")
def api_disconnect():
    ctrl.disconnect()
    return {"ok": True, "message": "Disconnected"}


@app.post("/api/keepalive")
def api_keepalive(req: KeepaliveReq):
    ctrl.set_keepalive(req.enabled, req.interval_s)
    return {"ok": True, "keepalive": ctrl.get_snapshot()["keepalive"]}


@app.post("/api/home")
def api_home():
    ok, lines = ctrl.home()
    return {"ok": ok, "lines": lines}


@app.post("/api/unlock")
def api_unlock():
    ok, lines = ctrl.unlock()
    return {"ok": ok, "lines": lines}


@app.post("/api/zero")
def api_zero():
    ok, lines = ctrl.zero_origin()
    return {"ok": ok, "lines": lines}


@app.post("/api/jog")
def api_jog(req: JogReq):
    ok, lines = ctrl.jog(req.dx, req.dy, req.feed)
    return {"ok": ok, "lines": lines}


@app.post("/api/raw")
def api_raw(req: RawCmdReq):
    cmd = req.cmd.strip()
    if not cmd:
        raise HTTPException(400, "Empty command")
    ok, lines = ctrl.send_command(cmd, wait=3.0)
    return {"ok": ok, "lines": lines}


@app.post("/api/pause")
def api_pause():
    return {"ok": ctrl.pause()}


@app.post("/api/resume")
def api_resume():
    return {"ok": ctrl.resume()}


@app.post("/api/stop")
def api_stop():
    ctrl.emergency_stop()
    return {"ok": True, "message": "Emergency stop triggered (laser OFF)"}


# ---------- Multi-Layer Scene Endpoints ----------

@app.post("/api/design/params")
def api_design_params(req: ParamsReq):
    res_changed = False
    if req.material_id in MATERIALS_BY_ID:
        scene["material_id"] = req.material_id
        scene["overscan_mm"] = MATERIALS_BY_ID[req.material_id].get("overscan_mm", 1.2)
    if req.feed is not None:
        scene["feed"] = max(60, min(1000, int(req.feed)))
    if req.power_s is not None:
        scene["power_s"] = max(10, min(1000, int(req.power_s)))
    if req.px_per_mm is not None:
        new_res = max(3.0, min(14.0, float(req.px_per_mm)))
        if abs(new_res - scene["px_per_mm"]) > 1e-3:
            scene["px_per_mm"] = new_res
            res_changed = True
    if req.passes is not None:
        scene["passes"] = max(1, min(12, int(req.passes)))

    rebuild_scene_gcode(rerender_all_layers=res_changed)
    return {"ok": True, "scene": _scene_public()}


@app.post("/api/design/clear")
def api_design_clear():
    scene["layers"] = []
    scene["mode"] = "empty"
    scene["raw_gcode_title"] = ""
    rebuild_scene_gcode()
    return {"ok": True, "scene": _scene_public()}


@app.post("/api/layers/image")
async def api_add_image_layer(
    file: UploadFile = File(...),
    width_mm: float = Form(34.0),
    height_mm: float = Form(34.0),
    keep_aspect: bool = Form(True),
    invert: bool = Form(False),
    threshold: int = Form(140),
    dither: bool = Form(False),
):
    raw = await file.read()
    try:
        src = Image.open(io.BytesIO(raw))
    except Exception as exc:
        raise HTTPException(400, f"Invalid image file: {exc}")

    if src.mode in ("RGBA", "LA") or (src.mode == "P" and "transparency" in src.info):
        bg = Image.new("RGBA", src.size, (255, 255, 255, 255))
        src = Image.alpha_composite(bg, src.convert("RGBA")).convert("L")
    else:
        src = src.convert("L")

    w = max(5.0, min(52.0, float(width_mm)))
    h = max(5.0, min(52.0, float(height_mm)))
    if keep_aspect:
        aspect = src.width / max(1, src.height)
        if w / h > aspect:
            w = h * aspect
        else:
            h = w / aspect

    # Smart placement: center if bed empty, otherwise slight stagger so user sees it clearly
    if scene["mode"] == "gcode":
        scene["layers"] = []
        scene["raw_gcode_title"] = ""
        scene["mode"] = "layers"

    ox = (BED_MM - w) / 2.0
    oy = (BED_MM - h) / 2.0
    ox, oy, w, h = _clamp_box(ox, oy, w, h)

    layer = {
        "id": uuid.uuid4().hex[:8],
        "kind": "image",
        "title": file.filename or "Image",
        "offset_x": ox,
        "offset_y": oy,
        "width_mm": w,
        "height_mm": h,
        "image_gray": src.copy(),
        "invert": invert,
        "threshold": int(threshold),
        "dither": dither,
        "mask": None,
        "preview_png": b"",
        "updated_ts": time.time(),
    }
    _render_layer(layer, scene["px_per_mm"])
    scene["layers"].append(layer)
    scene["mode"] = "layers"
    rebuild_scene_gcode()
    return {"ok": True, "layer": _layer_public(layer), "scene": _scene_public()}


@app.post("/api/layers/text")
def api_add_text_layer(req: AddTextReq):
    txt = req.text.strip()
    if not txt:
        raise HTTPException(400, "Please enter some text to add")

    if scene["mode"] == "gcode":
        scene["layers"] = []
        scene["raw_gcode_title"] = ""
        scene["mode"] = "layers"

    w = max(5.0, min(52.0, float(req.width_mm)))
    h = max(5.0, min(52.0, float(req.height_mm)))
    # Smart default Y: if an image already sits in the center, place new text near the bottom (or top) cleanly
    if req.offset_x is not None:
        ox = req.offset_x
    else:
        ox = (BED_MM - w) / 2.0
    if req.offset_y is not None:
        oy = req.offset_y
    elif scene["layers"]:
        # Place neatly near bottom margin if space, else center
        oy = 2.5 if h <= 16.0 else (BED_MM - h) / 2.0
    else:
        oy = (BED_MM - h) / 2.0

    ox, oy, w, h = _clamp_box(ox, oy, w, h)
    font_id = req.font_id if req.font_id in FONTS_BY_ID else next(iter(FONTS_BY_ID))
    align = req.align if req.align in ("left", "center", "right") else "center"
    border_style = req.border_style if req.border_style in ("none", "box", "double", "western") else "none"

    first_line = txt.splitlines()[0][:20]
    layer = {
        "id": uuid.uuid4().hex[:8],
        "kind": "text",
        "title": f'"{first_line}"',
        "offset_x": ox,
        "offset_y": oy,
        "width_mm": w,
        "height_mm": h,
        "text": txt,
        "font_id": font_id,
        "align": align,
        "border_style": border_style,
        "letter_spacing_mm": max(0.0, float(req.letter_spacing_mm)),
        "mask": None,
        "preview_png": b"",
        "updated_ts": time.time(),
    }
    _render_layer(layer, scene["px_per_mm"])
    scene["layers"].append(layer)
    scene["mode"] = "layers"
    rebuild_scene_gcode()
    return {"ok": True, "layer": _layer_public(layer), "scene": _scene_public()}


@app.post("/api/layers/{layer_id}")
def api_update_layer(layer_id: str, req: UpdateLayerReq):
    layer = _find_layer(layer_id)
    if not layer:
        raise HTTPException(404, "Layer not found")

    w = req.width_mm if req.width_mm is not None else layer["width_mm"]
    h = req.height_mm if req.height_mm is not None else layer["height_mm"]
    if req.center:
        ox = (BED_MM - w) / 2.0
        oy = (BED_MM - h) / 2.0
    else:
        ox = req.offset_x if req.offset_x is not None else layer["offset_x"]
        oy = req.offset_y if req.offset_y is not None else layer["offset_y"]

    ox, oy, w, h = _clamp_box(ox, oy, w, h)
    needs_rerender = (
        abs(w - layer["width_mm"]) > 1e-3
        or abs(h - layer["height_mm"]) > 1e-3
        or layer.get("mask") is None
    )
    layer["offset_x"] = ox
    layer["offset_y"] = oy
    layer["width_mm"] = w
    layer["height_mm"] = h

    if layer["kind"] == "text":
        if req.text is not None and req.text.strip():
            layer["text"] = req.text.strip()
            layer["title"] = f'"{layer["text"].splitlines()[0][:20]}"'
            needs_rerender = True
        if req.font_id is not None and req.font_id in FONTS_BY_ID:
            layer["font_id"] = req.font_id
            needs_rerender = True
        if req.align in ("left", "center", "right"):
            layer["align"] = req.align
            needs_rerender = True
        if req.border_style in ("none", "box", "double", "western"):
            layer["border_style"] = req.border_style
            needs_rerender = True
        if req.letter_spacing_mm is not None:
            layer["letter_spacing_mm"] = max(0.0, float(req.letter_spacing_mm))
            needs_rerender = True
    else:
        if req.invert is not None and req.invert != layer["invert"]:
            layer["invert"] = req.invert
            needs_rerender = True
        if req.threshold is not None and int(req.threshold) != layer["threshold"]:
            layer["threshold"] = max(1, min(254, int(req.threshold)))
            needs_rerender = True
        if req.dither is not None and req.dither != layer["dither"]:
            layer["dither"] = req.dither
            needs_rerender = True

    if needs_rerender:
        _render_layer(layer, scene["px_per_mm"])
    else:
        layer["updated_ts"] = time.time()

    rebuild_scene_gcode()
    return {"ok": True, "layer": _layer_public(layer), "scene": _scene_public()}


@app.delete("/api/layers/{layer_id}")
def api_delete_layer(layer_id: str):
    before = len(scene["layers"])
    scene["layers"] = [l for l in scene["layers"] if l["id"] != layer_id]
    if len(scene["layers"]) == before:
        raise HTTPException(404, "Layer not found")
    rebuild_scene_gcode()
    return {"ok": True, "scene": _scene_public()}


@app.get("/api/layers/{layer_id}/preview")
def api_layer_preview(layer_id: str):
    layer = _find_layer(layer_id)
    if not layer or not layer.get("preview_png"):
        raise HTTPException(404, "Layer preview not found")
    return Response(content=layer["preview_png"], media_type="image/png", headers={"Cache-Control": "no-store"})


@app.post("/api/upload/gcode")
async def api_upload_gcode(file: UploadFile = File(...)):
    text = (await file.read()).decode("utf-8", errors="replace")
    bounds = gcode_bounds(text)
    if bounds["commands"] == 0:
        raise HTTPException(400, "No valid G-code commands found")
    w = max(1.0, bounds["max_x"] - bounds["min_x"])
    h = max(1.0, bounds["max_y"] - bounds["min_y"])
    frame_gc = gd.generate_frame_gcode(w, h, offset_x=bounds["min_x"], offset_y=bounds["min_y"], frame_power=15, loops=2)
    scene["layers"] = []
    scene["mode"] = "gcode"
    scene["raw_gcode_title"] = file.filename or "Uploaded G-code"
    scene["engrave_gcode"] = text
    scene["frame_gcode"] = frame_gc
    scene["bounds"] = bounds
    scene["est_minutes"] = 0.0
    scene["updated_ts"] = time.time()
    return {"ok": True, "scene": _scene_public()}


@app.post("/api/run/frame")
def api_run_frame(req: RunReq):
    if not scene["frame_gcode"]:
        raise HTTPException(400, "Bed is empty — add an image or text first")
    ok, msg = ctrl.start_gcode_job("Frame Preview", scene["frame_gcode"], home_first=req.home_first)
    return {"ok": ok, "message": msg}


@app.post("/api/run/swatch")
def api_run_swatch(req: RunReq):
    ok, msg = ctrl.start_gcode_job("Power Calibration Swatch", scene["swatch_gcode"], home_first=req.home_first)
    return {"ok": ok, "message": msg}


@app.post("/api/run/engrave")
def api_run_engrave(req: RunReq):
    if not scene["engrave_gcode"]:
        raise HTTPException(400, "Bed is empty — add an image or text first")
    title = scene["raw_gcode_title"] if scene["mode"] == "gcode" else f"{len(scene['layers'])} layer(s)"
    ok, msg = ctrl.start_gcode_job(
        title,
        scene["engrave_gcode"],
        home_first=req.home_first,
        start_y=req.start_y,
    )
    return {"ok": ok, "message": msg}
