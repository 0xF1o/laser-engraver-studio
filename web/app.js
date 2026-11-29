let MATERIALS = [];
let selectedMaterialId = "cardboard";
let latestStatus = null;
let selectedLayerId = null;
let wakeLockSentinel = null;

// Per-layer cached transparent PNGs: { [layerId]: { img: Image, ts: number } }
const layerImages = {};

// ---------- Screen Wake Lock (browser-side anti-sleep) ----------
async function requestWakeLock() {
  const el = document.getElementById("kaWakeLock");
  if (!("wakeLock" in navigator)) {
    el.textContent = "Unsupported";
    return;
  }
  try {
    if (wakeLockSentinel) return;
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    el.textContent = "Active";
    el.style.color = "#4ade80";
    wakeLockSentinel.addEventListener("release", () => {
      wakeLockSentinel = null;
      el.textContent = "Released";
      el.style.color = "#94a3b8";
    });
  } catch (err) {
    el.textContent = "Waiting click";
    el.style.color = "#fbbf24";
  }
}

async function releaseWakeLock() {
  if (wakeLockSentinel) {
    try { await wakeLockSentinel.release(); } catch (_) {}
    wakeLockSentinel = null;
  }
  const el = document.getElementById("kaWakeLock");
  el.textContent = "Off";
  el.style.color = "#94a3b8";
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && document.getElementById("kaToggle").checked) {
    requestWakeLock();
  }
});
document.addEventListener("click", () => {
  if (!wakeLockSentinel && document.getElementById("kaToggle").checked) {
    requestWakeLock();
  }
}, { passive: true });

// ---------- API Helpers ----------
async function postApi(url, body = {}, method = "POST") {
  try {
    const opts = { method };
    if (method !== "DELETE") {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json();
    if (!res.ok) alert(data.detail || data.message || "Request failed");
    await pollStatus();
    return data;
  } catch (e) {
    alert("Server error: " + e.message);
  }
}

// ---------- Material Presets & Fonts ----------
async function loadMachine() {
  const res = await fetch("/api/machine");
  const data = await res.json();
  MATERIALS = data.materials;
  document.getElementById("matCount").textContent = `${MATERIALS.length} presets`;

  const fontSel = document.getElementById("txtFont");
  fontSel.innerHTML = "";
  for (const f of (data.fonts || [])) {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = f.name;
    fontSel.appendChild(opt);
  }

  renderMaterialList();
  selectMaterial(selectedMaterialId, false);
}

function renderMaterialList() {
  const list = document.getElementById("matList");
  list.innerHTML = "";
  for (const m of MATERIALS) {
    const btn = document.createElement("button");
    btn.className = "mat-item" + (m.id === selectedMaterialId ? " active" : "");
    btn.onclick = () => selectMaterial(m.id, true);
    const pct = Math.round(m.power_s / 10);
    const isCut = m.category.toLowerCase().includes("cut");
    btn.innerHTML = `
      <div class="mat-swatch" style="background:${m.color}"></div>
      <div class="mat-info">
        <div class="mat-name">${m.name}</div>
        <div class="mat-meta">F${m.feed} • ${pct}% (S${m.power_s}) • ${m.passes > 1 ? m.passes + " passes" : m.px_per_mm + " l/mm"}</div>
      </div>
      <span class="mat-cat ${isCut ? "cut" : ""}">${m.category}</span>
    `;
    list.appendChild(btn);
  }
}

function selectMaterial(id, applyNow = true) {
  const mat = MATERIALS.find(m => m.id === id);
  if (!mat) return;
  selectedMaterialId = id;
  renderMaterialList();

  document.getElementById("inpPower").value = mat.power_s;
  document.getElementById("inpFeed").value = mat.feed;
  document.getElementById("inpRes").value = mat.px_per_mm;
  document.getElementById("inpPasses").value = mat.passes;
  syncParamLabels();

  const sb = document.getElementById("safetyBox");
  sb.className = "safety-box " + (mat.caution || "low");
  sb.innerHTML = `<strong>${mat.name}:</strong> ${mat.description}<br><span style="opacity:0.9">⚠ ${mat.safety_note}</span>`;

  if (applyNow) applyLaserParams();
}

function resetToMaterialPreset() {
  selectMaterial(selectedMaterialId, true);
}

function syncParamLabels() {
  const s = parseInt(document.getElementById("inpPower").value, 10);
  const f = parseInt(document.getElementById("inpFeed").value, 10);
  document.getElementById("lblPowerPct").textContent = Math.round(s / 10) + "%";
  document.getElementById("lblPowerS").textContent = "S" + s;
  document.getElementById("lblFeed").textContent = f;
}

async function applyLaserParams() {
  await postApi("/api/design/params", {
    material_id: selectedMaterialId,
    feed: parseInt(document.getElementById("inpFeed").value, 10),
    power_s: parseInt(document.getElementById("inpPower").value, 10),
    px_per_mm: parseFloat(document.getElementById("inpRes").value),
    passes: parseInt(document.getElementById("inpPasses").value, 10),
  });
}

// ---------- Tabs & Layer Management ----------
function switchTab(name, el) {
  document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
  document.querySelectorAll(".tab-pane").forEach(p => p.classList.remove("active"));
  el.classList.add("active");
  document.getElementById("tab-" + name).classList.add("active");
}

function getLayers() {
  return (latestStatus && latestStatus.scene && latestStatus.scene.layers) ? latestStatus.scene.layers : [];
}

function getSelectedLayer() {
  const layers = getLayers();
  if (!layers.length) return null;
  return layers.find(l => l.id === selectedLayerId) || layers[layers.length - 1];
}

function selectLayer(id, syncControls = true) {
  selectedLayerId = id;
  const layer = getSelectedLayer();
  if (layer) {
    selectedLayerId = layer.id;
    syncPlacementInputs(layer);
    if (syncControls) {
      const btnUpd = document.getElementById("btnUpdateText");
      if (layer.kind === "text") {
        document.getElementById("txtInput").value = layer.text || "";
        document.getElementById("txtFont").value = layer.font_id || "roboto_black";
        document.getElementById("txtAlign").value = layer.align || "center";
        document.getElementById("txtBorder").value = layer.border_style || "none";
        document.getElementById("txtSpacing").value = layer.letter_spacing_mm ?? 0.2;
        document.getElementById("txtWidth").value = layer.width_mm;
        document.getElementById("txtHeight").value = layer.height_mm;
        btnUpd.style.display = "inline-block";
      } else {
        btnUpd.style.display = "none";
        document.getElementById("imgThresh").value = layer.threshold ?? 140;
        document.getElementById("imgInvert").checked = !!layer.invert;
        document.getElementById("imgDither").checked = !!layer.dither;
      }
    }
  } else {
    document.getElementById("btnUpdateText").style.display = "none";
  }
  renderLayersBar();
  drawBed(latestStatus);
}

function renderLayersBar() {
  const bar = document.getElementById("layersBar");
  const layers = getLayers();
  if (!layers.length) {
    bar.innerHTML = `<span class="muted" style="font-size:11.5px">No layers yet — add an image and/or text below.</span>`;
    return;
  }
  bar.innerHTML = "";
  for (const l of layers) {
    const chip = document.createElement("div");
    chip.className = "layer-chip" + (l.id === selectedLayerId ? " active" : "");
    chip.onclick = () => selectLayer(l.id, true);
    const icon = l.kind === "image" ? "🖼" : "T";
    const span = document.createElement("span");
    span.textContent = `${icon} ${l.title} (${l.width_mm.toFixed(0)}×${l.height_mm.toFixed(0)})`;
    const del = document.createElement("button");
    del.className = "del-x";
    del.textContent = "×";
    del.title = "Remove layer";
    del.onclick = async (ev) => {
      ev.stopPropagation();
      delete layerImages[l.id];
      if (selectedLayerId === l.id) selectedLayerId = null;
      await postApi(`/api/layers/${l.id}`, {}, "DELETE");
    };
    chip.appendChild(span);
    chip.appendChild(del);
    bar.appendChild(chip);
  }
}

async function addImageLayer() {
  const fileEl = document.getElementById("imgFile");
  if (!fileEl.files.length) return alert("Select an image file first.");
  const fd = new FormData();
  fd.append("file", fileEl.files[0]);
  fd.append("width_mm", document.getElementById("imgW").value);
  fd.append("height_mm", document.getElementById("imgH").value);
  fd.append("threshold", document.getElementById("imgThresh").value);
  fd.append("invert", document.getElementById("imgInvert").checked);
  fd.append("dither", document.getElementById("imgDither").checked);
  const res = await fetch("/api/layers/image", { method: "POST", body: fd });
  const data = await res.json();
  if (!res.ok) return alert(data.detail || "Upload failed");
  fileEl.value = "";
  if (data.layer) selectedLayerId = data.layer.id;
  await pollStatus();
  if (data.layer) selectLayer(data.layer.id, true);
}

async function updateSelectedImageOpts() {
  const layer = getSelectedLayer();
  if (!layer || layer.kind !== "image") return;
  await postApi(`/api/layers/${layer.id}`, {
    invert: document.getElementById("imgInvert").checked,
    threshold: parseInt(document.getElementById("imgThresh").value, 10),
    dither: document.getElementById("imgDither").checked,
  });
}

async function addTextLayer() {
  const text = document.getElementById("txtInput").value.trim();
  if (!text) return alert("Enter some text first.");
  const data = await postApi("/api/layers/text", {
    text,
    font_id: document.getElementById("txtFont").value,
    align: document.getElementById("txtAlign").value,
    border_style: document.getElementById("txtBorder").value,
    letter_spacing_mm: parseFloat(document.getElementById("txtSpacing").value) || 0.0,
    width_mm: parseFloat(document.getElementById("txtWidth").value) || 36.0,
    height_mm: parseFloat(document.getElementById("txtHeight").value) || 14.0,
  });
  if (data && data.layer) selectLayer(data.layer.id, true);
}

async function updateSelectedTextLayer() {
  const layer = getSelectedLayer();
  if (!layer || layer.kind !== "text") return;
  const text = document.getElementById("txtInput").value.trim();
  if (!text) return alert("Text cannot be empty.");
  await postApi(`/api/layers/${layer.id}`, {
    text,
    font_id: document.getElementById("txtFont").value,
    align: document.getElementById("txtAlign").value,
    border_style: document.getElementById("txtBorder").value,
    letter_spacing_mm: parseFloat(document.getElementById("txtSpacing").value) || 0.0,
    width_mm: parseFloat(document.getElementById("txtWidth").value) || layer.width_mm,
    height_mm: parseFloat(document.getElementById("txtHeight").value) || layer.height_mm,
  });
}

async function uploadGcode() {
  const fileEl = document.getElementById("gcFile");
  if (!fileEl.files.length) return alert("Select a G-code file first.");
  const fd = new FormData();
  fd.append("file", fileEl.files[0]);
  const res = await fetch("/api/upload/gcode", { method: "POST", body: fd });
  const data = await res.json();
  if (!res.ok) alert(data.detail || "Upload failed");
  selectedLayerId = null;
  pollStatus();
}

async function applyPlacementInputs() {
  const layer = getSelectedLayer();
  if (!layer) return;
  const ox = parseFloat(document.getElementById("plX").value);
  const oy = parseFloat(document.getElementById("plY").value);
  const w = parseFloat(document.getElementById("plW").value);
  const h = parseFloat(document.getElementById("plH").value);
  if ([ox, oy, w, h].some(Number.isNaN)) return;
  await postApi(`/api/layers/${layer.id}`, { offset_x: ox, offset_y: oy, width_mm: w, height_mm: h });
}

async function centerOnBed() {
  const layer = getSelectedLayer();
  if (!layer) return;
  await postApi(`/api/layers/${layer.id}`, { center: true });
}

async function clearBed() {
  await postApi("/api/design/clear");
  selectedLayerId = null;
  for (const k of Object.keys(layerImages)) delete layerImages[k];
  document.getElementById("imgFile").value = "";
  document.getElementById("gcFile").value = "";
  document.getElementById("btnUpdateText").style.display = "none";
  renderLayersBar();
  drawBed(latestStatus);
}

// ---------- Machine Actions ----------
async function toggleConnect() {
  if (latestStatus && latestStatus.connected) {
    await postApi("/api/disconnect");
  } else {
    const port = document.getElementById("portSelect").value;
    await postApi("/api/connect", { port, baud: 115200 });
  }
}

async function toggleKeepalive() {
  const enabled = document.getElementById("kaToggle").checked;
  await postApi("/api/keepalive", { enabled, interval_s: 5.0 });
  if (enabled) requestWakeLock();
  else releaseWakeLock();
}

async function jog(sx, sy) {
  const step = parseFloat(document.getElementById("jogStep").value);
  await postApi("/api/jog", { dx: sx * step, dy: sy * step, feed: 800 });
}

async function sendRaw() {
  const inp = document.getElementById("rawCmd");
  const cmd = inp.value.trim();
  if (!cmd) return;
  inp.value = "";
  await postApi("/api/raw", { cmd });
}

async function emergencyStop() {
  await postApi("/api/stop");
}

async function runAction(kind) {
  const homeFirst = document.getElementById("chkHomeFirst").checked;
  const startYVal = document.getElementById("inpStartY").value.trim();
  const startY = startYVal ? parseFloat(startYVal) : null;

  if (kind === "engrave") {
    const mat = MATERIALS.find(m => m.id === selectedMaterialId);
    const matName = mat ? mat.name : selectedMaterialId;
    const layers = getLayers();
    const ok = confirm(
      `Start 1.6W laser job?\n\nLayers: ${layers.length || "Raw G-code"}\nMaterial: ${matName}\nPower: ${document.getElementById("lblPowerPct").textContent} (${document.getElementById("lblPowerS").textContent})\nFeed: ${document.getElementById("lblFeed").textContent} mm/min\nPasses: ${document.getElementById("inpPasses").value}\n\nConfirm safety lid is closed and area is ventilated.`
    );
    if (!ok) return;
  }
  const data = await postApi(`/api/run/${kind}`, { home_first: homeFirst, start_y: startY });
  if (data && !data.ok) alert(data.message || "Could not start job");
}

// ---------- Multi-Layer 55 x 55 mm Interactive Bed Canvas ----------
const BED_MM = 55.0;
const BED_MARGIN_MM = 1.0;
const HANDLE_RADIUS_PX = 9;

let dragState = null; // { layerId, mode, startXmm, startYmm, orig, box }

function snapMm(v) {
  if (!document.getElementById("chkSnap").checked) return Math.round(v * 100) / 100;
  return Math.round(v * 2) / 2;
}

function clampBox(b) {
  let w = Math.max(5.0, Math.min(52.0, b.width_mm));
  let h = Math.max(5.0, Math.min(52.0, b.height_mm));
  let ox = Math.max(BED_MARGIN_MM, Math.min(BED_MM - BED_MARGIN_MM - w, b.offset_x));
  let oy = Math.max(BED_MARGIN_MM, Math.min(BED_MM - BED_MARGIN_MM - h, b.offset_y));
  return {
    offset_x: Math.round(ox * 100) / 100,
    offset_y: Math.round(oy * 100) / 100,
    width_mm: Math.round(w * 100) / 100,
    height_mm: Math.round(h * 100) / 100,
  };
}

function layerBox(layer) {
  if (dragState && dragState.layerId === layer.id) return dragState.box;
  return {
    offset_x: layer.offset_x,
    offset_y: layer.offset_y,
    width_mm: layer.width_mm,
    height_mm: layer.height_mm,
  };
}

function canvasEventToMm(ev) {
  const canvas = document.getElementById("bedCanvas");
  const rect = canvas.getBoundingClientRect();
  const cx = ((ev.clientX - rect.left) / rect.width) * canvas.width;
  const cy = ((ev.clientY - rect.top) / rect.height) * canvas.height;
  const pxPerMm = canvas.width / BED_MM;
  return { cx, cy, xMm: cx / pxPerMm, yMm: (canvas.height - cy) / pxPerMm };
}

function hitTestLayers(ev) {
  const layers = getLayers();
  if (!layers.length) return null;
  const canvas = document.getElementById("bedCanvas");
  const pxPerMm = canvas.width / BED_MM;
  const { cx, cy } = canvasEventToMm(ev);

  // 1. Check resize handles of the currently selected layer first
  const sel = getSelectedLayer();
  if (sel) {
    const b = layerBox(sel);
    const rx = b.offset_x * pxPerMm;
    const ry = canvas.height - (b.offset_y + b.height_mm) * pxPerMm;
    const rw = b.width_mm * pxPerMm;
    const rh = b.height_mm * pxPerMm;
    for (const [name, hx, hy] of [["nw", rx, ry], ["ne", rx + rw, ry], ["sw", rx, ry + rh], ["se", rx + rw, ry + rh]]) {
      if (Math.hypot(cx - hx, cy - hy) <= HANDLE_RADIUS_PX + 5) {
        return { layer: sel, mode: name };
      }
    }
  }

  // 2. Check layer bodies topmost-first (prefer selected if overlapping)
  const ordered = [...layers].reverse();
  if (sel) {
    const idx = ordered.findIndex(l => l.id === sel.id);
    if (idx > 0) {
      ordered.splice(idx, 1);
      ordered.unshift(sel);
    }
  }
  for (const layer of ordered) {
    const b = layerBox(layer);
    const rx = b.offset_x * pxPerMm;
    const ry = canvas.height - (b.offset_y + b.height_mm) * pxPerMm;
    const rw = b.width_mm * pxPerMm;
    const rh = b.height_mm * pxPerMm;
    if (cx >= rx && cx <= rx + rw && cy >= ry && cy <= ry + rh) {
      return { layer, mode: "move" };
    }
  }
  return null;
}

function syncPlacementInputs(box) {
  const active = document.activeElement;
  if (!box) {
    for (const id of ["plX", "plY", "plW", "plH"]) {
      if (active?.id !== id) document.getElementById(id).value = "";
    }
    return;
  }
  if (active?.id !== "plX") document.getElementById("plX").value = box.offset_x.toFixed(1);
  if (active?.id !== "plY") document.getElementById("plY").value = box.offset_y.toFixed(1);
  if (active?.id !== "plW") document.getElementById("plW").value = box.width_mm.toFixed(1);
  if (active?.id !== "plH") document.getElementById("plH").value = box.height_mm.toFixed(1);
}

function initBedInteraction() {
  const canvas = document.getElementById("bedCanvas");

  canvas.addEventListener("pointerdown", (ev) => {
    const hit = hitTestLayers(ev);
    if (!hit) return;
    selectLayer(hit.layer.id, true);
    const b = layerBox(hit.layer);
    const pt = canvasEventToMm(ev);
    dragState = {
      layerId: hit.layer.id,
      mode: hit.mode,
      startXmm: pt.xMm,
      startYmm: pt.yMm,
      orig: { ...b },
      box: { ...b },
    };
    canvas.setPointerCapture(ev.pointerId);
    canvas.style.cursor = hit.mode === "move" ? "grabbing" : (hit.mode === "nw" || hit.mode === "se" ? "nwse-resize" : "nesw-resize");
    drawBed(latestStatus);
  });

  canvas.addEventListener("pointermove", (ev) => {
    if (!dragState) {
      const hit = hitTestLayers(ev);
      if (!hit) canvas.style.cursor = "default";
      else if (hit.mode === "move") canvas.style.cursor = "grab";
      else if (hit.mode === "nw" || hit.mode === "se") canvas.style.cursor = "nwse-resize";
      else canvas.style.cursor = "nesw-resize";
      return;
    }

    const pt = canvasEventToMm(ev);
    const dx = pt.xMm - dragState.startXmm;
    const dy = pt.yMm - dragState.startYmm;
    const o = dragState.orig;
    const aspect = o.width_mm / Math.max(0.1, o.height_mm);
    const keepAspect = !ev.shiftKey;

    let nb = { ...o };
    if (dragState.mode === "move") {
      nb.offset_x = snapMm(o.offset_x + dx);
      nb.offset_y = snapMm(o.offset_y + dy);
    } else {
      let x0 = o.offset_x;
      let y0 = o.offset_y;
      let x1 = o.offset_x + o.width_mm;
      let y1 = o.offset_y + o.height_mm;

      if (dragState.mode.includes("w")) x0 = Math.min(x1 - 5.0, Math.max(BED_MARGIN_MM, snapMm(o.offset_x + dx)));
      if (dragState.mode.includes("e")) x1 = Math.max(x0 + 5.0, Math.min(BED_MM - BED_MARGIN_MM, snapMm(o.offset_x + o.width_mm + dx)));
      if (dragState.mode.includes("s")) y0 = Math.min(y1 - 5.0, Math.max(BED_MARGIN_MM, snapMm(o.offset_y + dy)));
      if (dragState.mode.includes("n")) y1 = Math.max(y0 + 5.0, Math.min(BED_MM - BED_MARGIN_MM, snapMm(o.offset_y + o.height_mm + dy)));

      let nw = x1 - x0;
      let nh = y1 - y0;
      if (keepAspect) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          nh = nw / aspect;
          if (dragState.mode.includes("s")) y0 = y1 - nh;
          else y1 = y0 + nh;
        } else {
          nw = nh * aspect;
          if (dragState.mode.includes("w")) x0 = x1 - nw;
          else x1 = x0 + nw;
        }
        if (x0 < BED_MARGIN_MM || x1 > BED_MM - BED_MARGIN_MM || y0 < BED_MARGIN_MM || y1 > BED_MM - BED_MARGIN_MM) {
          const maxW = dragState.mode.includes("w") ? (o.offset_x + o.width_mm - BED_MARGIN_MM) : (BED_MM - BED_MARGIN_MM - o.offset_x);
          const maxH = dragState.mode.includes("s") ? (o.offset_y + o.height_mm - BED_MARGIN_MM) : (BED_MM - BED_MARGIN_MM - o.offset_y);
          const scale = Math.min(maxW / Math.max(1, nw), maxH / Math.max(1, nh), 1.0);
          nw *= scale;
          nh *= scale;
          x0 = dragState.mode.includes("w") ? (o.offset_x + o.width_mm - nw) : o.offset_x;
          y0 = dragState.mode.includes("s") ? (o.offset_y + o.height_mm - nh) : o.offset_y;
        }
      }
      nb = { offset_x: x0, offset_y: y0, width_mm: nw, height_mm: nh };
    }

    dragState.box = clampBox(nb);
    syncPlacementInputs(dragState.box);
    drawBed(latestStatus);
  });

  async function finishDrag(ev) {
    if (!dragState) return;
    const { layerId, orig, box } = dragState;
    const changed =
      Math.abs(box.offset_x - orig.offset_x) > 0.05 ||
      Math.abs(box.offset_y - orig.offset_y) > 0.05 ||
      Math.abs(box.width_mm - orig.width_mm) > 0.05 ||
      Math.abs(box.height_mm - orig.height_mm) > 0.05;
    try { canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
    dragState = null;
    canvas.style.cursor = "grab";

    if (changed) {
      const target = getLayers().find(l => l.id === layerId);
      if (target) Object.assign(target, box);
      drawBed(latestStatus);
      await postApi(`/api/layers/${layerId}`, {
        offset_x: box.offset_x,
        offset_y: box.offset_y,
        width_mm: box.width_mm,
        height_mm: box.height_mm,
      });
    } else {
      drawBed(latestStatus);
    }
  }

  canvas.addEventListener("pointerup", finishDrag);
  canvas.addEventListener("pointercancel", finishDrag);
}

function drawBed(status) {
  const canvas = document.getElementById("bedCanvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const pxPerMm = W / BED_MM;

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#0b0e13";
  ctx.fillRect(0, 0, W, H);

  // 5 mm gridlines
  ctx.lineWidth = 1;
  for (let mm = 0; mm <= BED_MM; mm += 5) {
    const p = mm * pxPerMm;
    ctx.strokeStyle = mm % 10 === 0 ? "#243040" : "#161d27";
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, H - p); ctx.lineTo(W, H - p); ctx.stroke();
    if (mm > 0 && mm < BED_MM && mm % 10 === 0) {
      ctx.fillStyle = "#5c6d82";
      ctx.font = "11px monospace";
      ctx.fillText(mm + "", p + 2, H - 4);
      ctx.fillText(mm + "", 4, H - p - 3);
    }
  }

  // Safe inner 1 mm margin
  ctx.strokeStyle = "rgba(100, 116, 139, 0.28)";
  ctx.lineWidth = 1;
  ctx.strokeRect(BED_MARGIN_MM * pxPerMm, BED_MARGIN_MM * pxPerMm, (BED_MM - 2 * BED_MARGIN_MM) * pxPerMm, (BED_MM - 2 * BED_MARGIN_MM) * pxPerMm);

  const sc = status && status.scene;
  const layers = (sc && sc.layers) ? sc.layers : [];

  if (!sc || sc.mode === "empty" || (sc.mode === "layers" && layers.length === 0)) {
    ctx.fillStyle = "rgba(148, 163, 184, 0.55)";
    ctx.font = "600 15px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Bed Empty", W / 2, H / 2 - 10);
    ctx.font = "13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillStyle = "rgba(148, 163, 184, 0.38)";
    ctx.fillText("Add an image and/or text below, then drag to position", W / 2, H / 2 + 14);
    ctx.textAlign = "start";
  } else if (sc.mode === "gcode" && sc.bounds && sc.bounds.commands) {
    const rx = sc.bounds.min_x * pxPerMm;
    const ry = H - sc.bounds.max_y * pxPerMm;
    const rw = Math.max(4, (sc.bounds.max_x - sc.bounds.min_x) * pxPerMm);
    const rh = Math.max(4, (sc.bounds.max_y - sc.bounds.min_y) * pxPerMm);
    ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.setLineDash([]);
  } else {
    // Draw every layer cleanly with transparent PNGs
    for (const layer of layers) {
      const b = layerBox(layer);
      const rx = b.offset_x * pxPerMm;
      const ry = H - (b.offset_y + b.height_mm) * pxPerMm;
      const rw = b.width_mm * pxPerMm;
      const rh = b.height_mm * pxPerMm;
      const isSel = layer.id === selectedLayerId;
      const isDragging = dragState && dragState.layerId === layer.id;

      // Subtle tint under selected/dragged layer
      if (isSel) {
        ctx.fillStyle = isDragging ? "rgba(56, 189, 248, 0.14)" : "rgba(56, 189, 248, 0.06)";
        ctx.fillRect(rx, ry, rw, rh);
      }

      const cached = layerImages[layer.id];
      if (cached && cached.img.complete && cached.img.naturalWidth > 0) {
        ctx.save();
        ctx.globalAlpha = isDragging ? 0.85 : 0.96;
        ctx.drawImage(cached.img, rx, ry, rw, rh);
        ctx.restore();
      }

      // Layer frame outline
      if (isSel) {
        ctx.strokeStyle = isDragging ? "#38bdf8" : "rgba(56, 189, 248, 0.9)";
        ctx.lineWidth = isDragging ? 2.2 : 1.5;
        ctx.setLineDash(isDragging ? [] : [5, 4]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.setLineDash([]);

        // 4 corner resize handles
        for (const [hx, hy] of [[rx, ry], [rx + rw, ry], [rx, ry + rh], [rx + rw, ry + rh]]) {
          ctx.fillStyle = "#0ea5e9";
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.rect(hx - 4.5, hy - 4.5, 9, 9);
          ctx.fill();
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.setLineDash([]);
      }
    }

    // Live drag HUD badge on top of everything
    if (dragState) {
      const b = dragState.box;
      const rx = b.offset_x * pxPerMm;
      const ry = H - (b.offset_y + b.height_mm) * pxPerMm;
      const rw = b.width_mm * pxPerMm;
      const rh = b.height_mm * pxPerMm;
      const label = `X ${b.offset_x.toFixed(1)}  Y ${b.offset_y.toFixed(1)}  •  ${b.width_mm.toFixed(1)} × ${b.height_mm.toFixed(1)} mm`;
      ctx.font = "bold 12px monospace";
      const tw = ctx.measureText(label).width + 14;
      const lx = Math.max(6, Math.min(W - tw - 6, rx + rw / 2 - tw / 2));
      const ly = ry > 28 ? ry - 26 : ry + rh + 8;
      ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1;
      ctx.fillRect(lx, ly, tw, 20);
      ctx.strokeRect(lx, ly, tw, 20);
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(label, lx + 7, ly + 14);
    }
  }

  // Live laser head crosshair
  if (status && status.pos) {
    const hx = status.pos.x * pxPerMm;
    const hy = H - status.pos.y * pxPerMm;
    ctx.strokeStyle = "rgba(239, 68, 68, 0.65)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, hy); ctx.lineTo(W, hy); ctx.stroke();
    ctx.fillStyle = "#ef4444";
    ctx.beginPath(); ctx.arc(hx, hy, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

// ---------- Live Status Polling ----------
function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

async function pollStatus() {
  try {
    const res = await fetch("/api/status");
    const st = await res.json();
    latestStatus = st;

    // Ports dropdown
    const ps = document.getElementById("portSelect");
    const known = new Set(Array.from(ps.options).map(o => o.value));
    for (const p of (st.available_ports || [])) {
      if (!known.has(p)) {
        const opt = document.createElement("option");
        opt.value = p; opt.textContent = p;
        ps.appendChild(opt);
      }
    }

    // Connection & State pills
    const connDot = document.getElementById("connDot");
    const connText = document.getElementById("connText");
    const btnConn = document.getElementById("btnConn");
    if (st.connected) {
      connDot.className = "dot ok";
      connText.textContent = st.port;
      btnConn.textContent = "Disconnect";
    } else {
      connDot.className = "dot err";
      connText.textContent = "Disconnected";
      btnConn.textContent = "Connect";
    }

    const stateDot = document.getElementById("stateDot");
    const stateText = document.getElementById("stateText");
    stateText.textContent = st.state || "Unknown";
    if (st.state === "Idle") stateDot.className = "dot ok";
    else if (st.state && st.state.startsWith("Run")) stateDot.className = "dot run";
    else if (st.state && (st.state.startsWith("Hold") || st.state.startsWith("Door"))) stateDot.className = "dot warn";
    else stateDot.className = "dot err";

    document.getElementById("posText").textContent =
      `X ${st.pos.x.toFixed(2)} • Y ${st.pos.y.toFixed(2)} mm`;

    // Keepalive
    const ka = st.keepalive;
    document.getElementById("kaToggle").checked = ka.enabled;
    document.getElementById("kaDot").className = "dot " + (ka.enabled ? "ok" : "warn");
    document.getElementById("kaHeaderText").textContent = ka.enabled ? `Keepalive ON (${ka.pings})` : "Keepalive OFF";
    document.getElementById("kaPings").textContent = ka.pings;
    document.getElementById("kaInhibit").textContent = ka.sleep_inhibit_active ? "Active" : "Browser-only";

    // Sync multi-layer previews
    const sc = st.scene;
    const layers = (sc && sc.layers) ? sc.layers : [];
    const liveIds = new Set(layers.map(l => l.id));
    for (const k of Object.keys(layerImages)) {
      if (!liveIds.has(k)) delete layerImages[k];
    }
    for (const l of layers) {
      const entry = layerImages[l.id];
      if (!entry || entry.ts !== l.updated_ts) {
        const img = new Image();
        img.onload = () => drawBed(latestStatus);
        img.src = `/api/layers/${l.id}/preview?t=${l.updated_ts}`;
        layerImages[l.id] = { img, ts: l.updated_ts };
      }
    }

    if (layers.length && !layers.some(l => l.id === selectedLayerId)) {
      selectedLayerId = layers[layers.length - 1].id;
    } else if (!layers.length) {
      selectedLayerId = null;
    }

    const hasDesign = !!(sc && sc.mode !== "empty");
    if (hasDesign) {
      const label = sc.mode === "gcode" ? sc.raw_gcode_title : `${layers.length} layer${layers.length === 1 ? "" : "s"}`;
      document.getElementById("designSummary").textContent = label;
      document.getElementById("estSummary").textContent =
        `Est. time: ~${sc.est_minutes} min  •  ${sc.bounds?.commands || 0} G-code lines  •  ${sc.passes} pass(es)`;
      if (sc.bounds && sc.bounds.commands) {
        document.getElementById("boundsText").textContent =
          `X [${sc.bounds.min_x}..${sc.bounds.max_x}] Y [${sc.bounds.min_y}..${sc.bounds.max_y}]`;
      }
      if (!dragState) {
        const sel = getSelectedLayer();
        syncPlacementInputs(sel);
      }
    } else {
      document.getElementById("designSummary").textContent = "Empty bed";
      document.getElementById("estSummary").textContent = "No layers on bed";
      document.getElementById("boundsText").textContent = "Bounds: —";
      if (!dragState) syncPlacementInputs(null);
    }
    renderLayersBar();

    // Job progress
    const job = st.job;
    document.getElementById("jobPhase").textContent = job.phase;
    document.getElementById("progBar").style.width = `${job.percent || 0}%`;
    document.getElementById("stPct").textContent = `${job.percent || 0}%`;
    document.getElementById("stElapsed").textContent = fmtTime(job.elapsed_s);
    document.getElementById("stEta").textContent = job.active ? fmtTime(job.eta_s) : "—";
    document.getElementById("jobMsg").textContent = job.message || "";

    const busy = !!job.active;
    document.getElementById("btnEngrave").disabled = !st.connected || busy || !hasDesign;
    document.getElementById("btnFrame").disabled = !st.connected || busy || !hasDesign;
    document.getElementById("btnSwatch").disabled = !st.connected || busy;

    // Console
    const cbox = document.getElementById("consoleBox");
    const atBottom = cbox.scrollHeight - cbox.scrollTop - cbox.clientHeight < 28;
    cbox.innerHTML = (st.logs || [])
      .map(l => `<div class="log-${l.level}">[${l.ts}] ${l.msg.replace(/</g, "&lt;")}</div>`)
      .join("");
    if (atBottom) cbox.scrollTop = cbox.scrollHeight;

    drawBed(st);
  } catch (_) {}
}

// Init
initBedInteraction();
loadMachine().then(() => {
  requestWakeLock();
  pollStatus();
  setInterval(pollStatus, 1200);
});
