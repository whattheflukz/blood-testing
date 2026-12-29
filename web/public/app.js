// Blood ESP32 workbench - minimal browser host for the live Blood/Wasm core.
//
// BOUNDARY (see docs/WEB_ARCHITECTURE.md and web/README.md):
//   - This file ONLY draws RenderSnapshot fields and forwards raw DOM/pointer/
//     file events to Blood through the wb_* exports.
//   - It owns NO electrical, wiring, or simulation state: hit-testing, wire
//     validation, circuit solving, and CPU/GPIO emulation all live in Blood.
//   - Local state is limited to the opaque core handle, the last snapshot,
//     transient pointer/drag data, and display/run-loop bookkeeping.
//   - LED glow is a perceptual rendering mapping only. The electrical
//     brightness value in the snapshot always comes from the Blood solver.

(function () {
  'use strict';

  // --- Pure display helpers (exported for the node smoke test) ---

  function brightnessFraction(brightness) {
    return Math.max(0, Math.min(1000, brightness | 0)) / 1000;
  }

  // A gamma-like perceptual mapping makes a real 295/1000 electrical signal
  // clearly visible without changing that value or the circuit calculation.
  function ledLevel(brightness) {
    return Math.pow(brightnessFraction(brightness), 0.55);
  }

  function ledColor(brightness) {
    const alpha = 0.10 + 0.90 * ledLevel(brightness);
    return 'rgba(255, 82, 64, ' + alpha.toFixed(3) + ')';
  }

  function pinColor(drive) {
    switch (drive) {
      case 'high': return '#ff5f56';
      case 'low': return '#4c8dff';
      case 'gnd': return '#3f4854';
      default: return '#6b7684';
    }
  }

  function validateSnapshot(s) {
    if (!s || typeof s !== 'object') throw new Error('snapshot is not an object');
    for (const k of ['mock', 'chip', 'board', 'pins', 'parts', 'wires',
      'selected_part', 'pending_wire', 'catalog', 'run', 'uart', 'uart_bytes', 'diagnostics', 'gpio_events']) {
      if (!(k in s)) throw new Error('snapshot missing field: ' + k);
    }
    if (!Array.isArray(s.pins) || !Array.isArray(s.parts) || !Array.isArray(s.wires)) {
      throw new Error('snapshot pins/parts/wires must be arrays');
    }
    for (const p of s.pins) {
      if (p.input_level !== null && typeof p.input_level !== 'boolean') {
        throw new Error('pin input_level must be null or boolean');
      }
    }
    for (const p of s.parts) {
      if (typeof p.brightness !== 'number' || p.brightness < 0 || p.brightness > 1000) {
        throw new Error('part brightness out of range: ' + p.brightness);
      }
      if (typeof p.pressed !== 'boolean') throw new Error('part pressed must be boolean');
      if (!Array.isArray(p.terminals)) throw new Error('part terminals must be an array');
    }
    for (const w of s.wires) {
      if (!['signal', 'part', 'ground'].includes(w.role)) {
        throw new Error('wire role is invalid: ' + w.role);
      }
    }
    if (!Array.isArray(s.uart_bytes) || s.uart_bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) {
      throw new Error('uart_bytes must be an array of bytes');
    }
    if (!s.run || !('failure' in s.run)) throw new Error('snapshot missing run.failure');
    if (s.run.failure !== null) {
      const f = s.run.failure;
      if (!f || typeof f.kind !== 'string' || typeof f.pc !== 'number' ||
        !(f.cause === null || typeof f.cause === 'number') || typeof f.detail !== 'string') {
        throw new Error('run.failure has an invalid shape');
      }
    }
    return s;
  }

  const pure = { ledColor, ledLevel, pinColor, validateSnapshot };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (typeof globalThis !== 'undefined') globalThis.WorkbenchShellPure = pure;

  if (typeof document === 'undefined') return; // node: helpers only

  // --- Display state + opaque core handle only ---

  let wasm = null;
  let handle = 0n;
  let chipSlug = 'esp32-c3';
  let snapshot = null;
  let cursor = { x: 0, y: 0 };
  let drag = null;
  // Transient event-source ownership only; effective pressed state and
  // last-source aggregation live in Blood. Tags keep pointer/key ids distinct.
  const activeButtonSources = new Map();
  const POINTER_SOURCE_TAG = 0x1000000000000000n;
  const KEY_SOURCE_TAG = 0x2000000000000000n;
  let loadGeneration = 0;
  let diagramGeneration = 0;
  let running = false;
  let rafId = null;
  let budget = 5000;
  let placeCount = 0;
  const eventLog = [];
  let catalogSignature = '';
  let uartSignature = null;
  let diagnosticsSignature = '';
  let eventsSignature = '';

  const canvas = document.getElementById('board-canvas');
  const ctx = canvas.getContext('2d');

  function logEvent(text) {
    eventLog.push(text);
    if (eventLog.length > 200) eventLog.shift();
    document.getElementById('event-log').textContent = eventLog.join('\n');
  }

  function setBanner(text, kind) {
    const el = document.getElementById('mode-banner');
    el.textContent = text;
    el.className = 'banner' + (kind ? ' ' + kind : '');
  }

  function setFirmwareStatus(text, kind) {
    const el = document.getElementById('firmware-status');
    el.textContent = text;
    el.className = 'firmware-status' + (kind ? ' ' + kind : '');
  }

  function invalidateFirmwareOperations() { loadGeneration += 1; }
  function beginFirmwareOperation() {
    loadGeneration += 1;
    return { generation: loadGeneration, handle };
  }
  function isCurrentFirmwareOperation(operation) {
    return operation && operation.generation === loadGeneration && operation.handle === handle;
  }
  function beginDiagramOperation() {
    diagramGeneration += 1;
    return { generation: loadGeneration, handle, diagramGeneration };
  }
  function isCurrentDiagramOperation(operation) {
    return operation && operation.generation === loadGeneration && operation.handle === handle &&
      operation.diagramGeneration === diagramGeneration;
  }

  // --- Wasm plumbing ---

  function memory() { return new Uint8Array(wasm.memory.buffer); }

  function allocBytes(bytes) {
    const ptr = wasm.blood_alloc(bytes.length, 16) >>> 0;
    memory().set(bytes, ptr);
    return { ptr, len: bytes.length };
  }
  function freeBytes(b) { wasm.blood_free(b.ptr, b.len); }

  function withString(s, fn) {
    const b = allocBytes(new TextEncoder().encode(s));
    try { return fn(b.ptr, b.len); } finally { freeBytes(b); }
  }

  function fetchSnapshot() {
    if (!wasm || handle === 0n) return null;
    const needed = wasm.wb_snapshot_json(handle, BigInt(cursor.x), BigInt(cursor.y), 0, 0);
    if (needed >= 0n) return null;
    const size = Number(-needed);
    const buf = allocBytes(new Uint8Array(size));
    try {
      const written = wasm.wb_snapshot_json(handle, BigInt(cursor.x), BigInt(cursor.y), buf.ptr, buf.len);
      if (written !== BigInt(size)) return null;
      return JSON.parse(new TextDecoder().decode(memory().subarray(buf.ptr, buf.ptr + size)));
    } finally {
      freeBytes(buf);
    }
  }

  function hitTerminal(x, y) {
    const r = wasm.wb_hit_terminal(handle, BigInt(x), BigInt(y), 0, 0);
    if (r === 0n || r === -1n) return null;
    const needed = Number(-r - 1n);
    const buf = allocBytes(new Uint8Array(needed));
    try {
      const w = wasm.wb_hit_terminal(handle, BigInt(x), BigInt(y), buf.ptr, buf.len);
      if (w !== BigInt(needed)) return null;
      return new TextDecoder().decode(memory().subarray(buf.ptr, buf.ptr + needed));
    } finally {
      freeBytes(buf);
    }
  }

  function refresh() {
    const snap = fetchSnapshot();
    if (snap) {
      snapshot = snap;
      render(snap);
    }
  }

  function newSession(slug) {
    invalidateFirmwareOperations();
    diagramGeneration += 1;
    stopRunLoop();
    if (handle !== 0n) wasm.wb_free(handle);
    chipSlug = slug;
    handle = withString(slug, (p, n) => wasm.wb_new(p, n));
    drag = null;
    activeButtonSources.clear();
    placeCount = 0;
    catalogSignature = '';
    uartSignature = null;
    diagnosticsSignature = '';
    eventsSignature = '';
    refresh();
  }

  // --- Canvas rendering: snapshot fields only ---

  function roundedRectPath(x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function drawBackground() {
    const bg = ctx.createRadialGradient(650, 230, 30, 480, 270, 650);
    bg.addColorStop(0, '#18242a');
    bg.addColorStop(1, '#0d1418');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = 'rgba(104, 137, 153, 0.055)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= canvas.width; x += 32) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, canvas.height); ctx.stroke();
    }
    for (let y = 0; y <= canvas.height; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(canvas.width, y + 0.5); ctx.stroke();
    }
  }

  function traceWire(w) {
    ctx.beginPath();
    ctx.moveTo(w.x1, w.y1);
    if (w.role === 'ground') {
      const midY = Math.min(510, Math.max(w.y1, w.y2) + 42);
      ctx.bezierCurveTo(w.x1, midY, w.x2, midY, w.x2, w.y2);
    } else {
      const midX = (w.x1 + w.x2) / 2;
      ctx.bezierCurveTo(midX, w.y1, midX, w.y2, w.x2, w.y2);
    }
  }

  function drawWires(s) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const w of s.wires) {
      traceWire(w);
      if (w.role === 'ground') {
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(0, 0, 0, .72)';
        ctx.lineWidth = 8;
        ctx.stroke();
        traceWire(w);
        ctx.strokeStyle = '#59646e';
        ctx.lineWidth = 3;
        ctx.stroke();
      } else {
        const color = w.role === 'signal' ? '#35d583' : '#e8b84e';
        ctx.shadowColor = color;
        ctx.shadowBlur = 7;
        ctx.strokeStyle = color;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.shadowBlur = 0;
        traceWire(w);
        ctx.strokeStyle = 'rgba(255, 255, 255, .24)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (s.pending_wire) {
      const p = s.pending_wire;
      ctx.setLineDash([8, 6]);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#55b8f5';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.from_x, p.from_y);
      ctx.lineTo(p.cursor_x, p.cursor_y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawBoard(s) {
    const b = s.board;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, .55)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 9;
    roundedRectPath(b.x, b.y, b.w, b.h, 13);
    const pcb = ctx.createLinearGradient(b.x, b.y, b.x + b.w, b.y + b.h);
    pcb.addColorStop(0, '#1d5a46');
    pcb.addColorStop(0.55, '#123e33');
    pcb.addColorStop(1, '#0b2b26');
    ctx.fillStyle = pcb;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = '#2f7158';
    ctx.lineWidth = 2;
    ctx.stroke();

    roundedRectPath(b.x + 9, b.y + 9, b.w - 18, b.h - 18, 8);
    ctx.strokeStyle = 'rgba(211, 235, 220, .13)';
    ctx.lineWidth = 1;
    ctx.stroke();

    for (const [hx, hy] of [[b.x + 16, b.y + 16], [b.x + b.w - 16, b.y + 16],
      [b.x + 16, b.y + b.h - 16], [b.x + b.w - 16, b.y + b.h - 16]]) {
      ctx.beginPath(); ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#b8c2b8'; ctx.fill();
      ctx.beginPath(); ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#101a19'; ctx.fill();
    }

    ctx.fillStyle = '#d5e4da';
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('BLOOD DEVKIT', b.x + b.w / 2, b.y + 27);

    // Metal RF shield and a small antenna, purely decorative board rendering.
    const mx = b.x + 38;
    const my = b.y + 46;
    const mw = b.w - 76;
    const mh = 76;
    roundedRectPath(mx, my, mw, mh, 4);
    const shield = ctx.createLinearGradient(mx, my, mx + mw, my + mh);
    shield.addColorStop(0, '#7a858a');
    shield.addColorStop(0.45, '#4a565c');
    shield.addColorStop(1, '#2c383e');
    ctx.fillStyle = shield;
    ctx.fill();
    ctx.strokeStyle = '#929da1';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.strokeStyle = '#b8a76a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mx + 12, my + 10);
    ctx.lineTo(mx + mw - 12, my + 10);
    ctx.lineTo(mx + mw - 12, my + 17);
    ctx.lineTo(mx + 12, my + 17);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#edf2f1';
    ctx.font = '700 17px ui-sans-serif, system-ui';
    ctx.fillText(b.label, mx + mw / 2, my + 43);
    ctx.fillStyle = '#c3d0d2';
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText('BLOOD RISC-V · EMULATED', mx + mw / 2, my + 59);

    // Header strips are derived from snapshot pin positions.
    const gpioPins = s.pins.filter((p) => p.id !== 'gnd');
    const minY = Math.min(...gpioPins.map((p) => p.y)) - 11;
    const maxY = Math.max(...gpioPins.map((p) => p.y)) + 11;
    for (const x of [b.x - 7, b.x + b.w - 7]) {
      roundedRectPath(x, minY, 14, maxY - minY, 3);
      ctx.fillStyle = '#101a1b';
      ctx.fill();
      ctx.strokeStyle = '#425149';
      ctx.stroke();
    }

    // USB connector and power indicator.
    const ux = b.x + b.w / 2 - 31;
    const uy = b.y + b.h - 39;
    roundedRectPath(ux, uy, 62, 31, 4);
    const metal = ctx.createLinearGradient(ux, uy, ux, uy + 31);
    metal.addColorStop(0, '#aeb9bd');
    metal.addColorStop(0.5, '#56636a');
    metal.addColorStop(1, '#2b363c');
    ctx.fillStyle = metal;
    ctx.fill();
    ctx.strokeStyle = '#c3ccd0';
    ctx.stroke();
    roundedRectPath(ux + 8, uy + 7, 46, 17, 2);
    ctx.fillStyle = '#172128';
    ctx.fill();
    ctx.fillStyle = '#a9bdb3';
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText('UART0 · USB', b.x + b.w / 2, uy - 7);
    ctx.shadowColor = '#42d392';
    ctx.shadowBlur = 9;
    ctx.beginPath(); ctx.arc(b.x + 27, b.y + b.h - 27, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#63e6a5'; ctx.fill();
    ctx.restore();
  }

  function drawPins(s) {
    const b = s.board;
    ctx.save();
    ctx.font = '9px ui-monospace, monospace';
    for (const pin of s.pins) {
      const left = pin.x <= b.x + b.w / 2;
      ctx.fillStyle = '#c6d5cc';
      ctx.textAlign = left ? 'left' : 'right';
      ctx.fillText(pin.label, pin.x + (left ? 11 : -11), pin.y + 3);

      if (pin.drive === 'high' || pin.drive === 'low') {
        ctx.shadowColor = pinColor(pin.drive);
        ctx.shadowBlur = 12;
      } else {
        ctx.shadowBlur = 0;
      }
      ctx.beginPath(); ctx.arc(pin.x, pin.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = pin.id === 'gnd' ? '#aeb8bd' : '#d8b75e';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = pin.drive === 'high' || pin.drive === 'low' ? pinColor(pin.drive) : '#6f5c2d';
      ctx.lineWidth = pin.drive === 'high' || pin.drive === 'low' ? 2 : 1;
      ctx.stroke();
      ctx.beginPath(); ctx.arc(pin.x, pin.y, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = '#152027';
      ctx.fill();
      if (pin.input_level === true || pin.input_level === false) {
        ctx.beginPath(); ctx.arc(pin.x, pin.y, 9, 0, Math.PI * 2);
        ctx.strokeStyle = pin.input_level ? '#f2b84b' : '#55b8f5';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function strokeLead(x1, y1, x2, y2) {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.strokeStyle = '#3c484f'; ctx.lineWidth = 5; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.strokeStyle = '#b8c2c7'; ctx.lineWidth = 2.5; ctx.stroke();
  }

  function ledDomePath(x, y) {
    ctx.beginPath();
    ctx.moveTo(x - 26, y + 22);
    ctx.bezierCurveTo(x - 26, y - 12, x - 15, y - 34, x, y - 34);
    ctx.bezierCurveTo(x + 15, y - 34, x + 26, y - 12, x + 26, y + 22);
    ctx.closePath();
  }

  function drawLed(part, selected) {
    const x = part.x;
    const y = part.y;
    const level = ledLevel(part.brightness);
    const anode = part.terminals.find((t) => t.terminal === 'anode');
    const cathode = part.terminals.find((t) => t.terminal === 'cathode');
    if (anode) strokeLead(anode.x, anode.y, x - 12, y + 22);
    if (cathode) strokeLead(cathode.x, cathode.y, x + 12, y + 22);

    if (level > 0.005) {
      const radius = 72 + 38 * level;
      const glow = ctx.createRadialGradient(x, y - 4, 3, x, y - 4, radius);
      glow.addColorStop(0, 'rgba(255, 82, 60, ' + (0.48 * level).toFixed(3) + ')');
      glow.addColorStop(0.28, 'rgba(255, 55, 42, ' + (0.25 * level).toFixed(3) + ')');
      glow.addColorStop(1, 'rgba(255, 40, 30, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(x - radius, y - 4 - radius, radius * 2, radius * 2);
    }

    ledDomePath(x, y);
    const off = ctx.createLinearGradient(x - 25, y - 30, x + 25, y + 22);
    off.addColorStop(0, '#54262b');
    off.addColorStop(0.55, '#2b151b');
    off.addColorStop(1, '#160e13');
    ctx.fillStyle = off;
    ctx.fill();
    if (level > 0.005) {
      ledDomePath(x, y);
      ctx.fillStyle = ledColor(part.brightness);
      ctx.fill();
      const hot = ctx.createRadialGradient(x - 9, y - 13, 1, x - 4, y - 7, 38);
      hot.addColorStop(0, 'rgba(255, 244, 224, ' + (0.88 * level).toFixed(3) + ')');
      hot.addColorStop(0.35, 'rgba(255, 154, 125, ' + (0.42 * level).toFixed(3) + ')');
      hot.addColorStop(1, 'rgba(255, 80, 60, 0)');
      ledDomePath(x, y);
      ctx.fillStyle = hot;
      ctx.fill();
    }
    ledDomePath(x, y);
    ctx.strokeStyle = selected ? '#55b8f5' : (level > 0.05 ? '#ff9b88' : '#74404a');
    ctx.lineWidth = selected ? 2.5 : 1.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 29, y + 23); ctx.lineTo(x + 29, y + 23);
    ctx.strokeStyle = selected ? '#55b8f5' : '#8b5158';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = level > 0.05 ? '#ffd5ca' : '#a77a80';
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(part.label + ' · ' + part.brightness + '/1000', x, y - 45);
  }

  function drawResistor(part, selected) {
    const x = part.x;
    const y = part.y;
    const a = part.terminals.find((t) => t.terminal === 'a');
    const b = part.terminals.find((t) => t.terminal === 'b');
    if (a) strokeLead(a.x, a.y, x - part.w / 2, y);
    if (b) strokeLead(b.x, b.y, x + part.w / 2, y);
    roundedRectPath(x - part.w / 2, y - part.h / 2, part.w, part.h, 9);
    const body = ctx.createLinearGradient(x, y - part.h / 2, x, y + part.h / 2);
    body.addColorStop(0, '#e0cda7');
    body.addColorStop(0.45, '#c7ae82');
    body.addColorStop(1, '#8f7652');
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = selected ? '#55b8f5' : '#6f5d40';
    ctx.lineWidth = selected ? 2.5 : 1.4;
    ctx.stroke();
    ctx.save();
    roundedRectPath(x - part.w / 2, y - part.h / 2, part.w, part.h, 9);
    ctx.clip();
    // Neutral decorative bands; the actual value always comes from Blood's label.
    for (const [dx, width] of [[-24, 7], [-7, 7], [12, 7], [29, 5]]) {
      ctx.fillStyle = '#46515a';
      ctx.fillRect(x + dx, y - part.h / 2, width, part.h);
    }
    ctx.restore();
    ctx.fillStyle = '#e2d3b6';
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(part.label.replace('ohm', 'Ω'), x, y - part.h / 2 - 11);
  }

  function drawButton(part, selected) {
    const x = part.x;
    const y = part.y;
    const a = part.terminals.find((t) => t.terminal === 'a');
    const b = part.terminals.find((t) => t.terminal === 'b');
    if (a) strokeLead(a.x, a.y, x - part.w / 2, y);
    if (b) strokeLead(b.x, b.y, x + part.w / 2, y);
    roundedRectPath(x - part.w / 2, y - part.h / 2, part.w, part.h, 10);
    ctx.fillStyle = part.pressed ? '#244c42' : '#303b44';
    ctx.fill();
    ctx.strokeStyle = selected ? '#55b8f5' : (part.pressed ? '#42d392' : '#73818c');
    ctx.lineWidth = selected || part.pressed ? 2.5 : 1.5;
    ctx.stroke();
    for (const dx of [-17, 17]) {
      ctx.beginPath(); ctx.arc(x + dx, y + 9, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#c5d0d6'; ctx.fill();
      ctx.strokeStyle = '#53616b'; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(x - 20, y - 8 + (part.pressed ? 7 : 0));
    ctx.lineTo(x + 20, y - 8 + (part.pressed ? 7 : 0));
    ctx.strokeStyle = part.pressed ? '#78e3b1' : '#aebac2';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = '#d5e0e6';
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(part.label, x, y - part.h / 2 - 11);
  }

  function drawParts(s) {
    ctx.save();
    ctx.lineCap = 'round';
    for (const part of s.parts) {
      const selected = s.selected_part === part.id;
      if (part.kind === 'led') drawLed(part, selected);
      else if (part.kind === 'resistor') drawResistor(part, selected);
      else if (part.kind === 'button') drawButton(part, selected);
      if (selected) {
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = '#55b8f5';
        ctx.lineWidth = 1;
        roundedRectPath(part.x - part.w / 2 - 8, part.y - part.h / 2 - 8, part.w + 16, part.h + 16, 8);
        ctx.stroke();
        ctx.restore();
      }
      for (const t of part.terminals) {
        ctx.beginPath(); ctx.arc(t.x, t.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#d5dde1'; ctx.fill();
        ctx.strokeStyle = selected ? '#55b8f5' : '#52616b'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath(); ctx.arc(t.x, t.y, 1.7, 0, Math.PI * 2);
        ctx.fillStyle = '#56656e'; ctx.fill();
      }
    }
    ctx.restore();
  }

  function render(s) {
    validateSnapshot(s);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawBackground();
    drawWires(s);
    drawBoard(s);
    drawPins(s);
    drawParts(s);
    if (s.mock) {
      ctx.fillStyle = '#f2b84b';
      ctx.font = '600 13px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('MOCK SNAPSHOT · LAYOUT ONLY · NO SIMULATION', canvas.width / 2, 24);
    }
    renderPanels(s);
  }

  function renderPanels(s) {
    const nextCatalogSignature = JSON.stringify(s.catalog);
    if (nextCatalogSignature !== catalogSignature) {
      catalogSignature = nextCatalogSignature;
      const catalog = document.getElementById('catalog');
      catalog.textContent = '';
      for (const entry of s.catalog) {
        const button = document.createElement('div');
        button.className = 'catalog-entry';
        button.dataset.kind = entry.kind;
        button.title = entry.description;
        button.setAttribute('role', 'button');
        button.tabIndex = 0;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = entry.name;
        const desc = document.createElement('span');
        desc.className = 'desc';
        desc.textContent = entry.description;
        button.appendChild(name);
        button.appendChild(desc);
        button.addEventListener('click', () => onCatalogClick(entry.kind));
        button.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') onCatalogClick(entry.kind);
        });
        catalog.appendChild(button);
      }
    }

    const runStatus = document.getElementById('run-status');
    runStatus.textContent = s.run.status;
    const runClass = s.run.running ? ' running' : (s.run.status === 'failed' ? ' error' : (s.run.status.startsWith('halted') ? ' halted' : ''));
    runStatus.className = 'status-pill' + runClass;
    document.getElementById('btn-run').textContent = s.run.running ? '● Running' : '▶ Run';
    document.getElementById('status-pc').textContent =
      s.run.pc === 0 ? '-' : '0x' + Number(s.run.pc).toString(16);
    document.getElementById('status-instructions').textContent = String(s.run.instructions);
    document.getElementById('status-state').textContent = s.run.status;

    if (s.uart !== uartSignature) {
      uartSignature = s.uart;
      const consoleEl = document.getElementById('uart-console');
      consoleEl.textContent = s.uart;
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }

    const nextDiagnostics = JSON.stringify(s.diagnostics);
    if (nextDiagnostics !== diagnosticsSignature) {
      diagnosticsSignature = nextDiagnostics;
      const diags = document.getElementById('diagnostics');
      diags.textContent = '';
      for (const d of s.diagnostics) {
        const li = document.createElement('li');
        li.textContent = d;
        diags.appendChild(li);
      }
    }

    const recent = (s.gpio_events || []).slice(-4);
    const nextEvents = JSON.stringify(recent);
    if (nextEvents !== eventsSignature) {
      eventsSignature = nextEvents;
      const events = document.getElementById('gpio-events');
      events.textContent = '';
      for (const ev of recent) {
        const li = document.createElement('li');
        li.className = ev.high ? 'high' : 'low';
        li.title = 'sequence #' + ev.seq;
        li.textContent = 'GPIO' + ev.pin + ' -> ' + (ev.high ? 'HIGH' : 'LOW');
        events.appendChild(li);
      }
    }

    if (s.mock) setBanner('MOCK · layout only', 'error');
    else setBanner('LIVE · Blood/Wasm core (' + s.chip + ')', 'live');
  }

  // --- Event handlers: forward to Blood, then refresh the snapshot ---

  function canvasPoint(ev) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round((ev.clientX - rect.left) * (canvas.width / rect.width)),
      y: Math.round((ev.clientY - rect.top) * (canvas.height / rect.height)),
    };
  }

  function onCatalogClick(kind) {
    if (!wasm || handle === 0n) return;
    const x = Math.min(820, 450 + (placeCount % 3) * 140);
    const y = Math.min(450, 300 + Math.floor(placeCount / 3) * 100);
    placeCount++;
    const id = withString(kind, (p, n) => wasm.wb_add_part(handle, p, n, BigInt(x), BigInt(y)));
    if (kind === 'button' && id > 0n) wasm.wb_select(handle, id);
    logEvent('add-part ' + kind + ' -> id ' + id);
    refresh();
  }

  canvas.addEventListener('pointerdown', (ev) => {
    if (!wasm || handle === 0n) return;
    const p = canvasPoint(ev);
    cursor = p;
    canvas.setPointerCapture(ev.pointerId);
    const ref = hitTerminal(p.x, p.y);
    if (ref !== null) {
      if (snapshot && snapshot.pending_wire) {
        const wid = withString(ref, (q, n) => wasm.wb_complete_wire(handle, q, n));
        logEvent('complete-wire ' + ref + ' -> ' + wid);
      } else {
        const rc = withString(ref, (q, n) => wasm.wb_begin_wire(handle, q, n));
        logEvent('begin-wire ' + ref + ' -> ' + rc);
      }
      refresh();
      return;
    }
    const buttonId = wasm.wb_hit_button(handle, BigInt(p.x), BigInt(p.y));
    if (buttonId > 0n) {
      wasm.wb_select(handle, buttonId);
      const rc = setButtonSource(buttonId, pointerSourceId(ev), true);
      drag = null;
      logEvent('button-down ' + buttonId + ' -> ' + rc);
      refresh();
      return;
    }
    const partId = wasm.wb_hit_part(handle, BigInt(p.x), BigInt(p.y));
    if (partId > 0n) {
      wasm.wb_select(handle, partId);
      const part = snapshot && snapshot.parts.find((item) => item.id === Number(partId));
      drag = part ? { partId, dx: p.x - part.x, dy: p.y - part.y } : null;
      logEvent('select/drag part ' + partId);
    } else {
      wasm.wb_select(handle, 0n);
      wasm.wb_cancel_wire(handle);
      drag = null;
      logEvent('clear selection');
    }
    refresh();
  });

  canvas.addEventListener('pointermove', (ev) => {
    const p = canvasPoint(ev);
    cursor = p;
    if (wasm && handle !== 0n && drag) {
      wasm.wb_move_part(handle, drag.partId, BigInt(p.x - drag.dx), BigInt(p.y - drag.dy));
    }
    if (wasm && handle !== 0n) refresh();
  });

  function pointerSourceId(ev) {
    return POINTER_SOURCE_TAG | BigInt(ev.pointerId);
  }

  function keyboardSourceId(ev) {
    const keyCode = ev.keyCode || (ev.key === 'Enter' ? 13 : 32);
    return KEY_SOURCE_TAG | BigInt(keyCode);
  }

  function setButtonSource(partId, sourceId, pressed) {
    if (!wasm || handle === 0n) return -1;
    if (pressed && activeButtonSources.has(sourceId)) return 1;
    const rc = wasm.wb_set_button_source(handle, partId, sourceId, pressed ? 1n : 0n);
    if (pressed) {
      if (rc === 1) activeButtonSources.set(sourceId, partId);
    } else {
      activeButtonSources.delete(sourceId);
    }
    return rc;
  }

  function releaseButtonSource(sourceId, logPrefix) {
    if (!activeButtonSources.has(sourceId)) return;
    const partId = activeButtonSources.get(sourceId);
    const rc = setButtonSource(partId, sourceId, false);
    logEvent(logPrefix + partId + ' -> ' + rc);
    refresh();
  }

  function releasePointerButton(ev) {
    releaseButtonSource(pointerSourceId(ev), 'button-up ');
  }

  function releaseAllButtonSources() {
    for (const [sourceId, partId] of Array.from(activeButtonSources.entries())) {
      setButtonSource(partId, sourceId, false);
    }
    activeButtonSources.clear();
    refresh();
  }

  canvas.addEventListener('pointerup', (ev) => {
    releasePointerButton(ev);
    drag = null;
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    refresh();
  });

  canvas.addEventListener('pointercancel', (ev) => {
    releasePointerButton(ev);
    drag = null;
    refresh();
  });

  canvas.addEventListener('lostpointercapture', (ev) => {
    releasePointerButton(ev);
    drag = null;
  });

  canvas.addEventListener('keydown', (ev) => {
    if (ev.key !== ' ' && ev.key !== 'Enter') return;
    ev.preventDefault();
    if (!wasm || handle === 0n) return;
    const sourceId = keyboardSourceId(ev);
    if (activeButtonSources.has(sourceId)) return;
    const rc = wasm.wb_set_selected_button_source(handle, sourceId, 1n);
    if (rc === 1 && snapshot) activeButtonSources.set(sourceId, BigInt(snapshot.selected_part));
    logEvent('button-key-down -> ' + rc);
    refresh();
  });

  canvas.addEventListener('keyup', (ev) => {
    if (ev.key !== ' ' && ev.key !== 'Enter') return;
    ev.preventDefault();
    releaseButtonSource(keyboardSourceId(ev), 'button-key-up ');
  });

  canvas.addEventListener('blur', () => {
    releaseAllButtonSources();
    drag = null;
  });

  window.addEventListener('blur', () => {
    releaseAllButtonSources();
    drag = null;
  });

  function stopRunLoop() {
    running = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (wasm && handle !== 0n) wasm.wb_set_running(handle, 0n);
  }

  function startRunLoop() {
    if (rafId !== null || !wasm || handle === 0n) return;
    if (snapshot && snapshot.run.failure) {
      logEvent('run blocked: ' + snapshot.run.failure.kind);
      refresh();
      return;
    }
    running = true;
    wasm.wb_set_running(handle, 1n);
    const frame = () => {
      if (!running || !wasm || handle === 0n) { rafId = null; return; }
      wasm.wb_step(handle, BigInt(budget));
      refresh();
      if (snapshot && (snapshot.run.failure || snapshot.run.status.startsWith('halted'))) {
        stopRunLoop();
        refresh();
        logEvent((snapshot.run.failure ? 'failed: ' : 'halted: ') + snapshot.run.status);
        return;
      }
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
    refresh();
  }

  document.getElementById('chip-select').addEventListener('change', async (ev) => {
    if (!wasm) return;
    newSession(ev.target.value);
    wasm.wb_load_led_example(handle);
    logEvent('chip-select ' + chipSlug + '; loading matching demo');
    await fetchDemoFirmware(true);
  });

  document.getElementById('btn-led-example').addEventListener('click', () => {
    if (!wasm || handle === 0n) return;
    invalidateFirmwareOperations();
    drag = null;
    const rc = wasm.wb_load_led_example(handle);
    if (rc === 0) activeButtonSources.clear();
    logEvent('load-led-example -> ' + rc);
    refresh();
  });

  document.getElementById('btn-input-example').addEventListener('click', async () => {
    if (!wasm || handle === 0n) return;
    // Fetch first. Blood commits the replacement scene and firmware together
    // only after a current, successful load; failure leaves the old demo intact.
    await fetchInputFirmware();
  });

  document.getElementById('btn-run').addEventListener('click', async () => {
    if (!wasm || handle === 0n || running) return;
    if (!snapshot || snapshot.run.status === 'idle') {
      wasm.wb_load_led_example(handle);
      await fetchDemoFirmware(true);
      return;
    }
    startRunLoop();
    logEvent('run (budget ' + budget + ' instr/frame)');
  });

  document.getElementById('btn-pause').addEventListener('click', () => {
    if (!wasm || handle === 0n) return;
    stopRunLoop();
    refresh();
    logEvent('pause');
  });

  document.getElementById('btn-step').addEventListener('click', () => {
    if (!wasm || handle === 0n) return;
    stopRunLoop();
    const n = wasm.wb_step(handle, 1n);
    logEvent('step -> ' + n + ' instruction(s)');
    refresh();
  });

  document.getElementById('btn-reset').addEventListener('click', () => {
    if (!wasm || handle === 0n) return;
    const resume = running;
    invalidateFirmwareOperations();
    stopRunLoop();
    drag = null;
    const rc = wasm.wb_reset(handle);
    if (rc === 0) activeButtonSources.clear();
    logEvent('reset -> ' + rc);
    refresh();
    if (resume && rc === 0) startRunLoop();
  });

  document.getElementById('budget-input').addEventListener('change', (ev) => {
    const v = Math.max(1, Math.min(1000000, parseInt(ev.target.value, 10) || 5000));
    budget = v;
    ev.target.value = String(v);
    if (wasm && handle !== 0n) wasm.wb_set_budget(handle, BigInt(v));
    logEvent('budget -> ' + v + ' instr/frame');
  });

  function loadFirmwareBytes(bytes, label, autoStart, operation) {
    if (!isCurrentFirmwareOperation(operation)) {
      logEvent('discard stale firmware ' + label);
      return false;
    }
    stopRunLoop();
    drag = null;
    const b = allocBytes(new Uint8Array(bytes));
    try {
      const rc = wasm.wb_load_firmware(handle, b.ptr, b.len);
      logEvent('load-firmware ' + label + ' -> ' + rc);
      if (rc === 0) {
        activeButtonSources.clear();
        setFirmwareStatus(label + ' · ready', 'ready');
        refresh();
        if (autoStart) startRunLoop();
      } else {
        setFirmwareStatus(label + ' · FAILED (rc=' + rc + ')', 'error');
        refresh();
      }
    } finally {
      freeBytes(b);
    }
    return true;
  }

  async function fetchDemoFirmware(autoStart) {
    if (!wasm || handle === 0n) return;
    const operation = beginFirmwareOperation();
    const dir = chipSlug === 'esp32-c6' ? 'c6' : 'c3';
    const url = '../../build/' + dir + '/firmware.elf';
    setFirmwareStatus('fetching ' + dir + '/firmware.elf…', '');
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const buf = await resp.arrayBuffer();
      loadFirmwareBytes(buf, 'build/' + dir + '/firmware.elf', autoStart, operation);
    } catch (err) {
      if (!isCurrentFirmwareOperation(operation)) return;
      logEvent('demo-firmware fetch failed: ' + err.message);
      setFirmwareStatus('demo fetch failed: ' + err.message, 'error');
    }
  }

  function loadInputDemoBytes(bytes, label, operation) {
    if (!isCurrentFirmwareOperation(operation)) {
      logEvent('discard stale firmware ' + label);
      return false;
    }
    const b = allocBytes(new Uint8Array(bytes));
    let rc;
    try {
      rc = wasm.wb_load_input_demo(handle, b.ptr, b.len);
    } finally {
      freeBytes(b);
    }
    logEvent('load-input-demo ' + label + ' -> ' + rc);
    if (rc === 0) {
      // No animation frame can interleave with the synchronous Blood commit.
      // Stop the old loop only now; failed loads leave it running unchanged.
      stopRunLoop();
      drag = null;
      activeButtonSources.clear();
      setFirmwareStatus(label + ' · ready', 'ready');
    } else {
      setFirmwareStatus(label + ' · FAILED (rc=' + rc + ')', 'error');
    }
    refresh();
    return true;
  }

  async function fetchInputFirmware() {
    if (!wasm || handle === 0n) return;
    const operation = beginFirmwareOperation();
    const dir = chipSlug === 'esp32-c6' ? 'c6' : 'c3';
    const url = '../../build/' + dir + '/input/firmware.elf';
    setFirmwareStatus('fetching ' + dir + '/input/firmware.elf…', '');
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const buf = await resp.arrayBuffer();
      loadInputDemoBytes(buf, 'build/' + dir + '/input/firmware.elf', operation);
    } catch (err) {
      if (!isCurrentFirmwareOperation(operation)) return;
      logEvent('input-firmware fetch failed: ' + err.message);
      setFirmwareStatus('input demo fetch failed: ' + err.message, 'error');
      refresh();
    }
  }

  document.getElementById('firmware-file').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file || !wasm || handle === 0n) return;
    const operation = beginFirmwareOperation();
    try {
      const buf = await file.arrayBuffer();
      loadFirmwareBytes(buf, file.name, true, operation);
    } catch (err) {
      if (!isCurrentFirmwareOperation(operation)) return;
      logEvent('firmware file load failed: ' + err.message);
      setFirmwareStatus('firmware file load failed: ' + err.message, 'error');
    }
  });

  document.getElementById('btn-demo-firmware').addEventListener('click', async () => {
    await fetchDemoFirmware(true);
  });

  document.getElementById('serial-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!wasm || handle === 0n) return;
    const input = document.getElementById('serial-input');
    const bytes = new TextEncoder().encode(input.value);
    if (bytes.length === 0) return;
    const b = allocBytes(bytes);
    let rc;
    try {
      rc = wasm.wb_uart_rx(handle, b.ptr, b.len);
    } finally {
      freeBytes(b);
    }
    logEvent('uart-rx ' + bytes.length + ' byte(s) -> ' + rc);
    // Deliberately no local echo: TX text changes only when firmware runs.
    if (rc === 0) input.value = '';
    refresh();
  });

  // --- Diagram import/export: file hosting only; all parsing, validation,
  // mapping and serialization happen in Blood (src/diagram.blood) ---

  function clearDiagramFileInput(file) {
    const input = document.getElementById('diagram-file');
    // A stale completion may clean up its own selection, but must not erase a
    // newer file choice. Clearing the value also allows same-file retry.
    if (input.files.length === 1 && input.files[0] === file) input.value = '';
  }

  document.getElementById('diagram-file').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file || !wasm || handle === 0n) return;
    const operation = beginDiagramOperation();
    let buf;
    try {
      buf = await file.arrayBuffer();
    } catch (err) {
      if (!isCurrentDiagramOperation(operation)) {
        clearDiagramFileInput(file);
        return;
      }
      logEvent('diagram read failed: ' + err.message);
      clearDiagramFileInput(file);
      refresh();
      return;
    }
    if (!isCurrentDiagramOperation(operation)) {
      logEvent('discard stale diagram ' + file.name);
      clearDiagramFileInput(file);
      return;
    }
    const b = allocBytes(new Uint8Array(buf));
    let rc;
    try {
      rc = wasm.wb_import_diagram(handle, b.ptr, b.len);
    } finally {
      freeBytes(b);
    }
    // rc: 0 ok, -2 rejected (reason appears in the diagnostics panel)
    logEvent('import-diagram ' + file.name + ' -> ' + rc);
    if (rc === 0) {
      invalidateFirmwareOperations();
      activeButtonSources.clear();
      drag = null;
    }
    clearDiagramFileInput(file);
    refresh();
  });

  document.getElementById('btn-export-diagram').addEventListener('click', () => {
    if (!wasm || handle === 0n) return;
    const needed = wasm.wb_export_diagram(handle, 0, 0);
    if (needed === -2n) {
      logEvent('export-diagram rejected; see diagnostics');
      refresh();
      return;
    }
    if (needed >= 0n) return;
    const size = Number(-needed);
    const b = allocBytes(new Uint8Array(size));
    let text = null;
    try {
      const written = wasm.wb_export_diagram(handle, b.ptr, b.len);
      if (written === BigInt(size)) {
        text = new TextDecoder().decode(memory().subarray(b.ptr, b.ptr + size));
      }
    } finally {
      freeBytes(b);
    }
    if (text === null) return;
    logEvent('export-diagram -> ' + size + ' bytes');
    // Download hosting only; the document was produced entirely by Blood.
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  // --- Boot: instantiate the real core, load the wired blinky, and run it ---

  async function boot() {
    try {
      const resp = await fetch('workbench.wasm');
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const bytes = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      wasm = instance.exports;
      wasm.__wasm_call_ctors();
      newSession(chipSlug);
      wasm.wb_set_budget(handle, BigInt(budget));
      const rc = wasm.wb_load_led_example(handle);
      logEvent('wasm core loaded: workbench.wasm (' + bytes.byteLength + ' bytes)');
      logEvent('load-led-example -> ' + rc);
      setBanner('LIVE · Blood/Wasm core (' + chipSlug + ')', 'live');
      refresh();
      await fetchDemoFirmware(true);
      logEvent('blinky demo ready');
    } catch (err) {
      stopRunLoop();
      logEvent('wasm load failed: ' + err.message);
      const mocks = window.MOCK_SNAPSHOTS || {};
      const snap = mocks[chipSlug];
      if (snap) {
        setBanner('WASM UNAVAILABLE · phase 1 mock', 'error');
        render(snap);
        logEvent('falling back to phase-1 mock snapshot for ' + chipSlug);
      } else {
        setBanner('WASM UNAVAILABLE · ' + err.message, 'error');
      }
    }
  }

  boot();
})();
