// Blood ESP32 workbench - minimal browser host for the live Blood/Wasm core.
//
// BOUNDARY (see docs/WEB_ARCHITECTURE.md and web/README.md):
//   - This file ONLY draws snapshot fields and forwards raw DOM/pointer/
//     file events to Blood through the wb_* exports.
//   - It owns NO electrical, wiring, placement, or simulation state:
//     hit-testing, wire validation, circuit solving, new-part placement
//     policy, and CPU/GPIO emulation all live in Blood.
//   - Local state is limited to the opaque core handle, the last full scene
//     snapshot, the latest volatile delta, transient pointer/drag data,
//     display bookkeeping (console text, event window), the theme choice,
//     and run-loop bookkeeping.
//   - Snapshot transport is versioned (protocol 2, see web/src/transport.blood):
//     a full scene snapshot is fetched only when Blood's scene_rev/epoch
//     changes; per-frame deltas carry volatile state plus ONLY the UART
//     bytes, GPIO events, and diagnostics appended since the acknowledged
//     marks, so unchanged history is never resent.
//   - LED glow is a perceptual rendering mapping only. The electrical
//     brightness value in the snapshot always comes from the Blood solver.
//   - The only persisted localStorage key is the theme choice; circuit and
//     simulation state always live in Blood.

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

  // --- Theme hosting (display only) ---
  //
  // Three toggleable themes; Dark graphite is the default. The theme choice
  // is the ONLY localStorage key this shell persists. Canvas palettes are
  // pure rendering data; DOM colors live in style.css under [data-theme].

  const THEME_KEY = 'blood-workbench-theme';
  const THEMES = ['graphite', 'clean', 'modular'];
  const DEFAULT_THEME = 'graphite';

  const THEME_PALETTES = {
    // Dark graphite: charcoal canvas, restrained teal/amber accents,
    // minimal glow, high contrast.
    graphite: {
      bgInner: '#18242a', bgOuter: '#0d1418', grid: 'rgba(104, 137, 153, 0.055)',
      boardShadow: 'rgba(0, 0, 0, .55)', boardShadowBlur: 22, boardShadowOffsetY: 9,
      board0: '#1d5a46', board1: '#123e33', board2: '#0b2b26', boardEdge: '#2f7158',
      boardInner: 'rgba(211, 235, 220, .13)', boardTitle: '#d5e4da',
      hole0: '#b8c2b8', hole1: '#101a19',
      shield0: '#7a858a', shield1: '#4a565c', shield2: '#2c383e', shieldEdge: '#929da1',
      shieldStripe: '#b8a76a', boardText: '#edf2f1', boardSub: '#c3d0d2',
      headerStrip: '#101a1b', headerStripEdge: '#425149',
      usb0: '#aeb9bd', usb1: '#56636a', usb2: '#2b363c', usbEdge: '#c3ccd0',
      usbSlot: '#172128', usbText: '#a9bdb3', powerLed: '#63e6a5', powerGlow: '#42d392',
      pinLabel: '#c6d5cc', pinPad: '#d8b75e', pinGnd: '#aeb8bd', pinHole: '#152027',
      pinStroke: '#6f5c2d', pinHigh: '#ff5f56', pinLow: '#4c8dff', pinHighz: '#6b7684',
      pinGndDrive: '#3f4854', pinGlow: 6, inputHigh: '#f2b84b', inputLow: '#55b8f5',
      wireSignal: '#2bb3a3', wirePart: '#e8b84e', wireGround: '#59646e',
      wireGroundShadow: 'rgba(0, 0, 0, .72)', wireHighlight: 'rgba(255, 255, 255, .24)',
      wireGlow: 0, pending: '#55b8f5',
      lead0: '#3c484f', lead1: '#b8c2c7',
      ledOff0: '#54262b', ledOff1: '#2b151b', ledOff2: '#160e13', ledRgb: '255, 82, 64',
      ledEdge: '#74404a', ledEdgeLit: '#ff9b88', ledBase: '#8b5158',
      ledText: '#a77a80', ledTextLit: '#ffd5ca',
      glow0: '255, 82, 60', glow1: '255, 55, 42', glow2: '255, 40, 30',
      hot0: '255, 244, 224', hot1: '255, 154, 125', hot2: '255, 80, 60',
      res0: '#e0cda7', res1: '#c7ae82', res2: '#8f7652', resEdge: '#6f5d40',
      resBand: '#46515a', resText: '#e2d3b6',
      btn0: '#303b44', btnPressed: '#244c42', btnEdge: '#73818c', btnEdgePressed: '#42d392',
      btnPin: '#c5d0d6', btnPinEdge: '#53616b', btnBar: '#aebac2', btnBarPressed: '#78e3b1',
      btnText: '#d5e0e6',
      term0: '#d5dde1', term1: '#52616b', termHole: '#56656e',
      select: '#55b8f5', mock: '#f2b84b',
    },
    // Clean hardware lab: off-white canvas, subtle navy grid, white devkit,
    // navy text, teal accent, generous spacing (DOM spacing in style.css).
    clean: {
      bgInner: '#fbfcf8', bgOuter: '#eef0e8', grid: 'rgba(28, 43, 74, 0.06)',
      boardShadow: 'rgba(28, 43, 74, .18)', boardShadowBlur: 18, boardShadowOffsetY: 6,
      board0: '#ffffff', board1: '#f4f6f1', board2: '#e6eae0', boardEdge: '#0f766e',
      boardInner: 'rgba(15, 118, 110, .18)', boardTitle: '#1c2b4a',
      hole0: '#c8cfc2', hole1: '#5c6b5f',
      shield0: '#e8ebe4', shield1: '#d3d9cd', shield2: '#b9c2b2', shieldEdge: '#0f766e',
      shieldStripe: '#0f766e', boardText: '#1c2b4a', boardSub: '#4d5f7f',
      headerStrip: '#1c2b4a', headerStripEdge: '#1c2b4a',
      usb0: '#dfe4da', usb1: '#c3cbbd', usb2: '#a7b19f', usbEdge: '#8a9683',
      usbSlot: '#4d5f7f', usbText: '#4d5f7f', powerLed: '#0f766e', powerGlow: '#0f766e',
      pinLabel: '#1c2b4a', pinPad: '#0f766e', pinGnd: '#5c6b5f', pinHole: '#fbfcf8',
      pinStroke: '#0b5349', pinHigh: '#b91c1c', pinLow: '#1d4ed8', pinHighz: '#8494ad',
      pinGndDrive: '#5c6b5f', pinGlow: 0, inputHigh: '#b45309', inputLow: '#1d4ed8',
      wireSignal: '#0f766e', wirePart: '#b45309', wireGround: '#5c6b5f',
      wireGroundShadow: 'rgba(28, 43, 74, .25)', wireHighlight: 'rgba(255, 255, 255, .5)',
      wireGlow: 0, pending: '#0f766e',
      lead0: '#8a9683', lead1: '#5c6b5f',
      ledOff0: '#f3d9d4', ledOff1: '#e5bcb4', ledOff2: '#d6a299', ledRgb: '220, 38, 38',
      ledEdge: '#b91c1c', ledEdgeLit: '#dc2626', ledBase: '#8a9683',
      ledText: '#4d5f7f', ledTextLit: '#b91c1c',
      glow0: '220, 38, 38', glow1: '239, 68, 68', glow2: '248, 113, 113',
      hot0: '255, 251, 235', hot1: '254, 205, 211', hot2: '252, 165, 165',
      res0: '#f5f0e4', res1: '#e7dcc4', res2: '#d3c5a3', resEdge: '#8a7a54',
      resBand: '#1c2b4a', resText: '#1c2b4a',
      btn0: '#ffffff', btnPressed: '#d7efe9', btnEdge: '#0f766e', btnEdgePressed: '#0b5349',
      btnPin: '#e8ebe4', btnPinEdge: '#8a9683', btnBar: '#4d5f7f', btnBarPressed: '#0f766e',
      btnText: '#1c2b4a',
      term0: '#ffffff', term1: '#0f766e', termHole: '#4d5f7f',
      select: '#0f766e', mock: '#b45309',
    },
    // Bright modular: light gray workspace canvas, compact tiles (DOM),
    // controlled signal (blue) / device (amber) colors.
    modular: {
      bgInner: '#f2f4f6', bgOuter: '#e4e7ea', grid: 'rgba(31, 41, 51, 0.06)',
      boardShadow: 'rgba(31, 41, 51, .20)', boardShadowBlur: 14, boardShadowOffsetY: 4,
      board0: '#3b4754', board1: '#2f3a45', board2: '#232c35', boardEdge: '#2f6fed',
      boardInner: 'rgba(255, 255, 255, .10)', boardTitle: '#f5f7f9',
      hole0: '#aeb8c2', hole1: '#1f2933',
      shield0: '#9aa7b4', shield1: '#7b8794', shield2: '#52606d', shieldEdge: '#c3cdd6',
      shieldStripe: '#f2b84b', boardText: '#ffffff', boardSub: '#c3cdd6',
      headerStrip: '#1f2933', headerStripEdge: '#52606d',
      usb0: '#c3cdd6', usb1: '#9aa7b4', usb2: '#7b8794', usbEdge: '#e4e7ea',
      usbSlot: '#1f2933', usbText: '#c3cdd6', powerLed: '#2f6fed', powerGlow: '#2f6fed',
      pinLabel: '#e4e7ea', pinPad: '#f2b84b', pinGnd: '#9aa7b4', pinHole: '#1f2933',
      pinStroke: '#7b8794', pinHigh: '#e12d39', pinLow: '#2f6fed', pinHighz: '#9aa7b4',
      pinGndDrive: '#7b8794', pinGlow: 0, inputHigh: '#b7791f', inputLow: '#2f6fed',
      wireSignal: '#2f6fed', wirePart: '#b7791f', wireGround: '#52606d',
      wireGroundShadow: 'rgba(31, 41, 51, .30)', wireHighlight: 'rgba(255, 255, 255, .35)',
      wireGlow: 0, pending: '#2f6fed',
      lead0: '#52606d', lead1: '#9aa7b4',
      ledOff0: '#5b3a3e', ledOff1: '#42292d', ledOff2: '#2e1d20', ledRgb: '225, 45, 57',
      ledEdge: '#7b8794', ledEdgeLit: '#e12d39', ledBase: '#9aa7b4',
      ledText: '#52606d', ledTextLit: '#b91c1c',
      glow0: '225, 45, 57', glow1: '230, 70, 80', glow2: '240, 100, 110',
      hot0: '255, 244, 224', hot1: '255, 170, 150', hot2: '255, 90, 70',
      res0: '#f2b84b', res1: '#d9a43b', res2: '#b7791f', resEdge: '#7b5a18',
      resBand: '#1f2933', resText: '#1f2933',
      btn0: '#e4e7ea', btnPressed: '#c9d8f5', btnEdge: '#2f6fed', btnEdgePressed: '#1d4ed8',
      btnPin: '#f5f7f9', btnPinEdge: '#7b8794', btnBar: '#52606d', btnBarPressed: '#2f6fed',
      btnText: '#1f2933',
      term0: '#f5f7f9', term1: '#2f6fed', termHole: '#52606d',
      select: '#2f6fed', mock: '#b7791f',
    },
  };

  function isThemeName(value) {
    return THEMES.includes(value);
  }

  function validateSnapshot(s) {
    if (!s || typeof s !== 'object') throw new Error('snapshot is not an object');
    for (const k of ['transport', 'mock', 'epoch', 'scene_rev', 'chip', 'board', 'pins', 'parts', 'wires',
      'selected_part', 'pending_wire', 'catalog', 'run', 'uart', 'uart_bytes', 'uart_seq', 'diagnostics',
      'diag_rev', 'circuit', 'uart_baud', 'gpio_events', 'gpio_seq']) {
      if (!(k in s)) throw new Error('snapshot missing field: ' + k);
    }
    if (s.transport !== 2) throw new Error('unsupported snapshot transport: ' + s.transport);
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
      if (!Array.isArray(p.properties)) throw new Error('part properties must be an array');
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
    if (!s.circuit || typeof s.circuit.summary !== 'string' || typeof s.circuit.issue_count !== 'number') {
      throw new Error('snapshot circuit summary has an invalid shape');
    }
    if (s.uart_baud !== null && typeof s.uart_baud !== 'number') {
      throw new Error('snapshot uart_baud must be null or a number');
    }
    return s;
  }

  function validateDelta(d) {
    if (!d || typeof d !== 'object') throw new Error('delta is not an object');
    for (const k of ['transport', 'epoch', 'scene_rev', 'run', 'pins', 'parts', 'selected_part',
      'pending_wire', 'uart_seq', 'uart_reset', 'uart_text', 'uart_delta', 'uart_delta_bytes',
      'gpio_seq', 'gpio_truncated', 'gpio_events', 'diag_rev', 'diagnostics', 'circuit', 'uart_baud']) {
      if (!(k in d)) throw new Error('delta missing field: ' + k);
    }
    if (d.transport !== 2) throw new Error('unsupported delta transport: ' + d.transport);
    if (!Array.isArray(d.pins) || !Array.isArray(d.parts) || !Array.isArray(d.gpio_events)) {
      throw new Error('delta pins/parts/gpio_events must be arrays');
    }
    if (typeof d.uart_delta !== 'string' || typeof d.uart_text !== 'string' ||
      typeof d.uart_reset !== 'boolean' || typeof d.uart_seq !== 'number') {
      throw new Error('delta uart fields have an invalid shape');
    }
    if (d.diagnostics !== null && !Array.isArray(d.diagnostics)) {
      throw new Error('delta diagnostics must be null or an array');
    }
    return d;
  }

  const pure = {
    ledColor, ledLevel, pinColor, validateSnapshot, validateDelta,
    THEME_KEY, THEMES, DEFAULT_THEME, THEME_PALETTES, isThemeName,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (typeof globalThis !== 'undefined') globalThis.WorkbenchShellPure = pure;

  if (typeof document === 'undefined') return; // node: helpers only

  // --- Display state + opaque core handle only ---

  let wasm = null;
  let handle = 0n;
  let chipSlug = 'esp32-c3';
  // Full scene snapshot (geometry/catalog/wiring) and latest volatile state.
  let scene = null;
  let vol = null;
  // Acknowledged transport marks (all stay below 2^53 by Blood construction).
  const ack = { uartOffset: 0, gpioAfter: 0, diagRev: 0, sceneRev: 0, epoch: -1 };
  // Display bookkeeping only: accumulated console text and the rolling
  // window of recent GPIO events rendered in the DOM.
  let uartText = '';
  let gpioWindow = [];
  const GPIO_WINDOW = 4;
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
  const eventLog = [];
  let catalogSignature = '';
  let diagnosticsSignature = '';
  let eventsSignature = '';
  let theme = DEFAULT_THEME;
  let pal = THEME_PALETTES[DEFAULT_THEME];

  const canvas = document.getElementById('board-canvas');
  const ctx = canvas.getContext('2d');

  // --- Theme selector: the only persisted host preference ---

  function readStoredTheme() {
    try {
      const value = window.localStorage.getItem(THEME_KEY);
      return isThemeName(value) ? value : null;
    } catch {
      return null;
    }
  }

  function applyTheme(name) {
    theme = isThemeName(name) ? name : DEFAULT_THEME;
    pal = THEME_PALETTES[theme];
    document.documentElement.dataset.theme = theme;
    const selector = document.getElementById('theme-select');
    if (selector && selector.value !== theme) selector.value = theme;
  }

  function initTheme() {
    applyTheme(readStoredTheme() || DEFAULT_THEME);
    const selector = document.getElementById('theme-select');
    if (!selector) return;
    selector.addEventListener('change', (ev) => {
      const value = ev.target.value;
      if (!isThemeName(value)) return;
      try {
        window.localStorage.setItem(THEME_KEY, value);
      } catch {
        // Private mode: the theme still applies for this session.
      }
      applyTheme(value);
      refresh();
    });
  }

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

  // Two-call buffer protocol shared by the full and delta snapshot exports:
  // empty out -> negated needed size, then fetch into an allocated buffer.
  function callJson(exportFn, args) {
    const needed = exportFn(...args, 0, 0);
    if (needed >= 0n) return null;
    const size = Number(-needed);
    const buf = allocBytes(new Uint8Array(size));
    try {
      const written = exportFn(...args, buf.ptr, buf.len);
      if (written !== BigInt(size)) return null;
      return JSON.parse(new TextDecoder().decode(memory().subarray(buf.ptr, buf.ptr + size)));
    } finally {
      freeBytes(buf);
    }
  }

  function fetchFullSnapshot() {
    if (!wasm || handle === 0n) return null;
    const snap = callJson(wasm.wb_snapshot_json, [handle, BigInt(cursor.x), BigInt(cursor.y)]);
    if (!snap) return null;
    applyFullSnapshot(snap);
    return snap;
  }

  function fetchDelta() {
    if (!wasm || handle === 0n || !scene) return null;
    const d = callJson(wasm.wb_snapshot_delta_json, [
      handle, BigInt(cursor.x), BigInt(cursor.y),
      BigInt(ack.uartOffset), BigInt(ack.gpioAfter), BigInt(ack.diagRev),
    ]);
    if (!d) return null;
    return validateDelta(d);
  }

  // --- Snapshot application: full scene vs incremental delta ---

  function applyFullSnapshot(snap) {
    validateSnapshot(snap);
    scene = snap;
    vol = {
      run: snap.run,
      pins: snap.pins.map((p) => ({ id: p.id, drive: p.drive, input_level: p.input_level })),
      parts: snap.parts.map((p) => ({
        id: p.id, label: p.label, brightness: p.brightness, pressed: p.pressed,
      })),
      selected_part: snap.selected_part,
      pending_wire: snap.pending_wire,
      circuit: snap.circuit,
      uart_baud: snap.uart_baud,
    };
    ack.uartOffset = snap.uart_seq;
    ack.gpioAfter = snap.gpio_seq;
    ack.diagRev = snap.diag_rev;
    ack.sceneRev = snap.scene_rev;
    ack.epoch = snap.epoch;
    uartText = snap.uart;
    gpioWindow = (snap.gpio_events || []).slice(-GPIO_WINDOW);
    syncUartDom();
    syncDiagnosticsDom(snap.diagnostics);
    syncGpioDom();
    render();
  }

  function applyDelta(d) {
    // The delta's pin/part entries have exactly the volatile projection
    // shape, so the shell replaces its display copies wholesale; it never
    // writes individual electrical state fields.
    vol.run = d.run;
    vol.pins = d.pins;
    vol.parts = d.parts;
    vol.selected_part = d.selected_part;
    vol.pending_wire = d.pending_wire;
    vol.circuit = d.circuit;
    vol.uart_baud = d.uart_baud;
    ack.sceneRev = d.scene_rev;
    // UART history: replace on reset, append the exact suffix otherwise.
    // Blood guarantees the appended text rebuilds its full lossy rendering.
    if (d.uart_reset) uartText = d.uart_text;
    else if (d.uart_delta) uartText += d.uart_delta;
    ack.uartOffset = d.uart_seq;
    syncUartDom();
    // GPIO history: append only events newer than the acknowledged mark.
    if (d.gpio_events.length) {
      gpioWindow = gpioWindow.concat(d.gpio_events).slice(-GPIO_WINDOW);
    }
    ack.gpioAfter = d.gpio_seq;
    syncGpioDom();
    // Diagnostics are change-driven: null means "unchanged, do not resend".
    if (d.diagnostics !== null) syncDiagnosticsDom(d.diagnostics);
    ack.diagRev = d.diag_rev;
    syncStatusLabels();
    render();
  }

  function refresh() {
    if (!wasm || handle === 0n) return;
    if (!scene) { fetchFullSnapshot(); return; }
    const d = fetchDelta();
    if (!d) return;
    // Epoch restart (firmware load/reset), scene mutation, or lost GPIO
    // history all require a full scene resync from Blood.
    if (d.epoch !== ack.epoch || d.scene_rev !== ack.sceneRev || d.gpio_truncated) {
      fetchFullSnapshot();
      return;
    }
    applyDelta(d);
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
    scene = null;
    vol = null;
    ack.uartOffset = 0;
    ack.gpioAfter = 0;
    ack.diagRev = 0;
    ack.sceneRev = 0;
    ack.epoch = -1;
    uartText = '';
    gpioWindow = [];
    catalogSignature = '';
    diagnosticsSignature = '';
    eventsSignature = '';
    syncUartDom();
    syncDiagnosticsDom([]);
    syncGpioDom();
    refresh();
  }

  // --- DOM sync helpers (display bookkeeping only) ---

  function syncUartDom() {
    const consoleEl = document.getElementById('uart-console');
    if (consoleEl.textContent !== uartText) {
      consoleEl.textContent = uartText;
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }
  }

  function syncDiagnosticsDom(diags) {
    const next = JSON.stringify(diags);
    if (next === diagnosticsSignature) return;
    diagnosticsSignature = next;
    const el = document.getElementById('diagnostics');
    el.textContent = '';
    for (const d of diags) {
      const li = document.createElement('li');
      li.textContent = d;
      el.appendChild(li);
    }
  }

  function syncGpioDom() {
    const next = JSON.stringify(gpioWindow);
    if (next === eventsSignature) return;
    eventsSignature = next;
    const events = document.getElementById('gpio-events');
    events.textContent = '';
    for (const ev of gpioWindow) {
      const li = document.createElement('li');
      li.className = ev.high ? 'high' : 'low';
      li.title = 'sequence #' + ev.seq;
      li.textContent = 'GPIO' + ev.pin + ' -> ' + (ev.high ? 'HIGH' : 'LOW');
      events.appendChild(li);
    }
  }

  // Truthful status labels derived from the Blood snapshot: the baud rate is
  // shown only when the core model configures one, and the circuit summary is
  // Blood's modeled-subset report, never a hard-coded electrical OK.
  function syncStatusLabels() {
    if (!vol) return;
    const baud = document.getElementById('uart-baud');
    if (baud) {
      baud.textContent = (vol.uart_baud === null || vol.uart_baud === undefined)
        ? 'baud unmodeled'
        : vol.uart_baud + ' baud';
    }
    const summary = document.getElementById('circuit-summary');
    if (summary && vol.circuit) summary.textContent = vol.circuit.summary;
  }

  // --- Canvas rendering: snapshot fields + theme palette only ---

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
    bg.addColorStop(0, pal.bgInner);
    bg.addColorStop(1, pal.bgOuter);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = pal.grid;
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

  function drawWires(s, v) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const w of s.wires) {
      traceWire(w);
      if (w.role === 'ground') {
        ctx.shadowBlur = 0;
        ctx.strokeStyle = pal.wireGroundShadow;
        ctx.lineWidth = 8;
        ctx.stroke();
        traceWire(w);
        ctx.strokeStyle = pal.wireGround;
        ctx.lineWidth = 3;
        ctx.stroke();
      } else {
        const color = w.role === 'signal' ? pal.wireSignal : pal.wirePart;
        ctx.shadowColor = color;
        ctx.shadowBlur = pal.wireGlow;
        ctx.strokeStyle = color;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.shadowBlur = 0;
        traceWire(w);
        ctx.strokeStyle = pal.wireHighlight;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (v.pending_wire) {
      const p = v.pending_wire;
      ctx.setLineDash([8, 6]);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = pal.pending;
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
    ctx.shadowColor = pal.boardShadow;
    ctx.shadowBlur = pal.boardShadowBlur;
    ctx.shadowOffsetY = pal.boardShadowOffsetY;
    roundedRectPath(b.x, b.y, b.w, b.h, 13);
    const pcb = ctx.createLinearGradient(b.x, b.y, b.x + b.w, b.y + b.h);
    pcb.addColorStop(0, pal.board0);
    pcb.addColorStop(0.55, pal.board1);
    pcb.addColorStop(1, pal.board2);
    ctx.fillStyle = pcb;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = pal.boardEdge;
    ctx.lineWidth = 2;
    ctx.stroke();

    roundedRectPath(b.x + 9, b.y + 9, b.w - 18, b.h - 18, 8);
    ctx.strokeStyle = pal.boardInner;
    ctx.lineWidth = 1;
    ctx.stroke();

    for (const [hx, hy] of [[b.x + 16, b.y + 16], [b.x + b.w - 16, b.y + 16],
      [b.x + 16, b.y + b.h - 16], [b.x + b.w - 16, b.y + b.h - 16]]) {
      ctx.beginPath(); ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.fillStyle = pal.hole0; ctx.fill();
      ctx.beginPath(); ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = pal.hole1; ctx.fill();
    }

    ctx.fillStyle = pal.boardTitle;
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
    shield.addColorStop(0, pal.shield0);
    shield.addColorStop(0.45, pal.shield1);
    shield.addColorStop(1, pal.shield2);
    ctx.fillStyle = shield;
    ctx.fill();
    ctx.strokeStyle = pal.shieldEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.strokeStyle = pal.shieldStripe;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mx + 12, my + 10);
    ctx.lineTo(mx + mw - 12, my + 10);
    ctx.lineTo(mx + mw - 12, my + 17);
    ctx.lineTo(mx + 12, my + 17);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = pal.boardText;
    ctx.font = '700 17px ui-sans-serif, system-ui';
    ctx.fillText(b.label, mx + mw / 2, my + 43);
    ctx.fillStyle = pal.boardSub;
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText('BLOOD RISC-V · EMULATED', mx + mw / 2, my + 59);

    // Header strips are derived from snapshot pin positions.
    const gpioPins = s.pins.filter((p) => p.id !== 'gnd');
    const minY = Math.min(...gpioPins.map((p) => p.y)) - 11;
    const maxY = Math.max(...gpioPins.map((p) => p.y)) + 11;
    for (const x of [b.x - 7, b.x + b.w - 7]) {
      roundedRectPath(x, minY, 14, maxY - minY, 3);
      ctx.fillStyle = pal.headerStrip;
      ctx.fill();
      ctx.strokeStyle = pal.headerStripEdge;
      ctx.stroke();
    }

    // USB connector and power indicator.
    const ux = b.x + b.w / 2 - 31;
    const uy = b.y + b.h - 39;
    roundedRectPath(ux, uy, 62, 31, 4);
    const metal = ctx.createLinearGradient(ux, uy, ux, uy + 31);
    metal.addColorStop(0, pal.usb0);
    metal.addColorStop(0.5, pal.usb1);
    metal.addColorStop(1, pal.usb2);
    ctx.fillStyle = metal;
    ctx.fill();
    ctx.strokeStyle = pal.usbEdge;
    ctx.stroke();
    roundedRectPath(ux + 8, uy + 7, 46, 17, 2);
    ctx.fillStyle = pal.usbSlot;
    ctx.fill();
    ctx.fillStyle = pal.usbText;
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText('UART0 · USB', b.x + b.w / 2, uy - 7);
    ctx.shadowColor = pal.powerGlow;
    ctx.shadowBlur = 9;
    ctx.beginPath(); ctx.arc(b.x + 27, b.y + b.h - 27, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = pal.powerLed; ctx.fill();
    ctx.restore();
  }

  function driveColor(drive) {
    switch (drive) {
      case 'high': return pal.pinHigh;
      case 'low': return pal.pinLow;
      case 'gnd': return pal.pinGndDrive;
      default: return pal.pinHighz;
    }
  }

  function drawPins(s, v) {
    const b = s.board;
    const states = new Map(v.pins.map((p) => [p.id, p]));
    ctx.save();
    ctx.font = '9px ui-monospace, monospace';
    for (const pin of s.pins) {
      const st = states.get(pin.id);
      const drive = st ? st.drive : 'highz';
      const inputLevel = st ? st.input_level : null;
      const left = pin.x <= b.x + b.w / 2;
      ctx.fillStyle = pal.pinLabel;
      ctx.textAlign = left ? 'left' : 'right';
      ctx.fillText(pin.label, pin.x + (left ? 11 : -11), pin.y + 3);

      if (drive === 'high' || drive === 'low') {
        ctx.shadowColor = driveColor(drive);
        ctx.shadowBlur = pal.pinGlow;
      } else {
        ctx.shadowBlur = 0;
      }
      ctx.beginPath(); ctx.arc(pin.x, pin.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = pin.id === 'gnd' ? pal.pinGnd : pal.pinPad;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = drive === 'high' || drive === 'low' ? driveColor(drive) : pal.pinStroke;
      ctx.lineWidth = drive === 'high' || drive === 'low' ? 2 : 1;
      ctx.stroke();
      ctx.beginPath(); ctx.arc(pin.x, pin.y, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = pal.pinHole;
      ctx.fill();
      if (inputLevel === true || inputLevel === false) {
        ctx.beginPath(); ctx.arc(pin.x, pin.y, 9, 0, Math.PI * 2);
        ctx.strokeStyle = inputLevel ? pal.inputHigh : pal.inputLow;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function strokeLead(x1, y1, x2, y2) {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.strokeStyle = pal.lead0; ctx.lineWidth = 5; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.strokeStyle = pal.lead1; ctx.lineWidth = 2.5; ctx.stroke();
  }

  function ledDomePath(x, y) {
    ctx.beginPath();
    ctx.moveTo(x - 26, y + 22);
    ctx.bezierCurveTo(x - 26, y - 12, x - 15, y - 34, x, y - 34);
    ctx.bezierCurveTo(x + 15, y - 34, x + 26, y - 12, x + 26, y + 22);
    ctx.closePath();
  }

  function drawLed(part, state, selected) {
    const x = part.x;
    const y = part.y;
    const brightness = state ? state.brightness : 0;
    const label = state ? state.label : part.label;
    const level = ledLevel(brightness);
    const anode = part.terminals.find((t) => t.terminal === 'anode');
    const cathode = part.terminals.find((t) => t.terminal === 'cathode');
    if (anode) strokeLead(anode.x, anode.y, x - 12, y + 22);
    if (cathode) strokeLead(cathode.x, cathode.y, x + 12, y + 22);

    if (level > 0.005) {
      const radius = 72 + 38 * level;
      const glow = ctx.createRadialGradient(x, y - 4, 3, x, y - 4, radius);
      glow.addColorStop(0, 'rgba(' + pal.glow0 + ', ' + (0.48 * level).toFixed(3) + ')');
      glow.addColorStop(0.28, 'rgba(' + pal.glow1 + ', ' + (0.25 * level).toFixed(3) + ')');
      glow.addColorStop(1, 'rgba(' + pal.glow2 + ', 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(x - radius, y - 4 - radius, radius * 2, radius * 2);
    }

    ledDomePath(x, y);
    const off = ctx.createLinearGradient(x - 25, y - 30, x + 25, y + 22);
    off.addColorStop(0, pal.ledOff0);
    off.addColorStop(0.55, pal.ledOff1);
    off.addColorStop(1, pal.ledOff2);
    ctx.fillStyle = off;
    ctx.fill();
    if (level > 0.005) {
      ledDomePath(x, y);
      const alpha = 0.10 + 0.90 * level;
      ctx.fillStyle = 'rgba(' + pal.ledRgb + ', ' + alpha.toFixed(3) + ')';
      ctx.fill();
      const hot = ctx.createRadialGradient(x - 9, y - 13, 1, x - 4, y - 7, 38);
      hot.addColorStop(0, 'rgba(' + pal.hot0 + ', ' + (0.88 * level).toFixed(3) + ')');
      hot.addColorStop(0.35, 'rgba(' + pal.hot1 + ', ' + (0.42 * level).toFixed(3) + ')');
      hot.addColorStop(1, 'rgba(' + pal.hot2 + ', 0)');
      ledDomePath(x, y);
      ctx.fillStyle = hot;
      ctx.fill();
    }
    ledDomePath(x, y);
    ctx.strokeStyle = selected ? pal.select : (level > 0.05 ? pal.ledEdgeLit : pal.ledEdge);
    ctx.lineWidth = selected ? 2.5 : 1.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 29, y + 23); ctx.lineTo(x + 29, y + 23);
    ctx.strokeStyle = selected ? pal.select : pal.ledBase;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = level > 0.05 ? pal.ledTextLit : pal.ledText;
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(label + ' · ' + brightness + '/1000', x, y - 45);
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
    body.addColorStop(0, pal.res0);
    body.addColorStop(0.45, pal.res1);
    body.addColorStop(1, pal.res2);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = selected ? pal.select : pal.resEdge;
    ctx.lineWidth = selected ? 2.5 : 1.4;
    ctx.stroke();
    ctx.save();
    roundedRectPath(x - part.w / 2, y - part.h / 2, part.w, part.h, 9);
    ctx.clip();
    // Neutral decorative bands; the actual value always comes from Blood's label.
    for (const [dx, width] of [[-24, 7], [-7, 7], [12, 7], [29, 5]]) {
      ctx.fillStyle = pal.resBand;
      ctx.fillRect(x + dx, y - part.h / 2, width, part.h);
    }
    ctx.restore();
    ctx.fillStyle = pal.resText;
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(part.label.replace('ohm', 'Ω'), x, y - part.h / 2 - 11);
  }

  function drawButton(part, state, selected) {
    const x = part.x;
    const y = part.y;
    const pressed = state ? state.pressed : false;
    const label = state ? state.label : part.label;
    const a = part.terminals.find((t) => t.terminal === 'a');
    const b = part.terminals.find((t) => t.terminal === 'b');
    if (a) strokeLead(a.x, a.y, x - part.w / 2, y);
    if (b) strokeLead(b.x, b.y, x + part.w / 2, y);
    roundedRectPath(x - part.w / 2, y - part.h / 2, part.w, part.h, 10);
    ctx.fillStyle = pressed ? pal.btnPressed : pal.btn0;
    ctx.fill();
    ctx.strokeStyle = selected ? pal.select : (pressed ? pal.btnEdgePressed : pal.btnEdge);
    ctx.lineWidth = selected || pressed ? 2.5 : 1.5;
    ctx.stroke();
    for (const dx of [-17, 17]) {
      ctx.beginPath(); ctx.arc(x + dx, y + 9, 5, 0, Math.PI * 2);
      ctx.fillStyle = pal.btnPin; ctx.fill();
      ctx.strokeStyle = pal.btnPinEdge; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(x - 20, y - 8 + (pressed ? 7 : 0));
    ctx.lineTo(x + 20, y - 8 + (pressed ? 7 : 0));
    ctx.strokeStyle = pressed ? pal.btnBarPressed : pal.btnBar;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = pal.btnText;
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(label, x, y - part.h / 2 - 11);
  }

  function drawParts(s, v) {
    const states = new Map(v.parts.map((p) => [p.id, p]));
    ctx.save();
    ctx.lineCap = 'round';
    for (const part of s.parts) {
      const state = states.get(part.id);
      const selected = v.selected_part === part.id;
      if (part.kind === 'led') drawLed(part, state, selected);
      else if (part.kind === 'resistor') drawResistor(part, selected);
      else if (part.kind === 'button') drawButton(part, state, selected);
      if (selected) {
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = pal.select;
        ctx.lineWidth = 1;
        roundedRectPath(part.x - part.w / 2 - 8, part.y - part.h / 2 - 8, part.w + 16, part.h + 16, 8);
        ctx.stroke();
        ctx.restore();
      }
      for (const t of part.terminals) {
        ctx.beginPath(); ctx.arc(t.x, t.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = pal.term0; ctx.fill();
        ctx.strokeStyle = selected ? pal.select : pal.term1; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath(); ctx.arc(t.x, t.y, 1.7, 0, Math.PI * 2);
        ctx.fillStyle = pal.termHole; ctx.fill();
      }
    }
    ctx.restore();
  }

  function render() {
    if (!scene || !vol) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawBackground();
    drawWires(scene, vol);
    drawBoard(scene);
    drawPins(scene, vol);
    drawParts(scene, vol);
    if (scene.mock) {
      ctx.fillStyle = pal.mock;
      ctx.font = '600 13px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('MOCK SNAPSHOT · LAYOUT ONLY · NO SIMULATION', canvas.width / 2, 24);
    }
    renderPanels();
  }

  function renderPanels() {
    if (!scene || !vol) return;
    const s = scene;
    const v = vol;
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
    runStatus.textContent = v.run.status;
    const runClass = v.run.running ? ' running' : (v.run.status === 'failed' ? ' error' : (v.run.status.startsWith('halted') ? ' halted' : ''));
    runStatus.className = 'status-pill' + runClass;
    document.getElementById('btn-run').textContent = v.run.running ? '● Running' : '▶ Run';
    document.getElementById('status-pc').textContent =
      v.run.pc === 0 ? '-' : '0x' + Number(v.run.pc).toString(16);
    document.getElementById('status-instructions').textContent = String(v.run.instructions);
    document.getElementById('status-state').textContent = v.run.status;

    syncStatusLabels();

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

  // Catalog clicks forward only the kind: the placement position policy and
  // Button selection live in Blood (wb_place_part, web/src/placement.blood).
  function onCatalogClick(kind) {
    if (!wasm || handle === 0n) return;
    const id = withString(kind, (p, n) => wasm.wb_place_part(handle, p, n));
    logEvent('add-part ' + kind + ' -> ' + id);
    refresh();
  }

  canvas.addEventListener('pointerdown', (ev) => {
    if (!wasm || handle === 0n) return;
    const p = canvasPoint(ev);
    cursor = p;
    canvas.setPointerCapture(ev.pointerId);
    const ref = hitTerminal(p.x, p.y);
    if (ref !== null) {
      if (vol && vol.pending_wire) {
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
      const part = scene && scene.parts.find((item) => item.id === Number(partId));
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
    if (rc === 1 && vol) activeButtonSources.set(sourceId, BigInt(vol.selected_part));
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
    if (vol && vol.run.failure) {
      logEvent('run blocked: ' + vol.run.failure.kind);
      refresh();
      return;
    }
    running = true;
    wasm.wb_set_running(handle, 1n);
    const frame = () => {
      if (!running || !wasm || handle === 0n) { rafId = null; return; }
      wasm.wb_step(handle, BigInt(budget));
      refresh();
      if (vol && (vol.run.failure || vol.run.status.startsWith('halted'))) {
        stopRunLoop();
        refresh();
        logEvent((vol.run.failure ? 'failed: ' : 'halted: ') + vol.run.status);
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
    if (!vol || vol.run.status === 'idle') {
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
    initTheme();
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
        applyFullSnapshot(snap);
        logEvent('falling back to phase-1 mock snapshot for ' + chipSlug);
      } else {
        setBanner('WASM UNAVAILABLE · ' + err.message, 'error');
      }
    }
  }

  boot();
})();
