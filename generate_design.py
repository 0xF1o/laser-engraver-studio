#!/usr/bin/env python3
"""
Generate a Pulp Fiction "BAD MOTHER FUCKER" wallet-inspired portrait badge
as a preview PNG, monochrome laser mask, and GRBL G-code files for a
Hanboost (or any GRBL diode) laser engraver.
"""

import argparse
import math
import os
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

BASE_DIR = Path(__file__).resolve().parent
FONT_BEVAN = BASE_DIR / "Bevan-Regular.ttf"
FONT_ALFA = BASE_DIR / "AlfaSlabOne-Regular.ttf"


def notched_rect_points(x0, y0, x1, y1, notch_r, steps=10):
    """Return polygon points for a classic Western plaque (concave notched corners)."""
    pts = []
    # Top edge -> top-right concave notch (center at (x1, y0), angles pi -> pi/2)
    pts.append((x0 + notch_r, y0))
    pts.append((x1 - notch_r, y0))
    for i in range(steps + 1):
        a = math.pi - (math.pi / 2) * (i / steps)
        pts.append((x1 + notch_r * math.cos(a), y0 + notch_r * math.sin(a)))
    # Right edge -> bottom-right concave notch (center at (x1, y1), angles -pi/2 -> -pi)
    pts.append((x1, y1 - notch_r))
    for i in range(steps + 1):
        a = -math.pi / 2 - (math.pi / 2) * (i / steps)
        pts.append((x1 + notch_r * math.cos(a), y1 + notch_r * math.sin(a)))
    # Bottom edge -> bottom-left concave notch (center at (x0, y1), angles 0 -> -pi/2)
    pts.append((x0 + notch_r, y1))
    for i in range(steps + 1):
        a = 0 - (math.pi / 2) * (i / steps)
        pts.append((x0 + notch_r * math.cos(a), y1 + notch_r * math.sin(a)))
    # Left edge -> top-left concave notch (center at (x0, y0), angles pi/2 -> 0)
    pts.append((x0, y0 + notch_r))
    for i in range(steps + 1):
        a = math.pi / 2 - (math.pi / 2) * (i / steps)
        pts.append((x0 + notch_r * math.cos(a), y0 + notch_r * math.sin(a)))
    return pts


def draw_thick_polyline(draw, pts, width, fill=255, closed=True):
    """Draw a smooth closed or open polyline with rounded joins."""
    if closed:
        pts = list(pts) + [pts[0]]
    draw.line(pts, fill=fill, width=width, joint="curve")
    r = width / 2.0
    for x, y in pts:
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)


def draw_dashed_polyline(draw, pts, dash_len, gap_len, width, fill=255, closed=True):
    """Draw a classic leather-stitch dashed border along a polyline."""
    if closed:
        pts = list(pts) + [pts[0]]
    # Sample polyline uniformly
    seg_pts = []
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        dist = math.hypot(x1 - x0, y1 - y0)
        if dist < 1e-6:
            continue
        n = max(1, int(dist))
        for k in range(n):
            t = k / n
            seg_pts.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
    seg_pts.append(pts[-1])

    # Walk cumulative length
    period = dash_len + gap_len
    acc = 0.0
    current_dash = []
    for i in range(len(seg_pts)):
        if i > 0:
            acc += math.hypot(
                seg_pts[i][0] - seg_pts[i - 1][0],
                seg_pts[i][1] - seg_pts[i - 1][1],
            )
        in_dash = (acc % period) < dash_len
        if in_dash:
            current_dash.append(seg_pts[i])
        else:
            if len(current_dash) >= 2:
                draw_thick_polyline(draw, current_dash, width=width, fill=fill, closed=False)
            current_dash = []
    if len(current_dash) >= 2:
        draw_thick_polyline(draw, current_dash, width=width, fill=fill, closed=False)


def draw_star(draw, cx, cy, r_outer, r_inner=None, points=5, fill=255, angle_offset=-math.pi / 2):
    if r_inner is None:
        r_inner = r_outer * 0.40
    verts = []
    for i in range(points * 2):
        r = r_outer if i % 2 == 0 else r_inner
        a = angle_offset + i * math.pi / points
        verts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    draw.polygon(verts, fill=fill)


def draw_diamond(draw, cx, cy, rx, ry, fill=255):
    draw.polygon([(cx, cy - ry), (cx + rx, cy), (cx, cy + ry), (cx - rx, cy)], fill=fill)


def fit_text_font(font_path, text, max_w, max_h, tracking=0):
    """Find largest font size so rendered text fits inside (max_w, max_h)."""
    lo, hi = 10, int(max_h * 2.0)
    best = lo
    dummy = Image.new("L", (10, 10), 0)
    d = ImageDraw.Draw(dummy)
    while lo <= hi:
        mid = (lo + hi) // 2
        f = ImageFont.truetype(str(font_path), mid)
        w, h = measure_tracked_text(d, text, f, tracking)
        if w <= max_w and h <= max_h:
            best = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return ImageFont.truetype(str(font_path), best)


def measure_tracked_text(draw, text, font, tracking=0):
    """Measure tight inked bounding box width and height with letter tracking."""
    x = 0
    min_y = 10**9
    max_y = -10**9
    min_x = 10**9
    max_x = -10**9
    for idx, ch in enumerate(text):
        bbox = draw.textbbox((x, 0), ch, font=font)
        min_x = min(min_x, bbox[0])
        min_y = min(min_y, bbox[1])
        max_x = max(max_x, bbox[2])
        max_y = max(max_y, bbox[3])
        adv = draw.textlength(ch, font=font)
        x += adv + (tracking if idx < len(text) - 1 else 0)
    return (max_x - min_x, max_y - min_y)


def draw_tracked_text_centered(draw, cx, cy, text, font, tracking=0, fill=255):
    """Draw tracked text optically centered on (cx, cy)."""
    # First measure at origin
    x = 0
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
    ox = cx - w / 2.0 - min_x
    oy = cy - h / 2.0 - min_y
    for ch, px in positions:
        draw.text((ox + px, oy), ch, font=font, fill=fill)
    return (cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0)


def rounded_rect_points(x0, y0, x1, y1, r, steps=10):
    """Return polygon points for a clean rounded rectangle (ideal for wallet stitching)."""
    pts = []
    # Top-right corner
    for i in range(steps + 1):
        a = -math.pi / 2 + (math.pi / 2) * (i / steps)
        pts.append((x1 - r + r * math.cos(a), y0 + r + r * math.sin(a)))
    # Bottom-right corner
    for i in range(steps + 1):
        a = 0 + (math.pi / 2) * (i / steps)
        pts.append((x1 - r + r * math.cos(a), y1 - r + r * math.sin(a)))
    # Bottom-left corner
    for i in range(steps + 1):
        a = math.pi / 2 + (math.pi / 2) * (i / steps)
        pts.append((x0 + r + r * math.cos(a), y1 - r + r * math.sin(a)))
    # Top-left corner
    for i in range(steps + 1):
        a = math.pi + (math.pi / 2) * (i / steps)
        pts.append((x0 + r + r * math.cos(a), y0 + r + r * math.sin(a)))
    return pts


def draw_symmetric_dashed_polyline(draw, pts, target_dash, target_gap, width, fill=255):
    """Draw a closed dashed polyline whose dash count divides the perimeter evenly for perfect symmetry."""
    pts = list(pts) + [pts[0]]
    # Build dense uniform samples
    total_len = 0.0
    cum = [0.0]
    for i in range(len(pts) - 1):
        total_len += math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
        cum.append(total_len)

    # Round number of dashes to an even integer so opposite sides align symmetrically
    n_dashes = max(8, int(round(total_len / (target_dash + target_gap))))
    if n_dashes % 2 == 1:
        n_dashes += 1
    period = total_len / n_dashes
    dash_ratio = target_dash / (target_dash + target_gap)
    dash_len = period * dash_ratio

    # Dense resample along perimeter
    n_samples = max(400, int(total_len))
    samples = []
    seg_i = 0
    for k in range(n_samples + 1):
        s = total_len * (k / n_samples)
        while seg_i < len(cum) - 2 and cum[seg_i + 1] < s:
            seg_i += 1
        seg_len = max(1e-9, cum[seg_i + 1] - cum[seg_i])
        t = (s - cum[seg_i]) / seg_len
        x = pts[seg_i][0] + (pts[seg_i + 1][0] - pts[seg_i][0]) * t
        y = pts[seg_i][1] + (pts[seg_i + 1][1] - pts[seg_i][1]) * t
        samples.append((s, x, y))

    # Offset by half a gap so corners look balanced
    phase = (period - dash_len) * 0.5
    cur = []
    for s, x, y in samples:
        in_dash = ((s + phase) % period) < dash_len
        if in_dash:
            cur.append((x, y))
        else:
            if len(cur) >= 2:
                draw_thick_polyline(draw, cur, width=width, fill=fill, closed=False)
            cur = []
    if len(cur) >= 2:
        draw_thick_polyline(draw, cur, width=width, fill=fill, closed=False)


def render_badge(width_mm=42.0, height_mm=52.0, px_per_mm=10.0, font_choice="bevan"):
    """Render the high-res monochrome badge mask (255 = laser burn, 0 = blank)."""
    ss = 4
    w = int(round(width_mm * px_per_mm * ss))
    h = int(round(height_mm * px_per_mm * ss))
    mm = px_per_mm * ss  # pixels per mm at supersampled res

    img = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(img)

    # 1. Outer leather-wallet dashed stitch border (symmetric rounded rectangle)
    m_outer = 1.05 * mm
    r_outer = 3.2 * mm
    outer_pts = rounded_rect_points(m_outer, m_outer, w - m_outer, h - m_outer, r_outer, steps=14)
    draw_symmetric_dashed_polyline(
        draw,
        outer_pts,
        target_dash=2.0 * mm,
        target_gap=1.3 * mm,
        width=max(2, int(round(0.62 * mm))),
        fill=255,
    )

    # 2. Primary bold Western notched plaque border
    m_main = 2.75 * mm
    r_notch_main = 4.0 * mm
    main_pts = notched_rect_points(m_main, m_main, w - m_main, h - m_main, r_notch_main, steps=16)
    draw_thick_polyline(draw, main_pts, width=max(2, int(round(1.15 * mm))), fill=255, closed=True)

    # 3. Inner fine double-line frame
    m_inner = 4.30 * mm
    r_notch_inner = 3.15 * mm
    inner_pts = notched_rect_points(m_inner, m_inner, w - m_inner, h - m_inner, r_notch_inner, steps=16)
    draw_thick_polyline(draw, inner_pts, width=max(2, int(round(0.46 * mm))), fill=255, closed=True)

    # 4-point Western star rivets nestled in each notched corner pocket
    corner_inset = 3.65 * mm
    star_c_r = 1.15 * mm
    for cx_c, cy_c in [
        (corner_inset, corner_inset),
        (w - corner_inset, corner_inset),
        (corner_inset, h - corner_inset),
        (w - corner_inset, h - corner_inset),
    ]:
        draw_star(draw, cx_c, cy_c, r_outer=star_c_r, r_inner=star_c_r * 0.36, points=4, fill=255)

    # Inner safe box for typography & ornaments
    pad_x = 5.9 * mm
    inner_w = w - 2 * pad_x
    cx = w / 2.0

    # Top & bottom Western flourish bars (symmetric)
    y_top_bar = 8.2 * mm
    y_bot_bar = h - 8.2 * mm
    bar_half = inner_w * 0.44
    bar_thick = max(2, int(round(0.55 * mm)))
    for y_bar in (y_top_bar, y_bot_bar):
        draw_diamond(draw, cx, y_bar, 1.85 * mm, 1.15 * mm, fill=255)
        draw_diamond(draw, cx - 3.4 * mm, y_bar, 0.78 * mm, 0.55 * mm, fill=255)
        draw_diamond(draw, cx + 3.4 * mm, y_bar, 0.78 * mm, 0.55 * mm, fill=255)
        draw.line([(cx - bar_half, y_bar), (cx - 5.1 * mm, y_bar)], fill=255, width=bar_thick)
        draw.line([(cx + 5.1 * mm, y_bar), (cx + bar_half, y_bar)], fill=255, width=bar_thick)

    # Typography: 3 bold stacked lines inspired by Jules's Pulp Fiction wallet
    font_path = FONT_BEVAN if font_choice == "bevan" else FONT_ALFA

    usable_top = y_top_bar + 2.6 * mm
    usable_bot = y_bot_bar - 2.6 * mm
    usable_h = usable_bot - usable_top

    # Evenly balanced vertical centers for the 3 rows
    y1 = usable_top + usable_h * 0.175
    y2 = usable_top + usable_h * 0.505
    y3 = usable_top + usable_h * 0.835

    # Line 1: "BAD" flanked by 5-point Western stars
    f_bad = fit_text_font(font_path, "BAD", max_w=inner_w * 0.63, max_h=usable_h * 0.27, tracking=0.45 * mm)
    b1 = draw_tracked_text_centered(draw, cx, y1, "BAD", f_bad, tracking=0.45 * mm, fill=255)

    star_r = 2.15 * mm
    left_star_x = (pad_x + b1[0]) / 2.0
    right_star_x = (b1[2] + (w - pad_x)) / 2.0
    draw_star(draw, left_star_x, y1, r_outer=star_r, r_inner=star_r * 0.42, points=5, fill=255)
    draw_star(draw, right_star_x, y1, r_outer=star_r, r_inner=star_r * 0.42, points=5, fill=255)

    # Line 2: "MOTHER" (edge-to-edge impact)
    f_mother = fit_text_font(font_path, "MOTHER", max_w=inner_w * 0.97, max_h=usable_h * 0.24, tracking=0.14 * mm)
    b2 = draw_tracked_text_centered(draw, cx, y2, "MOTHER", f_mother, tracking=0.14 * mm, fill=255)

    # Line 3: "FUCKER" (punchy, matching width & weight)
    f_fucker = fit_text_font(font_path, "FUCKER", max_w=inner_w * 0.97, max_h=usable_h * 0.24, tracking=0.22 * mm)
    b3 = draw_tracked_text_centered(draw, cx, y3, "FUCKER", f_fucker, tracking=0.22 * mm, fill=255)

    # Place separator rules cleanly at the exact optical midpoints between lines
    sep_thick = max(2, int(round(0.46 * mm)))
    y_sep1 = (b1[3] + b2[1]) / 2.0
    y_sep2 = (b2[3] + b3[1]) / 2.0
    draw.line([(pad_x + 0.8 * mm, y_sep1), (w - pad_x - 0.8 * mm, y_sep1)], fill=255, width=sep_thick)
    draw.line([(pad_x + 0.8 * mm, y_sep2), (w - pad_x - 0.8 * mm, y_sep2)], fill=255, width=sep_thick)

    # Downsample to target laser resolution (px_per_mm)
    target_w = int(round(width_mm * px_per_mm))
    target_h = int(round(height_mm * px_per_mm))
    img_down = img.resize((target_w, target_h), Image.Resampling.LANCZOS)

    mask = img_down.point(lambda p: 255 if p >= 120 else 0, mode="L")
    return img_down, mask


def save_mockup_preview(img_gray, width_mm, height_mm, out_path):
    """Create a realistic phone-case mockup preview with dimensions & mm scale."""
    scale = 2
    design = img_gray.resize((img_gray.width * scale, img_gray.height * scale), Image.Resampling.LANCZOS)
    dw, dh = design.size

    margin_x = 240
    margin_top = 150
    margin_bot = 140
    cw = dw + 2 * margin_x
    ch = dh + margin_top + margin_bot

    # Dark workspace background
    canvas = Image.new("RGB", (cw, ch), (20, 22, 26))
    cd = ImageDraw.Draw(canvas)

    # Phone case back silhouette (matte black/charcoal TPU/silicone look)
    case_pad_x = 75
    case_pad_top = 70
    case_pad_bot = 70
    case_box = (
        margin_x - case_pad_x,
        margin_top - case_pad_top,
        margin_x + dw + case_pad_x,
        margin_top + dh + case_pad_bot,
    )
    cd.rounded_rectangle(case_box, radius=60, fill=(36, 38, 42), outline=(64, 68, 76), width=4)

    # Composite frosted light-grey laser etching onto the matte dark case
    arr = np.array(design, dtype=np.float32) / 255.0
    base = np.array(canvas, dtype=np.float32)
    # Etched color on matte dark TPU/silicone: warm light frosted ash/silver
    etch_rgb = np.array([218.0, 214.0, 204.0], dtype=np.float32)
    region = base[margin_top : margin_top + dh, margin_x : margin_x + dw]
    alpha = arr[:, :, None] * 0.92
    blended = region * (1.0 - alpha) + etch_rgb * alpha
    base[margin_top : margin_top + dh, margin_x : margin_x + dw] = blended
    canvas = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8))
    cd = ImageDraw.Draw(canvas)

    # Subtle alignment frame guides and dimension annotations
    frame_color = (90, 160, 255)
    x0, y0, x1, y1 = margin_x, margin_top, margin_x + dw, margin_top + dh
    cd.rectangle((x0, y0, x1, y1), outline=(70, 110, 170), width=1)

    try:
        lbl_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 22)
        small_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 18)
    except OSError:
        lbl_font = ImageFont.load_default()
        small_font = lbl_font

    # Width dimension bar on top
    cd.line([(x0, y0 - 30), (x1, y0 - 30)], fill=frame_color, width=2)
    cd.line([(x0, y0 - 38), (x0, y0 - 22)], fill=frame_color, width=2)
    cd.line([(x1, y0 - 38), (x1, y0 - 22)], fill=frame_color, width=2)
    cd.text((cw / 2, y0 - 58), f"{width_mm:.1f} mm", fill=frame_color, font=lbl_font, anchor="mm")

    # Height dimension bar on right (outside phone case silhouette)
    dim_x = x1 + case_pad_x + 30
    cd.line([(dim_x, y0), (dim_x, y1)], fill=frame_color, width=2)
    cd.line([(dim_x - 8, y0), (dim_x + 8, y0)], fill=frame_color, width=2)
    cd.line([(dim_x - 8, y1), (dim_x + 8, y1)], fill=frame_color, width=2)
    cd.text((dim_x + 62, (y0 + y1) / 2), f"{height_mm:.1f} mm", fill=frame_color, font=lbl_font, anchor="mm")

    # Origin marker (bottom-left = GRBL X0 Y0)
    cd.ellipse((x0 - 7, y1 - 7, x0 + 7, y1 + 7), fill=(255, 95, 95), outline=(255, 255, 255), width=2)
    cd.text((x0 + 14, y1 + 24), "Origin (X0, Y0)", fill=(255, 130, 130), font=small_font, anchor="lm")

    # Footer title
    cd.text(
        (cw / 2, ch - 36),
        f"Laser Etch Preview (Matte Dark Case)  •  {width_mm:.0f} × {height_mm:.0f} mm",
        fill=(195, 200, 210),
        font=small_font,
        anchor="mm",
    )

    canvas.save(out_path)


def generate_raster_gcode(
    mask_img,
    width_mm,
    height_mm,
    offset_x=0.0,
    offset_y=0.0,
    feed_rate=950,
    travel_rate=1000,
    power_s=550,
    overscan_mm=1.2,
    laser_mode="M4",
):
    """
    Convert a 1-bit monochrome mask (255 = burn) into clean bi-directional GRBL raster G-code.
    Coordinate system: bottom-left of badge is (offset_x, offset_y).
    """
    arr = np.array(mask_img)
    h_px, w_px = arr.shape
    dx = width_mm / w_px
    dy = height_mm / h_px

    lines = [
        "; Pulp Fiction BAD MOTHER FUCKER Phone Case Badge",
        f"; Size: {width_mm:.2f} mm x {height_mm:.2f} mm at offset ({offset_x:.2f}, {offset_y:.2f}) mm",
        f"; Resolution: {w_px}x{h_px} px (step={dy:.3f} mm) | Feed: {feed_rate} mm/min | Power: S{power_s} | Mode: {laser_mode}",
        "G21 ; Millimeters",
        "G90 ; Absolute positioning",
        "M5 ; Laser off",
        f"G0 F{travel_rate}",
        f"{laser_mode} S0 ; Enable laser mode at 0 power",
    ]

    direction = 1  # 1 = left-to-right, -1 = right-to-left
    burn_rows = 0

    for row_idx in range(h_px - 1, -1, -1):
        row = arr[row_idx]
        on_cols = np.flatnonzero(row > 0)
        if on_cols.size == 0:
            continue

        burn_rows += 1
        y_mm = offset_y + (h_px - 1 - row_idx) * dy

        padded = np.concatenate(([0], (row > 0).astype(np.int8), [0]))
        diffs = np.diff(padded)
        starts = np.flatnonzero(diffs == 1)
        ends = np.flatnonzero(diffs == -1)
        runs = list(zip(starts.tolist(), ends.tolist()))

        if direction == 1:
            x_first = max(0.5, offset_x + runs[0][0] * dx - overscan_mm)
            x_last = offset_x + runs[-1][1] * dx + overscan_mm
            lines.append(f"G0 X{x_first:.3f} Y{y_mm:.3f} S0")
            lead_x = offset_x + runs[0][0] * dx
            if lead_x > x_first + 1e-4:
                lines.append(f"G1 X{lead_x:.3f} F{feed_rate} S0")
            for idx, (c0, c1) in enumerate(runs):
                x0 = offset_x + c0 * dx
                x1 = offset_x + c1 * dx
                if idx > 0:
                    lines.append(f"G1 X{x0:.3f} S0")
                lines.append(f"G1 X{x1:.3f} F{feed_rate} S{power_s}")
            if x_last > offset_x + runs[-1][1] * dx + 1e-4:
                lines.append(f"G1 X{x_last:.3f} S0")
        else:
            runs_rev = list(reversed(runs))
            x_first = offset_x + runs_rev[0][1] * dx + overscan_mm
            x_last = max(0.5, offset_x + runs_rev[-1][0] * dx - overscan_mm)
            lines.append(f"G0 X{x_first:.3f} Y{y_mm:.3f} S0")
            lead_x = offset_x + runs_rev[0][1] * dx
            if lead_x < x_first - 1e-4:
                lines.append(f"G1 X{lead_x:.3f} F{feed_rate} S0")
            for idx, (c0, c1) in enumerate(runs_rev):
                x_hi = offset_x + c1 * dx
                x_lo = offset_x + c0 * dx
                if idx > 0:
                    lines.append(f"G1 X{x_hi:.3f} S0")
                lines.append(f"G1 X{x_lo:.3f} F{feed_rate} S{power_s}")
            if x_last < offset_x + runs_rev[-1][0] * dx - 1e-4:
                lines.append(f"G1 X{x_last:.3f} S0")

        direction *= -1

    lines.extend([
        "M5 ; Laser off",
        f"G0 X{max(1.0, offset_x):.3f} Y{max(1.0, offset_y):.3f} F{travel_rate} ; Park safely near origin",
    ])
    return "\n".join(lines) + "\n", burn_rows


def generate_frame_gcode(width_mm, height_mm, offset_x=0.0, offset_y=0.0, frame_power=15, frame_feed=950, loops=2):
    """Low-power bounding box trace to align the workpiece before engraving."""
    x0, y0 = offset_x, offset_y
    x1, y1 = offset_x + width_mm, offset_y + height_mm
    lines = [
        f"; Alignment Frame Preview ({width_mm:.1f} x {height_mm:.1f} mm at offset {offset_x:.1f}, {offset_y:.1f})",
        f"; Low laser power S{frame_power} for visual alignment only",
        "G21 ; Millimeters",
        "G90 ; Absolute positioning",
        "M5",
        f"G0 X{x0:.3f} Y{y0:.3f} F1000",
        f"M3 S{frame_power} ; Very low visible guide dot",
    ]
    for i in range(loops):
        lines.extend([
            f"; Loop {i + 1}/{loops}",
            f"G1 X{x1:.3f} Y{y0:.3f} F{frame_feed}",
            f"G1 X{x1:.3f} Y{y1:.3f}",
            f"G1 X{x0:.3f} Y{y1:.3f}",
            f"G1 X{x0:.3f} Y{y0:.3f}",
        ])
    lines.extend([
        "M5 ; Laser off",
        f"G0 X{x0:.3f} Y{y0:.3f} F1000",
    ])
    return "\n".join(lines) + "\n"


def generate_test_swatch_gcode(feed_rate=1200, powers=(300, 500, 700, 900), box_w=4.0, box_h=5.0, gap=1.5, step_mm=0.12):
    """Tiny 4-bar power test swatch (~20.5 x 5 mm) to calibrate silicone/TPU contrast."""
    lines = [
        f"; Silicone/TPU Power Calibration Swatch (Feed F{feed_rate})",
        f"; 4 solid bars left-to-right at S={list(powers)} (each {box_w}x{box_h} mm)",
        "G21",
        "G90",
        "M5",
        "M4 S0",
    ]
    n_rows = int(round(box_h / step_mm))
    for i, pwr in enumerate(powers):
        x0 = i * (box_w + gap)
        x1 = x0 + box_w
        lines.append(f"; Bar {i + 1}: S{pwr}")
        for r in range(n_rows + 1):
            y = r * step_mm
            if r % 2 == 0:
                lines.append(f"G0 X{x0:.3f} Y{y:.3f} S0")
                lines.append(f"G1 X{x1:.3f} F{feed_rate} S{pwr}")
            else:
                lines.append(f"G0 X{x1:.3f} Y{y:.3f} S0")
                lines.append(f"G1 X{x0:.3f} F{feed_rate} S{pwr}")
    lines.extend([
        "M5",
        "G0 X0.000 Y0.000",
    ])
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description="Generate Pulp Fiction phone case laser engraving files.")
    parser.add_argument("--width", type=float, default=40.0, help="Badge width in mm (default: 40.0)")
    parser.add_argument("--height", type=float, default=50.0, help="Badge height in mm (default: 50.0)")
    parser.add_argument("--offset-x", type=float, default=7.5, help="X offset in mm to center on 55x55 bed (default: 7.5)")
    parser.add_argument("--offset-y", type=float, default=2.5, help="Y offset in mm to center on 55x55 bed (default: 2.5)")
    parser.add_argument("--px-per-mm", type=float, default=7.0, help="Scanline resolution in lines/mm (default: 7.0 = 0.143 mm step)")
    parser.add_argument("--feed", type=int, default=950, help="Engraving feed rate in mm/min (Hanboost max $110/$111=1000, default: 950)")
    parser.add_argument("--power", type=int, default=550, help="Laser power S-value out of 1000 (default: 550)")
    parser.add_argument("--frame-power", type=int, default=15, help="Alignment frame S-value (default: 15)")
    parser.add_argument("--overscan", type=float, default=1.2, help="Scanline overscan margin in mm (default: 1.2)")
    parser.add_argument("--font", choices=["bevan", "alfa"], default="bevan", help="Slab-serif font choice")
    args = parser.parse_args()

    img_gray, mask = render_badge(args.width, args.height, args.px_per_mm, args.font)

    mask_path = BASE_DIR / "bitmap_mask.png"
    preview_path = BASE_DIR / "preview_engraving.png"
    engrave_path = BASE_DIR / "engrave.gcode"
    frame_path = BASE_DIR / "frame_preview.gcode"
    swatch_path = BASE_DIR / "test_swatch.gcode"

    mask.save(mask_path)
    save_mockup_preview(img_gray, args.width, args.height, preview_path)

    gcode, burn_rows = generate_raster_gcode(
        mask,
        width_mm=args.width,
        height_mm=args.height,
        offset_x=args.offset_x,
        offset_y=args.offset_y,
        feed_rate=args.feed,
        travel_rate=1000,
        power_s=args.power,
        overscan_mm=args.overscan,
    )
    engrave_path.write_text(gcode)
    frame_path.write_text(
        generate_frame_gcode(
            args.width,
            args.height,
            offset_x=args.offset_x,
            offset_y=args.offset_y,
            frame_power=args.frame_power,
        )
    )
    swatch_path.write_text(generate_test_swatch_gcode(feed_rate=args.feed))

    total_lines = gcode.count("\n")
    est_dist_mm = burn_rows * (args.width + 2 * args.overscan)
    est_min = est_dist_mm / args.feed * 1.18

    print(f"Generated {preview_path.name} ({args.width:.1f} x {args.height:.1f} mm at offset {args.offset_x:.1f}, {args.offset_y:.1f})")
    print(f"Generated {mask_path.name} ({mask.width} x {mask.height} px)")
    print(f"Generated {engrave_path.name} ({total_lines} G-code lines, {burn_rows} scanlines, ~{est_min:.1f} min est.)")
    print(f"Generated {frame_path.name} and {swatch_path.name}")


if __name__ == "__main__":
    main()
