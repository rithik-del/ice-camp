(() => {
  'use strict';

  // Fixed logical playfield dimensions (16:9 exact)
  const WORLD_W = 960;
  const WORLD_H = 540;
  const CAMP_X = WORLD_W * 0.5;
  const CAMP_Y = 278;
  const PLAY_BOUNDS = {
    minX: 62,
    maxX: WORLD_W - 62,
    minY: 66,
    maxY: WORLD_H - 62,
  };
  const MAX_FUEL_CARRY = 4;
  const INTERACT_REACH = 58; // Shared range for both keyboard (E/Space) and pointer click actions
  const STOKE_REACH = 86;
  const BEST_KEY = 'g0155_ice_camp_best';

  // Canonical control bindings mapped to shared actions
  const CONTROL_BINDINGS = Object.freeze({
    move: { keys: ['WASD', 'Arrows'], pointer: 'Drag on canvas' },
    interact: { keys: ['E', 'Space'], pointer: 'Click object' },
    stoke: { keys: ['F'], pointer: 'Click campfire' },
    sprint: { keys: ['Shift'], pointer: '—' },
    pause: { keys: ['P', 'Esc'], pointer: 'Pause button' },
    retry: { keys: ['R'], pointer: 'Retry button' },
    mute: { keys: ['M'], pointer: 'Mute button' },
  });

  const prefersReducedMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // DOM references
  const stage = document.getElementById('stage');
  const canvasFrame = document.getElementById('canvasFrame');
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  const coldVignette = document.getElementById('coldVignette');

  const heatCard = document.getElementById('heatCard');
  const heatBar = document.getElementById('heatBar');
  const heatValue = document.getElementById('heatValue');
  const fireBar = document.getElementById('fireBar');
  const fireValue = document.getElementById('fireValue');
  const fuelCount = document.getElementById('fuelCount');
  const supplyCount = document.getElementById('supplyCount');
  const goalValue = document.getElementById('goalValue');
  const timeValue = document.getElementById('timeValue');
  const scoreValue = document.getElementById('scoreValue');
  const windBadge = document.getElementById('windBadge');
  const windText = document.getElementById('windText');
  const pointerReadout = document.getElementById('pointerReadout');

  const startOverlay = document.getElementById('startOverlay');
  const pauseOverlay = document.getElementById('pauseOverlay');
  const gameOverOverlay = document.getElementById('gameOverOverlay');
  const startBtn = document.getElementById('startBtn');
  const pauseBtn = document.getElementById('pauseBtn');
  const resumeBtn = document.getElementById('resumeBtn');
  const pauseRestartBtn = document.getElementById('pauseRestartBtn');
  const nextLevelBtn = document.getElementById('nextLevelBtn');
  const restartBtn = document.getElementById('restartBtn');
  const retryBarBtn = document.getElementById('retryBarBtn');
  const muteBtn = document.getElementById('muteBtn');
  const muteIconOn = document.getElementById('muteIconOn');
  const muteIconOff = document.getElementById('muteIconOff');

  const endKicker = document.getElementById('endKicker');
  const gameOverHeading = document.getElementById('gameOverHeading');
  const endReason = document.getElementById('endReason');
  const endTime = document.getElementById('endTime');
  const endSupplies = document.getElementById('endSupplies');
  const endScore = document.getElementById('endScore');
  const endBest = document.getElementById('endBest');

  const view = {
    cssW: WORLD_W,
    cssH: WORLD_H,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    scaleX: 1,
    scaleY: 1,
  };

  // Optional procedural Web Audio (safe fallback if unavailable)
  const audio = {
    ctx: null,
    muted: false,
    lastPulse: 0,
    unlock() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        return;
      }
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
      } catch (_) {
        this.ctx = null;
      }
    },
    tone(freq, endFreq, duration, type, volume) {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      try {
        const now = this.ctx.currentTime;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = type || 'sine';
        osc.frequency.setValueAtTime(freq, now);
        if (endFreq !== freq) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
        }
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(volume, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.02);
      } catch (_) {
        // Ignore transient audio errors
      }
    },
    pickup(kind) {
      if (kind === 'coal') {
        this.tone(240, 390, 0.14, 'triangle', 0.075);
      } else if (kind === 'supply') {
        this.tone(420, 620, 0.15, 'sine', 0.07);
        setTimeout(() => this.tone(620, 810, 0.16, 'sine', 0.055), 55);
      } else if (kind === 'flare' || kind === 'lantern') {
        this.tone(520, 880, 0.24, 'triangle', 0.075);
      } else {
        this.tone(190, 265, 0.1, 'triangle', 0.065);
      }
    },
    stoke() {
      this.tone(160, 420, 0.18, 'triangle', 0.085);
      this.tone(360, 640, 0.14, 'sine', 0.04);
    },
    tutorialDone() {
      this.tone(440, 554, 0.14, 'triangle', 0.07);
      setTimeout(() => this.tone(554, 660, 0.16, 'triangle', 0.07), 90);
      setTimeout(() => this.tone(660, 880, 0.26, 'sine', 0.075), 185);
    },
    gustAlert() {
      this.tone(195, 130, 0.34, 'sine', 0.055);
    },
    lowHeatPulse(nowSec) {
      if (nowSec - this.lastPulse < 1.15) return;
      this.lastPulse = nowSec;
      this.tone(140, 108, 0.18, 'sine', 0.045);
    },
    gameOver() {
      this.tone(280, 110, 0.48, 'triangle', 0.08);
    },
  };

  function loadBestScore() {
    try {
      const raw = window.localStorage.getItem(BEST_KEY);
      const parsed = Number.parseInt(raw || '0', 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch (_) {
      return 0;
    }
  }

  function saveBestScore(value) {
    try {
      window.localStorage.setItem(BEST_KEY, String(Math.floor(value)));
    } catch (_) {
      // Ignore storage failures
    }
  }

  function createRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function cloneShape(shape) {
    if (shape.type === 'circle') {
      return { type: 'circle', radius: shape.radius };
    }
    return { type: 'rect', w: shape.w, h: shape.h };
  }

  function getShapeBounds(part) {
    if (part.shape.type === 'circle') {
      return { rx: part.shape.radius, ry: part.shape.radius };
    }
    return { rx: part.shape.w * 0.5, ry: part.shape.h * 0.5 };
  }

  function hitTestPart(part, px, py, pad = 8) {
    const dx = px - part.x;
    const dy = py - part.y;
    if (part.shape.type === 'circle') {
      return Math.hypot(dx, dy) <= part.shape.radius + pad;
    }
    return Math.abs(dx) <= part.shape.w * 0.5 + pad && Math.abs(dy) <= part.shape.h * 0.5 + pad;
  }

  function distToPart(part, px, py) {
    const dx = Math.abs(px - part.x);
    const dy = Math.abs(py - part.y);
    if (part.shape.type === 'circle') {
      return Math.max(0, Math.hypot(dx, dy) - part.shape.radius);
    }
    const cx = Math.max(0, dx - part.shape.w * 0.5);
    const cy = Math.max(0, dy - part.shape.h * 0.5);
    return Math.hypot(cx, cy);
  }

  // Separate Level 2 competing hazard constraint & difficulty limits (does not affect Level 1)
  const LEVEL_2_HAZARD = Object.freeze({
    chillMultiplier: 1.35,
    fireBurnMultiplier: 1.2,
    frostBandHalfWidth: 44,
    frostBandSpeed: 0.65,
    gustWarnSec: 3.5,
    gustDurationBase: 6.5,
    calmRecoveryMin: 12,
    startingFire: 78,
  });
  const collectedIds = new Set();

  // Canonical opening arrangement of interactive objects (explicit position, shape, state, resetValue)
  const OPENING_PARTS = Object.freeze([
    {
      id: 'wood_cache',
      kind: 'wood',
      label: 'Wood Bundle',
      actionLabel: 'Grab',
      position: Object.freeze({ x: 304, y: 316 }),
      shape: Object.freeze({ type: 'rect', w: 30, h: 20 }),
      state: 'idle',
      resetValue: Object.freeze({
        x: 304,
        y: 316,
        shape: Object.freeze({ type: 'rect', w: 30, h: 20 }),
        state: 'idle',
        completedAt: 0,
        stokedTimer: 0,
      }),
    },
    {
      id: 'hearth',
      kind: 'hearth',
      label: 'Campfire Hearth',
      actionLabel: 'Stoke',
      position: Object.freeze({ x: CAMP_X, y: CAMP_Y }),
      shape: Object.freeze({ type: 'circle', radius: 34 }),
      state: 'idle',
      resetValue: Object.freeze({
        x: CAMP_X,
        y: CAMP_Y,
        shape: Object.freeze({ type: 'circle', radius: 34 }),
        state: 'idle',
        completedAt: 0,
        stokedTimer: 0,
      }),
    },
    {
      id: 'supply_crate',
      kind: 'supply',
      label: 'Supply Crate',
      actionLabel: 'Open',
      position: Object.freeze({ x: 632, y: 362 }),
      shape: Object.freeze({ type: 'rect', w: 26, h: 24 }),
      state: 'idle',
      resetValue: Object.freeze({
        x: 632,
        y: 362,
        shape: Object.freeze({ type: 'rect', w: 26, h: 24 }),
        state: 'idle',
        completedAt: 0,
        stokedTimer: 0,
      }),
    },
    {
      id: 'coal_seam',
      kind: 'coal',
      label: 'Coal Core',
      actionLabel: 'Gather',
      position: Object.freeze({ x: 642, y: 212 }),
      shape: Object.freeze({ type: 'circle', radius: 15 }),
      state: 'idle',
      resetValue: Object.freeze({
        x: 642,
        y: 212,
        shape: Object.freeze({ type: 'circle', radius: 15 }),
        state: 'idle',
        completedAt: 0,
        stokedTimer: 0,
      }),
    },
    {
      id: 'tent_lantern',
      kind: 'lantern',
      label: 'Shelter Lantern',
      actionLabel: 'Light',
      position: Object.freeze({ x: 274, y: 214 }),
      shape: Object.freeze({ type: 'circle', radius: 16 }),
      state: 'idle',
      resetValue: Object.freeze({
        x: 274,
        y: 214,
        shape: Object.freeze({ type: 'circle', radius: 16 }),
        state: 'idle',
        completedAt: 0,
        stokedTimer: 0,
      }),
    },
  ]);

  let interactiveParts = [];
  let selectedPartId = null;

  function resetInteractiveParts() {
    interactiveParts = OPENING_PARTS.map((def) => ({
      id: def.id,
      kind: def.kind,
      label: def.label,
      actionLabel: def.actionLabel,
      x: def.resetValue.x,
      y: def.resetValue.y,
      shape: cloneShape(def.resetValue.shape),
      state: def.resetValue.state,
      selectedBy: 'none',
      collected: false,
      bob: def.resetValue.x * 0.03 + def.resetValue.y * 0.02,
      completedAt: def.resetValue.completedAt,
      stokedTimer: def.resetValue.stokedTimer,
      resetValue: {
        x: def.resetValue.x,
        y: def.resetValue.y,
        shape: cloneShape(def.resetValue.shape),
        state: def.resetValue.state,
        completedAt: def.resetValue.completedAt,
        stokedTimer: def.resetValue.stokedTimer,
      },
    }));
    selectedPartId = null;
  }

  function getPart(id) {
    return interactiveParts.find((p) => p.id === id) || null;
  }

  // Static terrain & camp props
  const obstacles = [
    { kind: 'tent', x: 256, y: 196, r: 38, shelter: true, angle: -0.22 },
    { kind: 'rock', x: 708, y: 180, r: 26, shelter: true },
    { kind: 'rock', x: 214, y: 392, r: 24, shelter: true },
    { kind: 'rock', x: 746, y: 380, r: 28, shelter: true },
    { kind: 'rock', x: 480, y: 108, r: 20, shelter: true },
  ];

  const sledProp = { x: 184, y: 244, angle: 0.34 };
  const flagStakes = [
    { x: 106, y: 112, phase: 0.2 },
    { x: 854, y: 118, phase: 1.7 },
    { x: 112, y: 446, phase: 2.9 },
    { x: 846, y: 442, phase: 4.1 },
  ];

  const pines = [];
  (function buildPines() {
    const rng = createRng(1552026);
    const perimeter = [
      [112, 34], [218, 28], [344, 34], [616, 34], [742, 28], [848, 34],
      [34, 128], [926, 134], [30, 266], [930, 274], [36, 408], [924, 412],
      [118, 512], [234, 516], [372, 512], [588, 512], [728, 516], [844, 512],
    ];
    for (const [bx, by] of perimeter) {
      pines.push({
        x: bx + (rng() - 0.5) * 14,
        y: by + (rng() - 0.5) * 10,
        scale: 0.66 + rng() * 0.28,
        phase: rng() * Math.PI * 2,
      });
    }
  })();

  const terrainCanvas = document.createElement('canvas');
  terrainCanvas.width = WORLD_W;
  terrainCanvas.height = WORLD_H;

  function buildTerrain() {
    const tctx = terrainCanvas.getContext('2d');
    const rng = createRng(99155);

    const bg = tctx.createRadialGradient(CAMP_X, CAMP_Y, 44, CAMP_X, CAMP_Y, 610);
    bg.addColorStop(0, '#1e423e');
    bg.addColorStop(0.45, '#14302d');
    bg.addColorStop(0.82, '#0c201e');
    bg.addColorStop(1, '#061514');
    tctx.fillStyle = bg;
    tctx.fillRect(0, 0, WORLD_W, WORLD_H);

    tctx.save();
    tctx.fillStyle = 'rgba(13, 27, 42, 0.52)';
    tctx.beginPath();
    tctx.moveTo(0, 0);
    tctx.lineTo(WORLD_W, 0);
    tctx.lineTo(WORLD_W, 66);
    tctx.lineTo(845, 42);
    tctx.lineTo(748, 62);
    tctx.lineTo(640, 34);
    tctx.lineTo(525, 58);
    tctx.lineTo(430, 36);
    tctx.lineTo(315, 62);
    tctx.lineTo(205, 38);
    tctx.lineTo(95, 58);
    tctx.lineTo(0, 44);
    tctx.closePath();
    tctx.fill();
    tctx.restore();

    const icePatches = [
      { x: 758, y: 120, rx: 112, ry: 52, rot: -0.18 },
      { x: 162, y: 422, rx: 98, ry: 44, rot: 0.22 },
    ];
    for (const ip of icePatches) {
      tctx.save();
      tctx.translate(ip.x, ip.y);
      tctx.rotate(ip.rot);
      tctx.fillStyle = 'rgba(72, 114, 146, 0.16)';
      tctx.beginPath();
      tctx.ellipse(0, 0, ip.rx, ip.ry, 0, 0, Math.PI * 2);
      tctx.fill();
      tctx.fillStyle = 'rgba(165, 210, 240, 0.08)';
      tctx.beginPath();
      tctx.ellipse(-18, -10, ip.rx * 0.56, ip.ry * 0.22, -0.08, 0, Math.PI * 2);
      tctx.fill();
      tctx.strokeStyle = 'rgba(190, 224, 245, 0.12)';
      tctx.lineWidth = 1;
      tctx.beginPath();
      tctx.moveTo(-ip.rx * 0.45, -ip.ry * 0.15);
      tctx.lineTo(-4, 6);
      tctx.lineTo(ip.rx * 0.38, -ip.ry * 0.2);
      tctx.moveTo(-4, 6);
      tctx.lineTo(14, ip.ry * 0.44);
      tctx.stroke();
      tctx.restore();
    }

    for (let i = 0; i < 22; i++) {
      const dx = rng() * WORLD_W;
      const dy = rng() * WORLD_H;
      const rx = 68 + rng() * 138;
      const ry = 16 + rng() * 34;
      const rot = -0.22 + (rng() - 0.5) * 0.14;
      tctx.save();
      tctx.translate(dx, dy);
      tctx.rotate(rot);
      tctx.fillStyle = 'rgba(168, 206, 236, 0.045)';
      tctx.beginPath();
      tctx.ellipse(0, -3, rx, ry, 0, 0, Math.PI * 2);
      tctx.fill();
      tctx.fillStyle = 'rgba(7, 15, 26, 0.14)';
      tctx.beginPath();
      tctx.ellipse(5, 6, rx * 0.9, ry * 0.72, 0, 0, Math.PI * 2);
      tctx.fill();
      tctx.restore();
    }

    const trails = [
      [CAMP_X - 28, CAMP_Y - 14, 280, 220],
      [CAMP_X - 30, CAMP_Y + 12, 304, 316],
      [CAMP_X + 26, CAMP_Y + 16, 632, 362],
      [CAMP_X + 24, CAMP_Y - 16, 642, 212],
    ];
    tctx.save();
    tctx.strokeStyle = 'rgba(14, 26, 40, 0.28)';
    tctx.lineWidth = 18;
    tctx.lineCap = 'round';
    for (const [x1, y1, x2, y2] of trails) {
      tctx.beginPath();
      tctx.moveTo(x1, y1);
      tctx.quadraticCurveTo((x1 + x2) * 0.5, (y1 + y2) * 0.5 + 8, x2, y2);
      tctx.stroke();
    }
    tctx.restore();

    tctx.save();
    tctx.translate(CAMP_X, CAMP_Y);
    const pad = tctx.createRadialGradient(0, 0, 20, 0, 0, 108);
    pad.addColorStop(0, 'rgba(18, 26, 36, 0.56)');
    pad.addColorStop(0.52, 'rgba(122, 152, 180, 0.1)');
    pad.addColorStop(1, 'rgba(122, 152, 180, 0)');
    tctx.fillStyle = pad;
    tctx.beginPath();
    tctx.arc(0, 0, 108, 0, Math.PI * 2);
    tctx.fill();
    tctx.restore();

    for (let i = 0; i < 185; i++) {
      const sx = rng() * WORLD_W;
      const sy = rng() * WORLD_H;
      const sr = 0.65 + rng() * 1.3;
      const a = 0.045 + rng() * 0.11;
      tctx.fillStyle = `rgba(215, 236, 255, ${a.toFixed(3)})`;
      tctx.beginPath();
      tctx.arc(sx, sy, sr, 0, Math.PI * 2);
      tctx.fill();
    }

    tctx.save();
    tctx.strokeStyle = 'rgba(155, 196, 228, 0.14)';
    tctx.lineWidth = 1.6;
    tctx.setLineDash([7, 10]);
    tctx.beginPath();
    tctx.roundRect(
      PLAY_BOUNDS.minX - 6,
      PLAY_BOUNDS.minY - 6,
      PLAY_BOUNDS.maxX - PLAY_BOUNDS.minX + 12,
      PLAY_BOUNDS.maxY - PLAY_BOUNDS.minY + 12,
      36
    );
    tctx.stroke();
    tctx.restore();

    tctx.save();
    const padC = 14;
    const arm = 16;
    tctx.strokeStyle = 'rgba(195, 226, 250, 0.34)';
    tctx.lineWidth = 1.8;
    tctx.lineCap = 'round';
    const corners = [
      [padC, padC, 1, 1],
      [WORLD_W - padC, padC, -1, 1],
      [padC, WORLD_H - padC, 1, -1],
      [WORLD_W - padC, WORLD_H - padC, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of corners) {
      tctx.beginPath();
      tctx.moveTo(cx + dx * arm, cy);
      tctx.lineTo(cx, cy);
      tctx.lineTo(cx, cy + dy * arm);
      tctx.stroke();
    }
    tctx.restore();
  }

  buildTerrain();

  const snow = [];
  function initSnow() {
    snow.length = 0;
    for (let i = 0; i < 126; i++) {
      const depth = i < 58 ? 0 : i < 102 ? 1 : 2;
      snow.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        r: depth === 0 ? 1.0 + Math.random() * 0.8 : depth === 1 ? 1.45 + Math.random() * 1.05 : 2.1 + Math.random() * 1.3,
        vx: 14 + depth * 15 + Math.random() * 11,
        vy: 24 + depth * 22 + Math.random() * 16,
        alpha: depth === 0 ? 0.2 : depth === 1 ? 0.34 : 0.48,
        drift: Math.random() * Math.PI * 2,
        depth,
      });
    }
  }

  // Unified input state (cleared completely on blur / visibility hidden)
  const keys = new Set();
  const pointer = {
    active: false,
    hovering: false,
    worldX: CAMP_X,
    worldY: CAMP_Y,
    pendingTargetId: null,
  };

  function clearHeldInputs() {
    keys.clear();
    pointer.active = false;
    pointer.hovering = false;
    pointer.pendingTargetId = null;
    player.vx = 0;
    player.vy = 0;
  }

  // Game & tutorial state
  let bestScore = loadBestScore();
  let currentLevel = 1; // 1 | 2
  let mode = 'menu'; // 'menu' | 'playing' | 'paused' | 'gameover'
  let hudFrozen = false;
  let elapsed = 0;
  let stormTime = 0;
  let globalTime = 0;
  let score = 0;
  let suppliesCollected = 0;
  let heat = 100;
  let fireFuel = 85;
  let shieldTimer = 0;
  let sheltered = false;
  let shakeTime = 0;
  let shakeAmp = 0;
  let lastActionInfo = null;

  const tutorial = {
    active: true,
    step: 1, // 1: wood_cache | 2: hearth | 3: supply_crate | 0: complete
  };

  const wind = {
    phase: 'calm',
    timer: 15,
    strength: 0,
    dirX: 0.94,
    dirY: 0.34,
  };

  const player = {
    x: CAMP_X - 78,
    y: CAMP_Y + 22,
    vx: 0,
    vy: 0,
    r: 13,
    angle: Math.PI - 0.16,
    stamina: 100,
    walkPhase: 0,
    stepDist: 0,
    breathTimer: 0.8,
    tossCooldown: 0,
    carrying: [],
    scarf: [],
    shiver: 0,
  };

  function resetScarf() {
    player.scarf = [];
    for (let i = 0; i < 5; i++) {
      player.scarf.push({ x: player.x - i * 4.5, y: player.y + i * 1.6 });
    }
  }

  let dynamicItems = [];
  let nextDynamicId = 1;
  let particles = [];
  let footprints = [];
  let popups = [];
  let tossedLogs = [];
  let spawnTimer = 0;
  let ambientEmberTimer = 0;

  const fireStones = (() => {
    const rng = createRng(4012);
    const list = [];
    const count = 11;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.14;
      list.push({
        x: Math.cos(a) * (23 + rng() * 2.5),
        y: Math.sin(a) * (20 + rng() * 2.5),
        rx: 5 + rng() * 3.5,
        ry: 4 + rng() * 2.5,
        rot: rng() * Math.PI,
        shade: 0.82 + rng() * 0.32,
      });
    }
    return list;
  })();

  function getWarmRadius() {
    if (fireFuel <= 0.4) return 0;
    return 66 + (Math.min(100, fireFuel) / 100) * 116;
  }

  function addPopup(x, y, text, color) {
    popups.push({
      x,
      y,
      text,
      color,
      life: 1.05,
      maxLife: 1.05,
    });
  }

  function burst(x, y, count, color, speedMin, speedMax, lifeMin, lifeMax, size) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = speedMin + Math.random() * (speedMax - speedMin);
      const life = lifeMin + Math.random() * (lifeMax - lifeMin);
      particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        size: size * (0.7 + Math.random() * 0.65),
        color,
        life,
        maxLife: life,
        kind: 'spark',
      });
    }
  }

  function triggerShake(amp, duration) {
    if (prefersReducedMotion) return;
    shakeAmp = Math.max(shakeAmp, amp);
    shakeTime = Math.max(shakeTime, duration);
  }

  function spawnDynamicItem(forcedKind) {
    const roll = Math.random();
    let kind = forcedKind;
    if (!kind) {
      if (roll < 0.46) {
        kind = 'wood';
      } else if (roll < 0.67) {
        kind = 'supply';
      } else if (roll < 0.88) {
        kind = stormTime > 12 ? 'coal' : 'wood';
      } else {
        kind = 'flare';
      }
    }

    const marginX = 78;
    const marginY = 82;
    for (let attempt = 0; attempt < 36; attempt++) {
      const x = marginX + Math.random() * (WORLD_W - marginX * 2);
      const y = marginY + Math.random() * (WORLD_H - marginY * 2);

      const dCamp = Math.hypot(x - CAMP_X, y - CAMP_Y);
      if (dCamp < 96) continue;
      if (dCamp > 410 && attempt < 22) continue;

      if (Math.hypot(x - player.x, y - player.y) < 76 && attempt < 28) continue;

      let blocked = false;
      for (const ob of obstacles) {
        if (Math.hypot(x - ob.x, y - ob.y) < ob.r + 30) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const part of interactiveParts) {
        if (part.state !== 'complete' && Math.hypot(x - part.x, y - part.y) < 48) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const it of dynamicItems) {
        if (Math.hypot(x - it.x, y - it.y) < 52) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      dynamicItems.push({
        id: `dyn_${kind}_${nextDynamicId++}`,
        kind,
        x,
        y,
        r: kind === 'supply' ? 14 : kind === 'coal' ? 13 : 15,
        age: 0,
        bob: Math.random() * Math.PI * 2,
      });
      return true;
    }
    return false;
  }

  function finishTutorial() {
    if (!tutorial.active) return;
    tutorial.active = false;
    tutorial.step = 0;
    score += 100;
    audio.tutorialDone();
    burst(player.x, player.y, 18, '#ffd97d', 36, 128, 0.34, 0.72, 3.2);
    addPopup(CAMP_X, CAMP_Y - 58, 'CAMP READY · +100', '#ffe69e');
    winGame('You mastered Ice Camp: gathered fuel, stoked the hearth, and secured supplies in freezing conditions.');
  }

  // Exact single-path idempotent collectible resolver (marks collectedIds ONCE)
  function collectById(targetId, source = 'keyboard') {
    if (!targetId || collectedIds.has(targetId)) {
      return false; // Already collected once — guaranteed no duplicate rewards
    }

    // Check opening interactiveParts first
    const part = getPart(targetId);
    if (part && part.kind !== 'hearth') {
      if (part.collected || part.state === 'complete') return false;

      if ((part.kind === 'wood' || part.kind === 'coal') && player.carrying.length >= MAX_FUEL_CARRY) {
        if (part.fullHintCooldown === undefined || elapsed > part.fullHintCooldown) {
          addPopup(player.x, player.y - 26, 'PACK FULL', '#ffd2a1');
          part.fullHintCooldown = elapsed + 1.2;
        }
        return false;
      }

      collectedIds.add(part.id);
      part.collected = true;
      part.state = 'complete';
      part.selectedBy = 'none';
      part.completedAt = elapsed;

      if (part.kind === 'wood') {
        player.carrying.push('wood');
        score += 10;
        audio.pickup('wood');
        burst(part.x, part.y, 8, '#f2b874', 28, 82, 0.24, 0.46, 2.7);
        addPopup(part.x, part.y - 16, '+WOOD', '#ffe0b3');
        if (tutorial.active && tutorial.step === 1) tutorial.step = 2;
      } else if (part.kind === 'coal') {
        player.carrying.push('coal');
        score += 20;
        audio.pickup('coal');
        burst(part.x, part.y, 10, '#ffb357', 30, 88, 0.26, 0.5, 2.8);
        addPopup(part.x, part.y - 16, '+COAL', '#ffd294');
      } else if (part.kind === 'supply') {
        suppliesCollected += 1;
        heat = Math.min(100, heat + 14);
        player.stamina = 100;
        score += 75;
        audio.pickup('supply');
        burst(part.x, part.y, 12, '#62f0df', 30, 102, 0.28, 0.54, 2.9);
        addPopup(part.x, part.y - 16, '+14 HEAT · +75', '#8afff0');
        if (tutorial.active && tutorial.step === 3) finishTutorial();
      } else if (part.kind === 'lantern') {
        heat = Math.min(100, heat + 8);
        score += 25;
        audio.pickup('lantern');
        burst(part.x, part.y, 10, '#ffd97d', 22, 74, 0.28, 0.56, 2.8);
        addPopup(part.x, part.y - 18, 'SHELTER LIT', '#ffe8a8');
      }

      lastActionInfo = { action: 'interact', targetId: part.id, source };
      updateHud();
      return true;
    }

    // Check dynamic post-tutorial pickups
    const idx = dynamicItems.findIndex((it) => it.id === targetId);
    if (idx === -1) return false;
    const it = dynamicItems[idx];

    if ((it.kind === 'wood' || it.kind === 'coal') && player.carrying.length >= MAX_FUEL_CARRY) {
      if (it.fullHintCooldown === undefined || elapsed > it.fullHintCooldown) {
        addPopup(player.x, player.y - 26, 'PACK FULL', '#ffd2a1');
        it.fullHintCooldown = elapsed + 1.2;
      }
      return false;
    }

    collectedIds.add(it.id);
    dynamicItems.splice(idx, 1);

    if (it.kind === 'wood' || it.kind === 'coal') {
      player.carrying.push(it.kind);
      score += it.kind === 'coal' ? 20 : 10;
      audio.pickup(it.kind);
      burst(it.x, it.y, 8, it.kind === 'coal' ? '#ffb357' : '#f2b874', 28, 82, 0.24, 0.46, 2.7);
      addPopup(it.x, it.y - 12, it.kind === 'coal' ? '+COAL' : '+WOOD', '#ffe0b3');
    } else if (it.kind === 'supply') {
      suppliesCollected += 1;
      heat = Math.min(100, heat + 14);
      player.stamina = 100;
      score += 75;
      audio.pickup('supply');
      burst(it.x, it.y, 12, '#62f0df', 30, 102, 0.28, 0.54, 2.9);
      addPopup(it.x, it.y - 12, '+14 HEAT · +75', '#8afff0');
    } else if (it.kind === 'flare') {
      heat = Math.min(100, heat + 24);
      shieldTimer = Math.max(shieldTimer, 5.5);
      score += 100;
      audio.pickup('flare');
      burst(it.x, it.y, 15, '#ff99b8', 36, 120, 0.3, 0.6, 3.1);
      addPopup(it.x, it.y - 12, 'WARMTH SHIELD!', '#ffd6e2');
    }

    lastActionInfo = { action: 'interact', targetId: it.id, source };
    updateHud();
    return true;
  }

  // Shared campfire stoke action (both keyboard F/E/Space and clicking hearth invoke this exact code path)
  function performStoke(source = 'keyboard') {
    const distToFire = Math.hypot(player.x - CAMP_X, player.y - CAMP_Y);
    if (distToFire > STOKE_REACH) return false;
    if (player.carrying.length <= 0) {
      addPopup(CAMP_X, CAMP_Y - 38, 'NEED FUEL', '#ff7b7b');
      audio.tone(120, 88, 0.14, 'sawtooth', 0.045);
      return false;
    }
    if (player.tossCooldown > 0) return false;

    const nextFuel = player.carrying.shift();
    player.tossCooldown = 0.22;
    tossedLogs.push({
      kind: nextFuel,
      startX: player.x,
      startY: player.y - 5,
      t: 0,
      dur: 0.24,
    });
    lastActionInfo = { action: 'stoke', targetId: 'hearth', source };
    updateHud();
    return true;
  }

  // Find closest reachable collectible or hearth for keyboard Interact (E / Space)
  function findNearestInteractTarget() {
    let best = null;
    let bestDist = Infinity;

    for (const part of interactiveParts) {
      if (part.kind === 'hearth') continue;
      if (part.collected || collectedIds.has(part.id)) continue;
      const d = distToPart(part, player.x, player.y);
      if (d <= INTERACT_REACH && d < bestDist) {
        best = { id: part.id, kind: part.kind, x: part.x, y: part.y, isPart: true };
        bestDist = d;
      }
    }

    for (const it of dynamicItems) {
      if (collectedIds.has(it.id)) continue;
      const d = Math.hypot(player.x - it.x, player.y - it.y) - it.r;
      if (d <= INTERACT_REACH && d < bestDist) {
        best = { id: it.id, kind: it.kind, x: it.x, y: it.y, isPart: false };
        bestDist = d;
      }
    }

    if (best) return best;

    const distToFire = Math.hypot(player.x - CAMP_X, player.y - CAMP_Y);
    if (distToFire <= STOKE_REACH && player.carrying.length > 0) {
      return { id: 'hearth', kind: 'hearth', x: CAMP_X, y: CAMP_Y, isPart: true };
    }
    return null;
  }

  // Single unified action dispatcher — keyboard and pointer ALWAYS map to these exact same actions
  function dispatchAction(action, payload = {}) {
    const source = payload.source || 'keyboard';

    if (action === 'start' || action === 'playAgain') {
      currentLevel = 1;
      startGame(1);
      return true;
    }
    if (action === 'nextLevel') {
      startGame(2);
      return true;
    }
    if (action === 'retry') {
      startGame(currentLevel);
      return true;
    }
    if (action === 'pause') {
      togglePause();
      return true;
    }
    if (action === 'mute') {
      audio.unlock();
      audio.muted = !audio.muted;
      muteIconOn.classList.toggle('hidden', audio.muted);
      muteIconOff.classList.toggle('hidden', !audio.muted);
      return true;
    }

    if (mode !== 'playing') return false;

    if (action === 'stoke') {
      return performStoke(source);
    }

    if (action === 'interact') {
      const explicitId = payload.targetId || null;

      if (explicitId === 'hearth') {
        return performStoke(source);
      }

      if (explicitId) {
        const part = getPart(explicitId);
        if (part) {
          if (part.collected || collectedIds.has(part.id)) return false;
          if (distToPart(part, player.x, player.y) <= INTERACT_REACH) {
            return collectById(part.id, source);
          }
          // Out of reach on pointer click: guide explorer to it and interact once on arrival
          if (source === 'pointer') {
            pointer.pendingTargetId = part.id;
            pointer.worldX = part.x;
            pointer.worldY = part.y;
            pointer.active = true;
          }
          return false;
        }

        const dyn = dynamicItems.find((it) => it.id === explicitId);
        if (dyn) {
          if (collectedIds.has(dyn.id)) return false;
          if (Math.hypot(player.x - dyn.x, player.y - dyn.y) - dyn.r <= INTERACT_REACH) {
            return collectById(dyn.id, source);
          }
          if (source === 'pointer') {
            pointer.pendingTargetId = dyn.id;
            pointer.worldX = dyn.x;
            pointer.worldY = dyn.y;
            pointer.active = true;
          }
          return false;
        }
        return false;
      }

      // Keyboard E/Space (or generic interact): pick closest reachable object or stoke hearth
      const target = findNearestInteractTarget();
      if (!target) return false;
      if (target.id === 'hearth') {
        return performStoke(source);
      }
      return collectById(target.id, source);
    }

    return false;
  }

  function resetWorld(nextMode, level = currentLevel) {
    currentLevel = level === 2 ? 2 : 1;
    mode = nextMode;
    hudFrozen = false;
    elapsed = 0;
    stormTime = 0;
    score = 0;
    suppliesCollected = 0;
    heat = 100;
    fireFuel = currentLevel === 2 ? 75 : 85;
    shieldTimer = 0;
    sheltered = false;
    shakeTime = 0;
    shakeAmp = 0;
    lastActionInfo = null;

    wind.phase = 'calm';
    wind.timer = currentLevel === 2 ? 6 : 15;
    wind.strength = 0;

    tutorial.active = currentLevel === 1;
    tutorial.step = currentLevel === 1 ? 1 : 0;

    player.x = CAMP_X - 78;
    player.y = CAMP_Y + 22;
    player.vx = 0;
    player.vy = 0;
    player.angle = Math.PI - 0.16;
    player.stamina = 100;
    player.walkPhase = 0;
    player.stepDist = 0;
    player.breathTimer = 0.7;
    player.tossCooldown = 0;
    player.carrying = [];
    player.shiver = 0;
    resetScarf();

    collectedIds.clear();
    clearHeldInputs();
    resetInteractiveParts();

    if (currentLevel === 2) {
      // Level 2 rearranged camp layout: reposition collectibles & spawn initial dynamic items
      const wood = getPart('wood_cache');
      const crate = getPart('supply_crate');
      const coal = getPart('coal_seam');
      if (wood) { wood.x = 200; wood.y = 148; }
      if (crate) { crate.x = 760; crate.y = 412; }
      if (coal) { coal.x = 740; coal.y = 146; }
    }

    dynamicItems = [];
    nextDynamicId = 1;
    particles = [];
    footprints = [];
    popups = [];
    tossedLogs = [];
    spawnTimer = 2.4;

    if (currentLevel === 2) {
      spawnDynamicItem('wood');
      spawnDynamicItem('supply');
      spawnDynamicItem('flare');
    }

    syncOverlays();
    updateHud();
  }

  function syncOverlays() {
    startOverlay.classList.toggle('hidden', mode !== 'menu');
    pauseOverlay.classList.toggle('hidden', mode !== 'paused');
    gameOverOverlay.classList.toggle('hidden', mode !== 'gameover');
    pauseBtn.classList.toggle('hidden', mode !== 'playing' && mode !== 'paused');

    if (mode !== 'playing') {
      windBadge.classList.add('hidden');
      windBadge.classList.remove('tutorial', 'active');
    }
  }

  function formatTime(sec) {
    const total = Math.max(0, Math.floor(sec));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateHud() {
    if (hudFrozen) return;

    const heatRounded = Math.round(heat);
    const fireRounded = Math.round(fireFuel);

    heatValue.textContent = `${heatRounded}%`;
    heatBar.style.width = `${Math.max(0, Math.min(100, heat))}%`;
    heatBar.classList.toggle('cold', heat < 42);
    heatCard.classList.toggle('alert', mode === 'playing' && heat < 28);

    fireValue.textContent = `${fireRounded}%`;
    fireBar.style.width = `${Math.max(0, Math.min(100, fireFuel))}%`;

    fuelCount.textContent = `${player.carrying.length}/${MAX_FUEL_CARRY}`;
    supplyCount.textContent = String(suppliesCollected);
    if (goalValue) {
      const goalDone = tutorial.active ? Math.max(0, tutorial.step - 1) : 3;
      goalValue.textContent = tutorial.active ? `${goalDone}/3` : '3/3';
    }
    timeValue.textContent = formatTime(elapsed);
    scoreValue.textContent = String(Math.floor(score));

    if (mode === 'playing') {
      if (tutorial.active) {
        windBadge.classList.remove('hidden', 'active');
        windBadge.classList.add('tutorial');
        if (tutorial.step === 1) windText.textContent = 'TUTORIAL 1/3 · GRAB WOOD';
        else if (tutorial.step === 2) windText.textContent = 'TUTORIAL 2/3 · STOKE FIRE';
        else windText.textContent = 'TUTORIAL 3/3 · GET SUPPLY';
      } else if (wind.phase === 'warn') {
        windBadge.classList.remove('hidden', 'active', 'tutorial');
        windText.textContent = 'GUST INCOMING';
      } else if (wind.phase === 'gust') {
        windBadge.classList.remove('hidden', 'tutorial');
        windBadge.classList.add('active');
        windText.textContent = sheltered ? 'SHELTERED' : 'BLIZZARD GUST';
      } else if (shieldTimer > 0) {
        windBadge.classList.remove('hidden', 'active', 'tutorial');
        windText.textContent = `FLARE WARMTH ${Math.ceil(shieldTimer)}s`;
      } else {
        windBadge.classList.add('hidden');
        windBadge.classList.remove('tutorial', 'active');
      }
    }

    const coldFactor = Math.max(0, Math.min(1, (48 - heat) / 48));
    const pulse = heat < 25 ? 0.1 + 0.08 * Math.sin(globalTime * 7) : 0;
    const vignetteOpacity = mode === 'menu' ? 0.06 : Math.min(0.92, coldFactor * 0.82 + pulse);
    coldVignette.style.opacity = vignetteOpacity.toFixed(3);
  }

  function updatePointerReadout(worldX, worldY) {
    if (!pointerReadout) return;
    if (worldX === null || worldY === null) {
      pointerReadout.textContent = `${WORLD_W}×${WORLD_H}`;
      return;
    }
    pointerReadout.textContent = `${Math.round(worldX)}, ${Math.round(worldY)}`;
  }

  function startGame(level = currentLevel) {
    audio.unlock();
    resetWorld('playing', level);
    audio.stoke();
  }

  function togglePause() {
    if (mode === 'playing') {
      mode = 'paused';
      clearHeldInputs();
      syncOverlays();
      updateHud();
    } else if (mode === 'paused') {
      mode = 'playing';
      syncOverlays();
      updateHud();
    }
  }

  function winGame(reason) {
    mode = 'gameover';
    clearHeldInputs();
    const finalScore = Math.floor(score);
    if (finalScore > bestScore) {
      bestScore = finalScore;
      saveBestScore(bestScore);
    }

    endKicker.textContent = 'LEVEL 1 COMPLETE';
    endKicker.classList.remove('kicker-cold');
    if (gameOverHeading) gameOverHeading.textContent = 'Ice Camp Mastered';
    if (nextLevelBtn) nextLevelBtn.classList.toggle('hidden', currentLevel !== 1);
    endReason.textContent = reason;
    endTime.textContent = formatTime(elapsed);
    endSupplies.textContent = String(suppliesCollected);
    endScore.textContent = String(finalScore);
    endBest.textContent = String(bestScore);

    syncOverlays();
    updateHud();
    hudFrozen = true;
  }

  function endGame(reason) {
    mode = 'gameover';
    clearHeldInputs();
    const finalScore = Math.floor(score);
    if (finalScore > bestScore) {
      bestScore = finalScore;
      saveBestScore(bestScore);
    }

    endKicker.textContent = fireFuel <= 0.5 ? 'CAMPFIRE EXTINGUISHED' : 'BODY HEAT LOST';
    endKicker.classList.add('kicker-cold');
    if (gameOverHeading) gameOverHeading.textContent = 'Frozen in the Dark';
    if (nextLevelBtn) nextLevelBtn.classList.add('hidden');
    endReason.textContent = reason;
    endTime.textContent = formatTime(elapsed);
    endSupplies.textContent = String(suppliesCollected);
    endScore.textContent = String(finalScore);
    endBest.textContent = String(bestScore);

    audio.gameOver();
    syncOverlays();
    updateHud();
    hudFrozen = true;
  }

  function isPlayerSheltered() {
    for (const ob of obstacles) {
      const dx = player.x - ob.x;
      const dy = player.y - ob.y;
      const dist = Math.hypot(dx, dy);
      if (dist > ob.r + 50 || dist < ob.r + 5) continue;
      const dot = (dx * wind.dirX + dy * wind.dirY) / dist;
      if (dot > 0.42) return true;
    }
    return false;
  }

  function resolveCollisions() {
    if (player.x < PLAY_BOUNDS.minX) player.x = PLAY_BOUNDS.minX;
    if (player.x > PLAY_BOUNDS.maxX) player.x = PLAY_BOUNDS.maxX;
    if (player.y < PLAY_BOUNDS.minY) player.y = PLAY_BOUNDS.minY;
    if (player.y > PLAY_BOUNDS.maxY) player.y = PLAY_BOUNDS.maxY;

    const fdx = player.x - CAMP_X;
    const fdy = player.y - CAMP_Y;
    const fDist = Math.hypot(fdx, fdy);
    const minFireDist = player.r + 25;
    if (fDist < minFireDist && fDist > 0.001) {
      const push = minFireDist - fDist;
      player.x += (fdx / fDist) * push;
      player.y += (fdy / fDist) * push;
    }

    for (const ob of obstacles) {
      const dx = player.x - ob.x;
      const dy = player.y - ob.y;
      const dist = Math.hypot(dx, dy);
      const minD = player.r + ob.r * 0.86;
      if (dist < minD && dist > 0.001) {
        const push = minD - dist;
        player.x += (dx / dist) * push;
        player.y += (dy / dist) * push;
      }
    }
  }

  function updateInteractiveParts(dt) {
    selectedPartId = null;

    for (const part of interactiveParts) {
      part.bob += dt * 3.2;

      if (part.kind === 'hearth' && part.stokedTimer > 0) {
        part.stokedTimer = Math.max(0, part.stokedTimer - dt);
        if (part.stokedTimer <= 0 && fireFuel < 94) {
          part.state = 'idle';
        }
      }

      if (part.state === 'complete') {
        part.selectedBy = 'none';
        continue;
      }

      const pointerOver = pointer.hovering && hitTestPart(part, pointer.worldX, pointer.worldY, 8);
      const nearPlayer =
        part.kind === 'hearth'
          ? player.carrying.length > 0 && Math.hypot(player.x - CAMP_X, player.y - CAMP_Y) <= STOKE_REACH
          : distToPart(part, player.x, player.y) <= INTERACT_REACH;

      if (pointerOver) {
        part.state = 'selected';
        part.selectedBy = 'pointer';
        selectedPartId = part.id;
      } else if (nearPlayer) {
        part.state = 'selected';
        part.selectedBy = 'proximity';
        if (!selectedPartId) selectedPartId = part.id;
      } else {
        part.state = 'idle';
        part.selectedBy = 'none';
      }
    }

    // Complete queued click-to-interact target once explorer arrives within shared reach
    if (pointer.pendingTargetId) {
      const targetId = pointer.pendingTargetId;
      const part = getPart(targetId);
      if (part) {
        if (part.kind === 'hearth') {
          if (Math.hypot(player.x - CAMP_X, player.y - CAMP_Y) <= STOKE_REACH) {
            pointer.pendingTargetId = null;
            pointer.active = false;
            dispatchAction('stoke', { source: 'pointer' });
          }
        } else if (part.collected || collectedIds.has(part.id)) {
          pointer.pendingTargetId = null;
          pointer.active = false;
        } else if (distToPart(part, player.x, player.y) <= INTERACT_REACH) {
          pointer.pendingTargetId = null;
          pointer.active = false;
          dispatchAction('interact', { targetId: part.id, source: 'pointer' });
        }
      } else {
        const dyn = dynamicItems.find((it) => it.id === targetId);
        if (!dyn || collectedIds.has(dyn.id)) {
          pointer.pendingTargetId = null;
          pointer.active = false;
        } else if (Math.hypot(player.x - dyn.x, player.y - dyn.y) - dyn.r <= INTERACT_REACH) {
          pointer.pendingTargetId = null;
          pointer.active = false;
          dispatchAction('interact', { targetId: dyn.id, source: 'pointer' });
        }
      }
    }
  }

  function updateSnow(dt) {
    const gustBoost = 1 + wind.strength * 2.1;
    for (const s of snow) {
      s.drift += dt * (1.2 + s.depth * 0.4);
      const wobble = Math.sin(s.drift) * (8 + s.depth * 5);
      s.x += (s.vx * gustBoost + wind.dirX * wind.strength * 155) * dt;
      s.y += (s.vy * (0.9 + wind.strength * 0.65) + wobble) * dt;

      if (s.x > WORLD_W + 14) {
        s.x = -10 - Math.random() * 16;
        s.y = Math.random() * WORLD_H;
      }
      if (s.y > WORLD_H + 14) {
        s.y = -10;
        s.x = Math.random() * WORLD_W;
      }
    }
  }

  function updateAmbience(dt) {
    ambientEmberTimer -= dt;
    if (ambientEmberTimer <= 0) {
      const fireRatio = Math.max(0, fireFuel / 100);
      ambientEmberTimer = fireRatio > 0 ? 0.09 + (1 - fireRatio) * 0.14 : 0.42;

      if (fireRatio > 0.02) {
        const emberColor = Math.random() < 0.55 ? '#ffd275' : '#ff8c38';
        particles.push({
          x: CAMP_X + (Math.random() - 0.5) * 18,
          y: CAMP_Y - 4 + (Math.random() - 0.5) * 8,
          vx: wind.dirX * (18 + wind.strength * 80) + (Math.random() - 0.5) * 16,
          vy: -(34 + fireRatio * 42 + Math.random() * 24),
          size: 1.6 + Math.random() * 2 * (0.5 + fireRatio * 0.6),
          color: emberColor,
          life: 0.55 + Math.random() * 0.5,
          maxLife: 1.05,
          kind: 'ember',
        });
      }

      if (Math.random() < 0.45) {
        particles.push({
          x: CAMP_X + (Math.random() - 0.5) * 12,
          y: CAMP_Y - 10,
          vx: wind.dirX * (20 + wind.strength * 90) + (Math.random() - 0.5) * 10,
          vy: -(20 + Math.random() * 16),
          size: 5 + Math.random() * 6 * (0.35 + fireRatio * 0.65),
          color: fireRatio > 0.05 ? 'rgba(180, 200, 220, 0.18)' : 'rgba(160, 185, 210, 0.1)',
          life: 1.15 + Math.random() * 0.75,
          maxLife: 1.9,
          kind: 'smoke',
        });
      }
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'spark') {
        p.vx *= 0.94;
        p.vy *= 0.94;
      } else if (p.kind === 'smoke') {
        p.size += dt * 6;
      }
    }

    for (let i = footprints.length - 1; i >= 0; i--) {
      footprints[i].life -= dt;
      if (footprints[i].life <= 0) footprints.splice(i, 1);
    }

    for (let i = tossedLogs.length - 1; i >= 0; i--) {
      const t = tossedLogs[i];
      t.t += dt / t.dur;
      if (t.t >= 1) {
        tossedLogs.splice(i, 1);
        const isCoal = t.kind === 'coal';
        const fuelGain = isCoal ? 48 : 28;
        const heatGain = isCoal ? 15 : 8;
        const scoreGain = isCoal ? 90 : 40;
        const wasOut = fireFuel <= 0.5;

        fireFuel = Math.min(100, fireFuel + fuelGain);
        heat = Math.min(100, heat + heatGain);
        score += scoreGain * (wind.phase === 'gust' ? 1.5 : 1);

        audio.stoke();
        triggerShake(isCoal ? 4 : 2.5, 0.16);
        burst(CAMP_X, CAMP_Y - 4, isCoal ? 20 : 12, isCoal ? '#ffcf6b' : '#ff9938', 40, 140, 0.28, 0.68, 3.2);
        addPopup(CAMP_X, CAMP_Y - 30, wasOut ? 'FIRE RELIT!' : `+${fuelGain} FIRE`, '#ffd97d');

        const hearth = getPart('hearth');
        if (hearth) {
          hearth.state = 'complete';
          hearth.stokedTimer = 4.2;
          hearth.completedAt = elapsed;
          if (tutorial.active && tutorial.step === 2) {
            tutorial.step = 3;
          }
        }
      }
    }

    for (let i = popups.length - 1; i >= 0; i--) {
      const pp = popups[i];
      pp.life -= dt;
      pp.y -= 24 * dt;
      if (pp.life <= 0) popups.splice(i, 1);
    }
  }

  function updatePlaying(dt) {
    elapsed += dt;
    if (shieldTimer > 0) shieldTimer = Math.max(0, shieldTimer - dt);
    if (shakeTime > 0) shakeTime = Math.max(0, shakeTime - dt);

    score += dt * (wind.phase === 'gust' ? 9 : 4);

    if (tutorial.active) {
      wind.phase = 'calm';
      wind.strength += (0 - wind.strength) * Math.min(1, dt * 4);
      sheltered = false;
    } else {
      stormTime += dt;
      wind.timer -= dt;
      if (wind.phase === 'calm') {
        wind.strength += (0 - wind.strength) * Math.min(1, dt * 1.8);
        if (wind.timer <= 0) {
          wind.phase = 'warn';
          wind.timer = 3.5;
          audio.gustAlert();
          addPopup(player.x, player.y - 28, 'GUST COMING', '#9de2ff');
        }
      } else if (wind.phase === 'warn') {
        wind.strength += (0.28 - wind.strength) * Math.min(1, dt * 2.2);
        if (wind.timer <= 0) {
          wind.phase = 'gust';
          wind.timer = Math.min(11, 7.2 + stormTime * 0.025);
          triggerShake(2.8, 0.32);
        }
      } else if (wind.phase === 'gust') {
        wind.strength += (1 - wind.strength) * Math.min(1, dt * 2.4);
        if (wind.timer <= 0) {
          wind.phase = 'calm';
          wind.timer = Math.max(12, 21 - stormTime * 0.045);
        }
      }
    }

    // Shared movement vector (keyboard WASD/Arrows OR pointer hold/drag)
    let ix = 0;
    let iy = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) iy -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) iy += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;

    if (ix !== 0 || iy !== 0) {
      // Manual keyboard move cancels any queued click-to-walk target
      pointer.pendingTargetId = null;
    } else if (pointer.active) {
      const dx = pointer.worldX - player.x;
      const dy = pointer.worldY - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 10) {
        ix = dx / dist;
        iy = dy / dist;
      }
    }

    const inputLen = Math.hypot(ix, iy);
    if (inputLen > 0.001) {
      ix /= inputLen;
      iy /= inputLen;
    }

    const wantsSprint = (keys.has('ShiftLeft') || keys.has('ShiftRight')) && inputLen > 0.1;
    const isSprinting = wantsSprint && player.stamina > 2;
    if (isSprinting) {
      player.stamina = Math.max(0, player.stamina - 32 * dt);
    } else {
      player.stamina = Math.min(100, player.stamina + (inputLen < 0.1 ? 30 : 18) * dt);
    }

    let windPush = 0;
    if (wind.strength > 0.2 && !sheltered) {
      windPush = wind.strength * 21;
    }

    const maxSpeed = isSprinting ? 268 : 178;
    const targetVx = ix * maxSpeed + wind.dirX * windPush;
    const targetVy = iy * maxSpeed + wind.dirY * windPush * 0.55;
    const accel = inputLen > 0.05 ? 11.5 : 8.5;

    player.vx += (targetVx - player.vx) * Math.min(1, accel * dt);
    player.vy += (targetVy - player.vy) * Math.min(1, accel * dt);

    const prevX = player.x;
    const prevY = player.y;
    player.x += player.vx * dt;
    player.y += player.vy * dt;
    resolveCollisions();

    const moved = Math.hypot(player.x - prevX, player.y - prevY);
    if (moved > 0.25) {
      player.walkPhase += moved * 0.13;
      player.stepDist += moved;
      if (inputLen > 0.05) {
        const desiredAngle = Math.atan2(iy, ix);
        let diff = desiredAngle - player.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        player.angle += diff * Math.min(1, 14 * dt);
      }
      if (player.stepDist > 14) {
        player.stepDist = 0;
        const side = Math.sin(player.walkPhase) >= 0 ? 1 : -1;
        const perpX = -Math.sin(player.angle) * side * 3.8;
        const perpY = Math.cos(player.angle) * side * 3.8;
        footprints.push({
          x: player.x + perpX,
          y: player.y + perpY,
          angle: player.angle,
          life: 6.5,
          maxLife: 6.5,
        });
        if (footprints.length > 60) footprints.shift();
        if (isSprinting) {
          burst(player.x, player.y + 7, 2, 'rgba(220, 240, 255, 0.55)', 10, 30, 0.2, 0.36, 2.2);
        }
      }
    }

    if (player.scarf.length > 1) {
      player.scarf[0].x = player.x - Math.cos(player.angle) * 5;
      player.scarf[0].y = player.y - Math.sin(player.angle) * 5;
      for (let i = 1; i < player.scarf.length; i++) {
        const prev = player.scarf[i - 1];
        const curr = player.scarf[i];
        curr.x += (wind.dirX * (20 + wind.strength * 85) - player.vx * 0.14) * dt;
        curr.y += (wind.dirY * (12 + wind.strength * 36) - player.vy * 0.14) * dt;
        const dx = curr.x - prev.x;
        const dy = curr.y - prev.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const segLen = 4.6;
        if (d > segLen) {
          curr.x = prev.x + (dx / d) * segLen;
          curr.y = prev.y + (dy / d) * segLen;
        }
      }
    }

    sheltered = !tutorial.active && wind.phase === 'gust' && isPlayerSheltered();

    const burnRate = tutorial.active
      ? 1.4
      : (2.1 + Math.min(1.6, stormTime * 0.014)) *
        (wind.phase === 'gust' ? 1.4 : 1.0) *
        (currentLevel === 2 ? LEVEL_2_HAZARD.fireBurnMultiplier : 1.0);
    fireFuel = Math.max(tutorial.active ? 55 : 0, fireFuel - burnRate * dt);

    const warmRadius = getWarmRadius();
    const distToFire = Math.hypot(player.x - CAMP_X, player.y - CAMP_Y);
    const lantern = getPart('tent_lantern');
    const nearLitLantern = lantern && lantern.state === 'complete' && Math.hypot(player.x - lantern.x, player.y - lantern.y) <= 68;

    // Level 2 sweeping frost squall band
    const frostBandY = CAMP_Y + Math.sin(stormTime * LEVEL_2_HAZARD.frostBandSpeed) * 140;
    const inFrostBand = currentLevel === 2 && Math.abs(player.y - frostBandY) <= LEVEL_2_HAZARD.frostBandHalfWidth;

    if (warmRadius > 0 && distToFire <= warmRadius) {
      const closeness = 1 - Math.max(0, (distToFire - 30) / Math.max(1, warmRadius - 30));
      const firePower = 0.55 + (fireFuel / 100) * 0.65;
      const gain = (16 + closeness * 24) * firePower;
      heat = Math.min(100, heat + gain * dt);
      player.shiver = Math.max(0, player.shiver - dt * 3);
    } else if (nearLitLantern) {
      heat = Math.min(100, heat + 7.5 * dt);
      player.shiver = Math.max(0, player.shiver - dt * 2);
    } else {
      let chill = tutorial.active ? 3.2 : 4.9 + Math.min(3.8, stormTime * 0.025);
      if (!tutorial.active) {
        if (fireFuel <= 0.4) chill += 2.6;
        if (wind.phase === 'gust') chill *= sheltered ? 1.05 : 1.72;
        else if (wind.phase === 'warn') chill *= 1.15;
      }
      if (currentLevel === 2) {
        chill *= LEVEL_2_HAZARD.chillMultiplier;
        if (inFrostBand && !sheltered) chill *= 1.35;
      }
      if (shieldTimer > 0) chill *= 0.28;

      const minHeat = tutorial.active ? 28 : 0;
      heat = Math.max(minHeat, heat - chill * dt);
      player.shiver = Math.max(0, Math.min(1, (48 - heat) / 48));
    }

    if (!tutorial.active && heat < 24 && heat > 0) audio.lowHeatPulse(elapsed);

    player.breathTimer -= dt;
    if (player.breathTimer <= 0) {
      player.breathTimer = heat < 45 ? 0.85 : 1.65;
      particles.push({
        x: player.x + Math.cos(player.angle) * 9,
        y: player.y + Math.sin(player.angle) * 9 - 3,
        vx: Math.cos(player.angle) * 9 + wind.dirX * (14 + wind.strength * 55),
        vy: Math.sin(player.angle) * 5 - 8,
        size: 2.8,
        color: 'rgba(225, 242, 255, 0.34)',
        life: 0.6,
        maxLife: 0.6,
        kind: 'smoke',
      });
    }

    if (player.tossCooldown > 0) player.tossCooldown -= dt;

    // Update hover/proximity selection & complete queued click-to-interact actions
    updateInteractiveParts(dt);

    // Advance bob animations for dynamic post-tutorial pickups (collected via E/Space or Click through same dispatchAction!)
    for (let i = dynamicItems.length - 1; i >= 0; i--) {
      const it = dynamicItems[i];
      it.age += dt;
      it.bob += dt * 3.4;
      // Direct physical contact (walking straight onto pickup center) routes through the same collect-once action
      if (Math.hypot(player.x - it.x, player.y - it.y) <= player.r + it.r * 0.55) {
        dispatchAction('interact', { targetId: it.id, source: 'contact' });
      }
    }

    if (!tutorial.active) {
      spawnTimer -= dt;
      if (spawnTimer <= 0 && dynamicItems.length < 6) {
        spawnDynamicItem();
        const fuelOnMap = dynamicItems.filter((it) => it.kind === 'wood' || it.kind === 'coal').length;
        if (fuelOnMap < 2) spawnDynamicItem('wood');
        spawnTimer = Math.max(1.8, 3.2 - stormTime * 0.01);
      }
    }

    if (currentLevel === 2 && suppliesCollected >= 3 && fireFuel >= 40 && heat >= 30) {
      winGame('You adapted Ice Camp to survive the frost squalls, maintain heat, and secure 3 supplies.');
      return;
    }

    if (heat <= 0) {
      endGame(
        fireFuel <= 0.5
          ? 'The campfire died out before you could haul fresh fuel back.'
          : 'You wandered too far from the warmth as the frost closed in.'
      );
      return;
    }

    updateHud();
  }

  // Rendering helpers
  function drawAurora(targetCtx) {
    targetCtx.save();
    for (let b = 0; b < 2; b++) {
      const baseY = 26 + b * 18;
      const grad = targetCtx.createLinearGradient(0, baseY - 18, 0, baseY + 34);
      if (b === 0) {
        grad.addColorStop(0, 'rgba(92, 198, 178, 0)');
        grad.addColorStop(0.5, 'rgba(92, 198, 178, 0.085)');
        grad.addColorStop(1, 'rgba(92, 198, 178, 0)');
      } else {
        grad.addColorStop(0, 'rgba(116, 178, 224, 0)');
        grad.addColorStop(0.5, 'rgba(116, 178, 224, 0.065)');
        grad.addColorStop(1, 'rgba(116, 178, 224, 0)');
      }
      targetCtx.fillStyle = grad;
      targetCtx.beginPath();
      targetCtx.moveTo(0, baseY + 26);
      for (let x = 0; x <= WORLD_W; x += 48) {
        const wave = Math.sin(x * 0.0085 + globalTime * 0.35 + b * 2.1) * 11;
        targetCtx.lineTo(x, baseY + wave);
      }
      targetCtx.lineTo(WORLD_W, baseY + 32);
      targetCtx.lineTo(0, baseY + 32);
      targetCtx.closePath();
      targetCtx.fill();
    }
    targetCtx.restore();
  }

  function drawSled(targetCtx) {
    targetCtx.save();
    targetCtx.translate(sledProp.x, sledProp.y);
    targetCtx.rotate(sledProp.angle);
    targetCtx.fillStyle = 'rgba(6, 13, 24, 0.34)';
    targetCtx.beginPath();
    targetCtx.ellipse(2, 6, 24, 12, 0, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.strokeStyle = '#384654';
    targetCtx.lineWidth = 3;
    targetCtx.lineCap = 'round';
    targetCtx.beginPath();
    targetCtx.moveTo(-20, -7);
    targetCtx.lineTo(22, -7);
    targetCtx.moveTo(-20, 7);
    targetCtx.lineTo(22, 7);
    targetCtx.stroke();
    targetCtx.fillStyle = '#4f4842';
    targetCtx.beginPath();
    targetCtx.roundRect(-16, -6, 30, 12, 2);
    targetCtx.fill();
    targetCtx.fillStyle = 'rgba(182, 212, 236, 0.45)';
    targetCtx.beginPath();
    targetCtx.ellipse(-8, -1, 9, 4.5, 0, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  function drawFlagStakes(targetCtx) {
    for (const fs of flagStakes) {
      const flutter = Math.sin(globalTime * (3.2 + wind.strength * 8) + fs.phase) * (1.8 + wind.strength * 4);
      targetCtx.save();
      targetCtx.translate(fs.x, fs.y);
      targetCtx.strokeStyle = 'rgba(120, 146, 170, 0.55)';
      targetCtx.lineWidth = 2;
      targetCtx.beginPath();
      targetCtx.moveTo(0, 4);
      targetCtx.lineTo(0, -14);
      targetCtx.stroke();
      targetCtx.fillStyle = 'rgba(168, 92, 72, 0.55)';
      targetCtx.beginPath();
      targetCtx.moveTo(0, -14);
      targetCtx.lineTo(10 + wind.strength * 6, -11 + flutter * 0.4);
      targetCtx.lineTo(0, -8);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.restore();
    }
  }

  function drawWarmthGlow(targetCtx) {
    const lantern = getPart('tent_lantern');
    if (lantern && lantern.state === 'complete') {
      targetCtx.save();
      const lg = targetCtx.createRadialGradient(lantern.x, lantern.y, 4, lantern.x, lantern.y, 70);
      lg.addColorStop(0, 'rgba(255, 214, 118, 0.34)');
      lg.addColorStop(0.55, 'rgba(255, 168, 72, 0.14)');
      lg.addColorStop(1, 'rgba(255, 168, 72, 0)');
      targetCtx.fillStyle = lg;
      targetCtx.beginPath();
      targetCtx.arc(lantern.x, lantern.y, 70, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }

    const r = getWarmRadius();
    if (r <= 1) return;

    const flicker = 1 + Math.sin(globalTime * 8.3) * 0.02 + Math.sin(globalTime * 13.7) * 0.014;
    const gr = r * flicker;

    targetCtx.save();
    const grad = targetCtx.createRadialGradient(CAMP_X, CAMP_Y, 8, CAMP_X, CAMP_Y, gr);
    grad.addColorStop(0, 'rgba(255, 184, 78, 0.42)');
    grad.addColorStop(0.36, 'rgba(255, 132, 44, 0.22)');
    grad.addColorStop(0.75, 'rgba(255, 108, 36, 0.08)');
    grad.addColorStop(1, 'rgba(255, 108, 36, 0)');
    targetCtx.fillStyle = grad;
    targetCtx.beginPath();
    targetCtx.arc(CAMP_X, CAMP_Y, gr, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.strokeStyle = 'rgba(255, 208, 128, 0.4)';
    targetCtx.lineWidth = 1.8;
    targetCtx.setLineDash([6, 8]);
    targetCtx.lineDashOffset = -globalTime * 12;
    targetCtx.beginPath();
    targetCtx.arc(CAMP_X, CAMP_Y, r, 0, Math.PI * 2);
    targetCtx.stroke();
    targetCtx.restore();
  }

  function drawFootprints(targetCtx) {
    for (const fp of footprints) {
      const a = (fp.life / fp.maxLife) * 0.28;
      targetCtx.save();
      targetCtx.translate(fp.x, fp.y);
      targetCtx.rotate(fp.angle);
      targetCtx.fillStyle = `rgba(10, 22, 38, ${a.toFixed(3)})`;
      targetCtx.beginPath();
      targetCtx.ellipse(0, 0, 3.8, 2, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }
  }

  function drawCheckBadge(targetCtx, x, y, color = '#7affd4') {
    targetCtx.save();
    targetCtx.translate(x, y);
    targetCtx.fillStyle = '#0c1f2e';
    targetCtx.strokeStyle = color;
    targetCtx.lineWidth = 1.6;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 7, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.stroke();
    targetCtx.strokeStyle = color;
    targetCtx.lineWidth = 1.8;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';
    targetCtx.beginPath();
    targetCtx.moveTo(-3, 0.2);
    targetCtx.lineTo(-0.8, 2.5);
    targetCtx.lineTo(3.4, -2.4);
    targetCtx.stroke();
    targetCtx.restore();
  }

  function drawSelectionFrame(targetCtx, part) {
    const pulse = 0.5 + 0.5 * Math.sin(globalTime * 7);
    const { rx, ry } = getShapeBounds(part);
    const pad = 6 + pulse * 3;
    const accent = part.kind === 'supply' ? '#7affef' : '#ffe082';

    targetCtx.save();
    targetCtx.translate(part.x, part.y);
    targetCtx.strokeStyle = accent;
    targetCtx.lineWidth = 2.2;

    if (part.shape.type === 'circle') {
      targetCtx.setLineDash([5, 5]);
      targetCtx.lineDashOffset = -globalTime * 16;
      targetCtx.beginPath();
      targetCtx.arc(0, 0, rx + pad, 0, Math.PI * 2);
      targetCtx.stroke();
    } else {
      const x1 = -(rx + pad);
      const y1 = -(ry + pad);
      const x2 = rx + pad;
      const y2 = ry + pad;
      const c = 8;
      targetCtx.lineCap = 'round';
      targetCtx.beginPath();
      targetCtx.moveTo(x1, y1 + c); targetCtx.lineTo(x1, y1); targetCtx.lineTo(x1 + c, y1);
      targetCtx.moveTo(x2 - c, y1); targetCtx.lineTo(x2, y1); targetCtx.lineTo(x2, y1 + c);
      targetCtx.moveTo(x1, y2 - c); targetCtx.lineTo(x1, y2); targetCtx.lineTo(x1 + c, y2);
      targetCtx.moveTo(x2 - c, y2); targetCtx.lineTo(x2, y2); targetCtx.lineTo(x2, y2 - c);
      targetCtx.stroke();
    }
    targetCtx.restore();
  }

  function drawInteractivePart(targetCtx, part) {
    const isSelected = part.state === 'selected';
    const isComplete = part.state === 'complete';
    const scaleBoost = isSelected ? 1.12 : 1;
    const hover = isComplete ? 0 : Math.sin(part.bob) * 2.2;

    if (part.kind === 'hearth') {
      drawCampfire(targetCtx, part);
      return;
    }

    if (isSelected) {
      drawSelectionFrame(targetCtx, part);
    }

    targetCtx.save();
    targetCtx.translate(part.x, part.y);

    if (part.kind === 'wood') {
      if (isComplete) {
        targetCtx.fillStyle = 'rgba(14, 24, 36, 0.34)';
        targetCtx.strokeStyle = 'rgba(255, 224, 152, 0.35)';
        targetCtx.lineWidth = 1.4;
        targetCtx.setLineDash([4, 4]);
        targetCtx.beginPath();
        targetCtx.roundRect(-15, -10, 30, 20, 6);
        targetCtx.fill();
        targetCtx.stroke();
        targetCtx.setLineDash([]);
        targetCtx.strokeStyle = 'rgba(218, 184, 134, 0.5)';
        targetCtx.lineWidth = 1.6;
        targetCtx.beginPath();
        targetCtx.moveTo(-6, -2);
        targetCtx.quadraticCurveTo(0, 4, 7, -1);
        targetCtx.stroke();
        drawCheckBadge(targetCtx, 13, -9, '#ffd97d');
      } else {
        targetCtx.scale(scaleBoost, scaleBoost);
        targetCtx.fillStyle = 'rgba(4, 10, 18, 0.56)';
        targetCtx.beginPath();
        targetCtx.ellipse(0, 10, 15, 7, 0, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.fillStyle = isSelected ? 'rgba(255, 218, 118, 0.45)' : 'rgba(255, 198, 102, 0.28)';
        targetCtx.beginPath();
        targetCtx.arc(0, hover, 21, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.translate(0, hover);
        drawWoodGlyph(targetCtx, isSelected);
      }
    } else if (part.kind === 'coal') {
      if (isComplete) {
        targetCtx.fillStyle = 'rgba(18, 22, 30, 0.58)';
        targetCtx.strokeStyle = 'rgba(255, 180, 96, 0.35)';
        targetCtx.lineWidth = 1.4;
        targetCtx.beginPath();
        targetCtx.arc(0, 0, 13, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.stroke();
        targetCtx.fillStyle = 'rgba(255, 128, 48, 0.28)';
        targetCtx.beginPath();
        targetCtx.arc(0, 0, 4.5, 0, Math.PI * 2);
        targetCtx.fill();
        drawCheckBadge(targetCtx, 12, -10, '#ffbe66');
      } else {
        targetCtx.scale(scaleBoost, scaleBoost);
        targetCtx.fillStyle = 'rgba(4, 10, 18, 0.56)';
        targetCtx.beginPath();
        targetCtx.ellipse(0, 10, 13, 6.5, 0, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.fillStyle = isSelected ? 'rgba(255, 178, 72, 0.5)' : 'rgba(255, 152, 48, 0.32)';
        targetCtx.beginPath();
        targetCtx.arc(0, hover, 20, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.translate(0, hover);
        drawCoalGlyph(targetCtx, part.bob, isSelected);
      }
    } else if (part.kind === 'supply') {
      if (isComplete) {
        targetCtx.fillStyle = 'rgba(16, 46, 54, 0.58)';
        targetCtx.strokeStyle = 'rgba(122, 255, 239, 0.45)';
        targetCtx.lineWidth = 1.6;
        targetCtx.beginPath();
        targetCtx.roundRect(-12, -8, 24, 18, 3.5);
        targetCtx.fill();
        targetCtx.stroke();
        targetCtx.fillStyle = 'rgba(8, 20, 28, 0.8)';
        targetCtx.fillRect(-8, -5, 16, 10);
        targetCtx.fillStyle = '#246c75';
        targetCtx.fillRect(-16, -9, 5, 10);
        targetCtx.fillRect(11, -9, 5, 10);
        drawCheckBadge(targetCtx, 13, -10, '#7affef');
      } else {
        targetCtx.scale(scaleBoost, scaleBoost);
        targetCtx.fillStyle = 'rgba(4, 10, 18, 0.56)';
        targetCtx.beginPath();
        targetCtx.ellipse(0, 10, 14, 6.8, 0, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.fillStyle = isSelected ? 'rgba(98, 255, 236, 0.48)' : 'rgba(72, 248, 224, 0.3)';
        targetCtx.beginPath();
        targetCtx.arc(0, hover, 21, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.translate(0, hover);
        drawSupplyGlyph(targetCtx, isSelected);
      }
    } else if (part.kind === 'lantern') {
      targetCtx.scale(scaleBoost, scaleBoost);
      targetCtx.fillStyle = 'rgba(4, 10, 18, 0.5)';
      targetCtx.beginPath();
      targetCtx.ellipse(0, 10, 10, 5, 0, 0, Math.PI * 2);
      targetCtx.fill();
      if (isComplete) {
        targetCtx.fillStyle = 'rgba(255, 214, 118, 0.5)';
        targetCtx.beginPath();
        targetCtx.arc(0, -1, 18 + Math.sin(globalTime * 8) * 1.6, 0, Math.PI * 2);
        targetCtx.fill();
      } else if (isSelected) {
        targetCtx.fillStyle = 'rgba(255, 216, 128, 0.34)';
        targetCtx.beginPath();
        targetCtx.arc(0, -1, 17, 0, Math.PI * 2);
        targetCtx.fill();
      }
      targetCtx.fillStyle = '#2d3742';
      targetCtx.fillRect(-7, 5, 14, 4);
      targetCtx.fillRect(-8, -9, 16, 3.5);
      targetCtx.fillStyle = isComplete ? '#ffe28a' : isSelected ? '#ffb85c' : '#586d80';
      targetCtx.strokeStyle = isComplete ? '#fff7d6' : isSelected ? '#ffe5ad' : '#95adc2';
      targetCtx.lineWidth = 1.6;
      targetCtx.beginPath();
      targetCtx.roundRect(-6, -5.5, 12, 11, 2.5);
      targetCtx.fill();
      targetCtx.stroke();
      targetCtx.strokeStyle = '#9bb0c2';
      targetCtx.lineWidth = 1.4;
      targetCtx.beginPath();
      targetCtx.arc(0, -9, 5, Math.PI, Math.PI * 2);
      targetCtx.stroke();
      if (isComplete) {
        drawCheckBadge(targetCtx, 11, -11, '#ffd97d');
      }
    }

    targetCtx.restore();

    const isTutorialTarget =
      tutorial.active &&
      ((tutorial.step === 1 && part.id === 'wood_cache') ||
        (tutorial.step === 2 && part.id === 'hearth') ||
        (tutorial.step === 3 && part.id === 'supply_crate'));

    if (mode === 'playing' && isSelected && !isTutorialTarget) {
      const bindLabel = part.kind === 'hearth' ? 'F/Click' : 'E/Click';
      drawTagPill(targetCtx, part.x, part.y - (part.kind === 'hearth' ? 48 : 30), `${bindLabel} · ${part.actionLabel}`, '#ffe082');
    }
  }

  function drawWoodGlyph(targetCtx, bright = false) {
    targetCtx.fillStyle = bright ? '#b56024' : '#9e5420';
    targetCtx.strokeStyle = bright ? '#fff0cf' : '#ffdfb0';
    targetCtx.lineWidth = bright ? 2 : 1.6;
    targetCtx.beginPath();
    targetCtx.roundRect(-13, -2.5, 26, 7.8, 3.8);
    targetCtx.fill();
    targetCtx.stroke();
    targetCtx.fillStyle = bright ? '#df7c30' : '#c86f2c';
    targetCtx.beginPath();
    targetCtx.roundRect(-10.5, -8.5, 23, 7.8, 3.8);
    targetCtx.fill();
    targetCtx.stroke();
    targetCtx.fillStyle = '#ffebb8';
    targetCtx.beginPath();
    targetCtx.ellipse(11.5, 1.3, 2.7, 3.4, 0, 0, Math.PI * 2);
    targetCtx.ellipse(10.5, -4.6, 2.5, 3.2, 0, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.strokeStyle = '#fff3d4';
    targetCtx.lineWidth = 2;
    targetCtx.beginPath();
    targetCtx.moveTo(-2, -9.5);
    targetCtx.lineTo(-2, 5.5);
    targetCtx.stroke();
  }

  function drawCoalGlyph(targetCtx, bob, bright = false) {
    targetCtx.fillStyle = bright ? '#222a38' : '#181e28';
    targetCtx.strokeStyle = bright ? '#ffd782' : '#ffbe66';
    targetCtx.lineWidth = bright ? 2 : 1.6;
    targetCtx.beginPath();
    targetCtx.moveTo(-10, 5.5);
    targetCtx.lineTo(-11.5, -3.5);
    targetCtx.lineTo(-2.5, -11);
    targetCtx.lineTo(9, -7.5);
    targetCtx.lineTo(11.5, 2.8);
    targetCtx.lineTo(2, 9);
    targetCtx.closePath();
    targetCtx.fill();
    targetCtx.stroke();
    const glow = 0.8 + 0.2 * Math.sin(globalTime * 6 + bob);
    targetCtx.strokeStyle = `rgba(255, 160, 48, ${glow.toFixed(3)})`;
    targetCtx.lineWidth = 2.4;
    targetCtx.beginPath();
    targetCtx.moveTo(-6, 1.5);
    targetCtx.lineTo(0, -2.5);
    targetCtx.lineTo(6, 1.5);
    targetCtx.moveTo(0, -2.5);
    targetCtx.lineTo(1, -7);
    targetCtx.stroke();
  }

  function drawSupplyGlyph(targetCtx, bright = false) {
    targetCtx.fillStyle = bright ? '#1a9daa' : '#14828e';
    targetCtx.strokeStyle = bright ? '#f0fffe' : '#d2fff8';
    targetCtx.lineWidth = bright ? 2.4 : 2;
    targetCtx.beginPath();
    targetCtx.roundRect(-11.5, -10.5, 23, 21, 4);
    targetCtx.fill();
    targetCtx.stroke();
    targetCtx.fillStyle = '#ffffff';
    targetCtx.fillRect(-2.5, -5.8, 5, 11.6);
    targetCtx.fillRect(-5.8, -2.5, 11.6, 5);
  }

  function drawCampfire(targetCtx, hearthPart) {
    const ratio = Math.max(0, Math.min(1, fireFuel / 100));
    const isSelected = hearthPart && hearthPart.state === 'selected';
    const isComplete = hearthPart && hearthPart.state === 'complete';

    if (isSelected) {
      drawSelectionFrame(targetCtx, hearthPart);
    }

    targetCtx.save();
    targetCtx.translate(CAMP_X, CAMP_Y);

    if (isComplete) {
      targetCtx.strokeStyle = 'rgba(255, 224, 128, 0.72)';
      targetCtx.lineWidth = 2.6;
      targetCtx.beginPath();
      targetCtx.arc(0, 0, 38 + Math.sin(globalTime * 6) * 2, 0, Math.PI * 2);
      targetCtx.stroke();
    }

    targetCtx.fillStyle = 'rgba(7, 11, 17, 0.56)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 3, 29, 25, 0, 0, Math.PI * 2);
    targetCtx.fill();

    for (const st of fireStones) {
      targetCtx.save();
      targetCtx.translate(st.x, st.y);
      targetCtx.rotate(st.rot);
      const tone = Math.round(96 * st.shade);
      targetCtx.fillStyle = `rgb(${tone}, ${tone + 8}, ${tone + 18})`;
      targetCtx.beginPath();
      targetCtx.ellipse(0, 0, st.rx, st.ry, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = ratio > 0.1 ? 'rgba(255, 206, 134, 0.36)' : 'rgba(200, 224, 245, 0.28)';
      targetCtx.beginPath();
      targetCtx.ellipse(-1, -1, st.rx * 0.65, st.ry * 0.45, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }

    targetCtx.strokeStyle = '#5c341d';
    targetCtx.lineWidth = 6;
    targetCtx.lineCap = 'round';
    targetCtx.beginPath();
    targetCtx.moveTo(-14, 6);
    targetCtx.lineTo(13, -7);
    targetCtx.moveTo(-12, -8);
    targetCtx.lineTo(14, 7);
    targetCtx.stroke();

    const emberAlpha = 0.28 + ratio * 0.68 + Math.sin(globalTime * 6) * 0.06;
    targetCtx.fillStyle = `rgba(255, 92, 32, ${Math.min(1, emberAlpha).toFixed(3)})`;
    targetCtx.beginPath();
    targetCtx.ellipse(0, 1, 11, 7.5, 0, 0, Math.PI * 2);
    targetCtx.fill();

    if (ratio > 0.02) {
      const hScale = (0.44 + ratio * 0.82) * (isComplete ? 1.12 : isSelected ? 1.05 : 1);
      const sway = Math.sin(globalTime * 11.2) * 3 + wind.dirX * wind.strength * 7;
      const sway2 = Math.cos(globalTime * 14.5) * 2.4 + wind.dirX * wind.strength * 5;

      targetCtx.fillStyle = '#ff632b';
      targetCtx.beginPath();
      targetCtx.moveTo(-12 * hScale, 2);
      targetCtx.quadraticCurveTo(-13 * hScale, -16 * hScale, sway, -34 * hScale);
      targetCtx.quadraticCurveTo(13 * hScale, -16 * hScale, 12 * hScale, 2);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = '#ffab36';
      targetCtx.beginPath();
      targetCtx.moveTo(-8.5 * hScale, 2);
      targetCtx.quadraticCurveTo(-8 * hScale, -11 * hScale, sway2 * 0.8, -24 * hScale);
      targetCtx.quadraticCurveTo(8.5 * hScale, -11 * hScale, 8.5 * hScale, 2);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = '#fff3b8';
      targetCtx.beginPath();
      targetCtx.moveTo(-4.8 * hScale, 1.5);
      targetCtx.quadraticCurveTo(-4.2 * hScale, -7 * hScale, sway * 0.35, -14 * hScale);
      targetCtx.quadraticCurveTo(4.2 * hScale, -7 * hScale, 4.8 * hScale, 1.5);
      targetCtx.closePath();
      targetCtx.fill();
    }

    if (isComplete) {
      drawCheckBadge(targetCtx, 25, -24, '#ffd97d');
    }

    targetCtx.restore();

    const isTutorialTarget = tutorial.active && tutorial.step === 2;
    if (mode === 'playing' && isSelected && !isTutorialTarget) {
      drawTagPill(targetCtx, CAMP_X, CAMP_Y - 48, 'F/Click · Stoke', '#ffe082');
    }
  }

  function drawObstacle(targetCtx, ob) {
    targetCtx.save();
    targetCtx.translate(ob.x, ob.y);

    if (ob.kind === 'tent') {
      targetCtx.fillStyle = 'rgba(6, 13, 24, 0.36)';
      targetCtx.beginPath();
      targetCtx.ellipse(7, 10, 42, 24, ob.angle || 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.rotate(ob.angle || 0);
      targetCtx.strokeStyle = 'rgba(195, 220, 242, 0.22)';
      targetCtx.lineWidth = 1.3;
      targetCtx.beginPath();
      targetCtx.moveTo(-34, 0);
      targetCtx.lineTo(-48, -7);
      targetCtx.moveTo(34, 0);
      targetCtx.lineTo(48, 7);
      targetCtx.stroke();
      targetCtx.fillStyle = '#204454';
      targetCtx.beginPath();
      targetCtx.moveTo(-34, -20);
      targetCtx.lineTo(34, -20);
      targetCtx.lineTo(36, 0);
      targetCtx.lineTo(-36, 0);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.fillStyle = '#8b573b';
      targetCtx.beginPath();
      targetCtx.moveTo(-36, 0);
      targetCtx.lineTo(36, 0);
      targetCtx.lineTo(32, 20);
      targetCtx.lineTo(-32, 20);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.strokeStyle = 'rgba(20, 30, 40, 0.28)';
      targetCtx.lineWidth = 1.2;
      targetCtx.beginPath();
      targetCtx.moveTo(-14, 0);
      targetCtx.lineTo(-12, 20);
      targetCtx.moveTo(10, 0);
      targetCtx.lineTo(8, 20);
      targetCtx.stroke();
      targetCtx.fillStyle = '#bfd5e8';
      targetCtx.beginPath();
      targetCtx.roundRect(-32, -6, 64, 9.5, 4.5);
      targetCtx.fill();
      targetCtx.strokeStyle = '#4e3b2e';
      targetCtx.lineWidth = 2.4;
      targetCtx.beginPath();
      targetCtx.moveTo(-37, 0);
      targetCtx.lineTo(37, 0);
      targetCtx.stroke();
      targetCtx.fillStyle = '#182633';
      targetCtx.beginPath();
      targetCtx.moveTo(8, 20);
      targetCtx.lineTo(18, 5);
      targetCtx.lineTo(27, 20);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.fillStyle = 'rgba(255, 204, 112, 0.36)';
      targetCtx.beginPath();
      targetCtx.arc(17.5, 16, 2.5, 0, Math.PI * 2);
      targetCtx.fill();
    } else {
      targetCtx.fillStyle = 'rgba(6, 13, 24, 0.34)';
      targetCtx.beginPath();
      targetCtx.ellipse(6, 8, ob.r * 1.04, ob.r * 0.78, 0.15, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = '#334658';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.92, ob.r * 0.2);
      targetCtx.lineTo(-ob.r * 0.58, -ob.r * 0.62);
      targetCtx.lineTo(ob.r * 0.24, -ob.r * 0.8);
      targetCtx.lineTo(ob.r * 0.92, -ob.r * 0.18);
      targetCtx.lineTo(ob.r * 0.72, ob.r * 0.62);
      targetCtx.lineTo(-ob.r * 0.32, ob.r * 0.76);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.fillStyle = '#233140';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.32, ob.r * 0.76);
      targetCtx.lineTo(ob.r * 0.72, ob.r * 0.62);
      targetCtx.lineTo(ob.r * 0.92, -ob.r * 0.18);
      targetCtx.lineTo(0, ob.r * 0.08);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.fillStyle = '#a8c2d8';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.62, -ob.r * 0.5);
      targetCtx.quadraticCurveTo(-ob.r * 0.1, -ob.r * 0.92, ob.r * 0.52, -ob.r * 0.56);
      targetCtx.quadraticCurveTo(ob.r * 0.12, -ob.r * 0.12, -ob.r * 0.45, -ob.r * 0.18);
      targetCtx.closePath();
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawDynamicItem(targetCtx, it) {
    const pop = Math.min(1, it.age / 0.28);
    const bounce = pop < 1 ? 0.4 + 0.6 * Math.sin(pop * Math.PI * 0.5) * (1 + (1 - pop) * 0.25) : 1;
    const hover = Math.sin(it.bob) * 2.4;

    targetCtx.save();
    targetCtx.translate(it.x, it.y);
    targetCtx.scale(bounce, bounce);

    targetCtx.fillStyle = 'rgba(4, 10, 18, 0.56)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 10, 14, 6.8, 0, 0, Math.PI * 2);
    targetCtx.fill();

    const haloColor =
      it.kind === 'supply'
        ? 'rgba(72, 248, 224, 0.34)'
        : it.kind === 'coal'
          ? 'rgba(255, 152, 48, 0.36)'
          : it.kind === 'flare'
            ? 'rgba(255, 104, 156, 0.38)'
            : 'rgba(255, 198, 102, 0.32)';
    targetCtx.fillStyle = haloColor;
    targetCtx.beginPath();
    targetCtx.arc(0, hover, 20 + Math.sin(it.bob) * 2, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.translate(0, hover);

    if (it.kind === 'wood') drawWoodGlyph(targetCtx, false);
    else if (it.kind === 'coal') drawCoalGlyph(targetCtx, it.bob, false);
    else if (it.kind === 'supply') drawSupplyGlyph(targetCtx, false);
    else if (it.kind === 'flare') {
      targetCtx.rotate(-0.45);
      targetCtx.fillStyle = '#ff3b73';
      targetCtx.strokeStyle = '#ffe6ee';
      targetCtx.lineWidth = 1.6;
      targetCtx.beginPath();
      targetCtx.roundRect(-11.5, -4.8, 20, 9.6, 3.8);
      targetCtx.fill();
      targetCtx.stroke();
      targetCtx.fillStyle = '#fff0a6';
      targetCtx.beginPath();
      targetCtx.arc(9, 0, 5.2 + Math.sin(globalTime * 12) * 1.2, 0, Math.PI * 2);
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawTagPill(targetCtx, tx, bottomY, label, accent) {
    targetCtx.save();
    targetCtx.font = '800 12px "Segoe UI", system-ui, sans-serif';
    const textW = targetCtx.measureText(label).width;
    const pillW = textW + 20;
    const pillH = 24;
    const px = Math.max(8, Math.min(WORLD_W - pillW - 8, tx - pillW * 0.5));
    const py = Math.max(8, bottomY - pillH);

    targetCtx.fillStyle = 'rgba(8, 18, 30, 0.92)';
    targetCtx.strokeStyle = accent;
    targetCtx.lineWidth = 1.6;
    targetCtx.beginPath();
    targetCtx.roundRect(px, py, pillW, pillH, 999);
    targetCtx.fill();
    targetCtx.stroke();

    const arrowX = Math.max(px + 10, Math.min(px + pillW - 10, tx));
    targetCtx.fillStyle = accent;
    targetCtx.beginPath();
    targetCtx.moveTo(arrowX - 5, py + pillH - 0.5);
    targetCtx.lineTo(arrowX + 5, py + pillH - 0.5);
    targetCtx.lineTo(arrowX, py + pillH + 6);
    targetCtx.closePath();
    targetCtx.fill();

    targetCtx.fillStyle = '#fff9ee';
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.fillText(label, px + pillW * 0.5, py + pillH * 0.5 + 0.5);
    targetCtx.restore();
  }

  function drawTutorialHint(targetCtx) {
    if (mode !== 'playing' || !tutorial.active) return;

    let part = null;
    let label = '';
    let accent = '#ffd97d';
    let ringR = 26;
    let yOffset = 34;

    if (tutorial.step === 1) {
      part = getPart('wood_cache');
      label = 'Grab wood (E / Click)';
      accent = '#ffd97d';
      ringR = 26;
      yOffset = 30;
    } else if (tutorial.step === 2) {
      part = getPart('hearth');
      label = 'Stoke fire (F / Click)';
      accent = '#ffbc5e';
      ringR = 46;
      yOffset = 50;
    } else if (tutorial.step === 3) {
      part = getPart('supply_crate');
      label = 'Get supply (E / Click)';
      accent = '#7affef';
      ringR = 26;
      yOffset = 30;
    }
    if (!part) return;

    const pulse = Math.sin(globalTime * 5.2);
    targetCtx.save();
    targetCtx.strokeStyle = accent;
    targetCtx.globalAlpha = 0.42 + 0.35 * (0.5 + 0.5 * pulse);
    targetCtx.lineWidth = 2.4;
    targetCtx.beginPath();
    targetCtx.arc(part.x, part.y, ringR + pulse * 3.5, 0, Math.PI * 2);
    targetCtx.stroke();
    targetCtx.restore();

    drawTagPill(targetCtx, part.x, part.y - yOffset + pulse * 3, label, accent);
  }

  function drawTossedLogs(targetCtx) {
    for (const tl of tossedLogs) {
      const p = tl.t;
      const x = tl.startX + (CAMP_X - tl.startX) * p;
      const y = tl.startY + (CAMP_Y - 5 - tl.startY) * p - Math.sin(p * Math.PI) * 32;
      targetCtx.save();
      targetCtx.translate(x, y);
      targetCtx.rotate(p * Math.PI * 3);
      targetCtx.fillStyle = tl.kind === 'coal' ? '#2c3440' : '#c86f2c';
      targetCtx.strokeStyle = tl.kind === 'coal' ? '#ffbe66' : '#ffdfb0';
      targetCtx.lineWidth = 1.2;
      targetCtx.beginPath();
      targetCtx.roundRect(-6.5, -3.2, 13, 6.4, 2.5);
      targetCtx.fill();
      targetCtx.stroke();
      targetCtx.restore();
    }
  }

  function drawPlayer(targetCtx) {
    const shiverX = player.shiver > 0.1 ? Math.sin(globalTime * 48) * 1.5 * player.shiver : 0;
    const bob = Math.abs(Math.sin(player.walkPhase)) * 2;

    if (shieldTimer > 0) {
      targetCtx.save();
      targetCtx.strokeStyle = `rgba(255, 178, 198, ${(0.38 + Math.sin(globalTime * 8) * 0.16).toFixed(3)})`;
      targetCtx.lineWidth = 2.4;
      targetCtx.beginPath();
      targetCtx.arc(player.x, player.y, 25, 0, Math.PI * 2);
      targetCtx.stroke();
      targetCtx.restore();
    }

    if (player.scarf.length > 1) {
      targetCtx.save();
      targetCtx.strokeStyle = '#ff4b42';
      targetCtx.lineWidth = 5;
      targetCtx.lineCap = 'round';
      targetCtx.lineJoin = 'round';
      targetCtx.beginPath();
      targetCtx.moveTo(player.scarf[0].x, player.scarf[0].y);
      for (let i = 1; i < player.scarf.length; i++) {
        targetCtx.lineTo(player.scarf[i].x, player.scarf[i].y);
      }
      targetCtx.stroke();
      targetCtx.restore();
    }

    targetCtx.save();
    targetCtx.translate(player.x + shiverX, player.y);

    targetCtx.fillStyle = 'rgba(4, 10, 18, 0.52)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 10.5, 12, 6, 0, 0, Math.PI * 2);
    targetCtx.fill();

    if (mode === 'playing' && player.stamina < 98) {
      const frac = player.stamina / 100;
      targetCtx.strokeStyle = 'rgba(130, 225, 255, 0.72)';
      targetCtx.lineWidth = 2.3;
      targetCtx.beginPath();
      targetCtx.arc(0, 9, 17, Math.PI * 0.15, Math.PI * 0.15 + Math.PI * 0.7 * frac);
      targetCtx.stroke();
    }

    targetCtx.translate(0, -bob);
    targetCtx.rotate(player.angle);

    targetCtx.fillStyle = '#6e472d';
    targetCtx.strokeStyle = '#e0b790';
    targetCtx.lineWidth = 1.2;
    targetCtx.beginPath();
    targetCtx.roundRect(-12, -7.5, 8, 15, 2.5);
    targetCtx.fill();
    targetCtx.stroke();

    targetCtx.fillStyle = '#2b7de9';
    targetCtx.strokeStyle = '#e6f3ff';
    targetCtx.lineWidth = 1.4;
    targetCtx.beginPath();
    targetCtx.ellipse(0, 0, 10.8, 9.8, 0, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.stroke();

    targetCtx.fillStyle = '#fff3df';
    targetCtx.beginPath();
    targetCtx.arc(2.2, 0, 8, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#1d5bb0';
    targetCtx.beginPath();
    targetCtx.arc(1, 0, 6.2, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#f8d2ad';
    targetCtx.beginPath();
    targetCtx.ellipse(5.5, 0, 3.1, 4, 0, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#162738';
    targetCtx.fillRect(5.2, -3, 2, 6);

    targetCtx.restore();

    if (player.carrying.length > 0) {
      const startX = player.x - ((player.carrying.length - 1) * 8.5) / 2;
      for (let i = 0; i < player.carrying.length; i++) {
        const cx = startX + i * 8.5;
        const cy = player.y - 23;
        targetCtx.fillStyle = player.carrying[i] === 'coal' ? '#202631' : '#c86f2c';
        targetCtx.strokeStyle = player.carrying[i] === 'coal' ? '#ffbe66' : '#ffebb8';
        targetCtx.lineWidth = 1.5;
        targetCtx.beginPath();
        targetCtx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.stroke();
      }
    }
  }

  function drawPointerReticle(targetCtx) {
    if (mode !== 'playing' || !pointer.active) return;
    targetCtx.save();
    targetCtx.strokeStyle = 'rgba(255, 224, 148, 0.72)';
    targetCtx.lineWidth = 1.5;
    targetCtx.beginPath();
    targetCtx.arc(pointer.worldX, pointer.worldY, 9, 0, Math.PI * 2);
    targetCtx.stroke();
    targetCtx.fillStyle = 'rgba(255, 224, 148, 0.9)';
    targetCtx.beginPath();
    targetCtx.arc(pointer.worldX, pointer.worldY, 2.2, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  function drawPine(targetCtx, p) {
    const sway = Math.sin(globalTime * 1.9 + p.phase) * (1 + wind.strength * 4) + wind.strength * 3.5;
    targetCtx.save();
    targetCtx.translate(p.x, p.y);
    targetCtx.scale(p.scale, p.scale);
    targetCtx.fillStyle = 'rgba(6, 13, 24, 0.34)';
    targetCtx.beginPath();
    targetCtx.ellipse(5, 9, 25, 14, 0, 0, Math.PI * 2);
    targetCtx.fill();
    const layers = [
      { r: 26, y: 0, s: sway * 0.25, col: '#112733', snow: '#7f9eb8' },
      { r: 19.5, y: -10, s: sway * 0.55, col: '#153240', snow: '#9cb8cf' },
      { r: 12, y: -19, s: sway * 0.9, col: '#1a3f4d', snow: '#b8d2e6' },
    ];
    for (const ly of layers) {
      targetCtx.fillStyle = ly.col;
      targetCtx.beginPath();
      targetCtx.arc(ly.s, ly.y, ly.r, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = ly.snow;
      targetCtx.beginPath();
      targetCtx.arc(ly.s - 2.5, ly.y - 3.5, ly.r * 0.68, Math.PI * 0.9, Math.PI * 2.05);
      targetCtx.fill();
    }
    targetCtx.restore();
  }

  function drawParticles(targetCtx) {
    for (const p of particles) {
      const a = Math.max(0, p.life / p.maxLife);
      targetCtx.save();
      targetCtx.globalAlpha = a;
      targetCtx.fillStyle = p.color;
      targetCtx.beginPath();
      targetCtx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }
  }

  function drawPopups(targetCtx) {
    targetCtx.save();
    targetCtx.font = '800 12px "Segoe UI", system-ui, sans-serif';
    targetCtx.textAlign = 'center';
    for (const pp of popups) {
      const a = Math.max(0, pp.life / pp.maxLife);
      targetCtx.globalAlpha = a;
      targetCtx.lineWidth = 3;
      targetCtx.strokeStyle = 'rgba(7, 16, 28, 0.85)';
      targetCtx.strokeText(pp.text, pp.x, pp.y);
      targetCtx.fillStyle = pp.color;
      targetCtx.fillText(pp.text, pp.x, pp.y);
    }
    targetCtx.restore();
  }

  function drawFrostSquallBand(targetCtx) {
    if (currentLevel !== 2 || mode !== 'playing') return;
    const frostBandY = CAMP_Y + Math.sin(stormTime * LEVEL_2_HAZARD.frostBandSpeed) * 140;
    const halfH = LEVEL_2_HAZARD.frostBandHalfWidth;
    const isWarn = wind.phase === 'warn';
    const isActive = wind.phase === 'gust';
    const alpha = isActive ? 0.24 : isWarn ? 0.14 + 0.08 * Math.sin(globalTime * 10) : 0.07;

    targetCtx.save();
    targetCtx.fillStyle = `rgba(125, 211, 252, ${alpha.toFixed(3)})`;
    targetCtx.fillRect(0, frostBandY - halfH, WORLD_W, halfH * 2);
    targetCtx.strokeStyle = isActive ? 'rgba(186, 236, 255, 0.55)' : 'rgba(125, 211, 252, 0.28)';
    targetCtx.lineWidth = isActive ? 2 : 1.2;
    targetCtx.setLineDash([10, 10]);
    targetCtx.lineDashOffset = -globalTime * 40;
    targetCtx.beginPath();
    targetCtx.moveTo(0, frostBandY - halfH);
    targetCtx.lineTo(WORLD_W, frostBandY - halfH);
    targetCtx.moveTo(0, frostBandY + halfH);
    targetCtx.lineTo(WORLD_W, frostBandY + halfH);
    targetCtx.stroke();
    targetCtx.restore();
  }

  function drawSnowAndWind(targetCtx) {
    if (wind.strength > 0.14) {
      targetCtx.save();
      targetCtx.strokeStyle = `rgba(210, 238, 255, ${(wind.strength * 0.24).toFixed(3)})`;
      targetCtx.lineWidth = 1.4;
      const streakCount = Math.floor(8 + wind.strength * 18);
      for (let i = 0; i < streakCount; i++) {
        const sx = ((globalTime * (380 + i * 24) + i * 173) % (WORLD_W + 180)) - 90;
        const sy = ((i * 79 + globalTime * 96) % (WORLD_H + 60)) - 30;
        targetCtx.beginPath();
        targetCtx.moveTo(sx, sy);
        targetCtx.lineTo(sx - wind.dirX * (38 + wind.strength * 46), sy - wind.dirY * (14 + wind.strength * 18));
        targetCtx.stroke();
      }
      targetCtx.restore();
    }

    targetCtx.save();
    for (const s of snow) {
      targetCtx.fillStyle = `rgba(220, 238, 252, ${s.alpha})`;
      if (wind.strength > 0.45 && s.depth >= 1) {
        targetCtx.beginPath();
        targetCtx.moveTo(s.x, s.y);
        targetCtx.lineTo(s.x - wind.dirX * (6 + wind.strength * 8), s.y - wind.dirY * 3.5);
        targetCtx.strokeStyle = `rgba(220, 238, 252, ${(s.alpha * 0.85).toFixed(3)})`;
        targetCtx.lineWidth = s.r * 0.9;
        targetCtx.stroke();
      } else {
        targetCtx.beginPath();
        targetCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        targetCtx.fill();
      }
    }
    targetCtx.restore();
  }

  function render() {
    ctx.setTransform(view.scaleX, 0, 0, view.scaleY, 0, 0);

    let sx = 0;
    let sy = 0;
    if (shakeTime > 0) {
      const mag = shakeAmp * (shakeTime / 0.32);
      sx = (Math.random() - 0.5) * mag * 2;
      sy = (Math.random() - 0.5) * mag * 2;
    }

    ctx.save();
    ctx.translate(sx, sy);

    ctx.drawImage(terrainCanvas, 0, 0);
    drawAurora(ctx);
    drawSled(ctx);
    drawFlagStakes(ctx);
    drawWarmthGlow(ctx);
    drawFootprints(ctx);
    drawPointerReticle(ctx);

    const drawables = [];
    for (const ob of obstacles) {
      drawables.push({ y: ob.y + ob.r * 0.25, draw: () => drawObstacle(ctx, ob) });
    }
    for (const part of interactiveParts) {
      const sortY = part.kind === 'lantern' ? part.y + 34 : part.y;
      drawables.push({ y: sortY, draw: () => drawInteractivePart(ctx, part) });
    }
    for (const it of dynamicItems) {
      drawables.push({ y: it.y, draw: () => drawDynamicItem(ctx, it) });
    }
    drawables.push({ y: player.y + 4, draw: () => drawPlayer(ctx) });
    drawables.sort((a, b) => a.y - b.y);
    for (const d of drawables) d.draw();

    drawTossedLogs(ctx);
    drawParticles(ctx);

    for (const p of pines) drawPine(ctx, p);

    if (wind.strength > 0.05) {
      ctx.fillStyle = `rgba(175, 220, 250, ${(wind.strength * 0.1).toFixed(3)})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }

    drawSnowAndWind(ctx);
    drawFrostSquallBand(ctx);
    drawTutorialHint(ctx);
    drawPopups(ctx);

    ctx.restore();
  }

  function resize() {
    const stageStyle = window.getComputedStyle ? window.getComputedStyle(stage) : null;
    const padX = stageStyle
      ? (Number.parseFloat(stageStyle.paddingLeft) || 0) + (Number.parseFloat(stageStyle.paddingRight) || 0)
      : 32;
    const padY = stageStyle
      ? (Number.parseFloat(stageStyle.paddingTop) || 0) + (Number.parseFloat(stageStyle.paddingBottom) || 0)
      : 24;

    const stageW = stage.clientWidth || window.innerWidth;
    const stageH = stage.clientHeight || window.innerHeight;
    const availW = Math.max(160, stageW - padX - 2);
    const availH = Math.max(90, stageH - padY - 2);

    const scale = Math.min(availW / WORLD_W, availH / WORLD_H);
    const cssW = Math.max(160, Math.floor(WORLD_W * scale));
    const cssH = Math.max(90, Math.floor(WORLD_H * scale));

    view.cssW = cssW;
    view.cssH = cssH;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    if (canvasFrame) {
      canvasFrame.style.width = `${cssW}px`;
      canvasFrame.style.height = `${cssH}px`;
    }

    canvas.width = Math.max(1, Math.round(cssW * view.dpr));
    canvas.height = Math.max(1, Math.round(cssH * view.dpr));

    view.scaleX = canvas.width / WORLD_W;
    view.scaleY = canvas.height / WORLD_H;
  }

  function screenToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { x: CAMP_X, y: CAMP_Y };
    }
    const x = ((clientX - rect.left) / rect.width) * WORLD_W;
    const y = ((clientY - rect.top) / rect.height) * WORLD_H;
    return {
      x: Math.max(0, Math.min(WORLD_W, x)),
      y: Math.max(0, Math.min(WORLD_H, y)),
    };
  }

  // Keyboard bindings routed through dispatchAction
  window.addEventListener('resize', resize);

  window.addEventListener('keydown', (e) => {
    const moveKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];
    if (moveKeys.includes(e.code)) e.preventDefault();

    // Always track held movement/sprint keys
    keys.add(e.code);

    // One-shot actions ignore key repeat so one press strictly equals one action
    if (e.repeat) return;

    if (e.code === 'KeyM') {
      dispatchAction('mute', { source: 'keyboard' });
      return;
    }

    if (e.code === 'KeyR') {
      if (mode === 'playing' || mode === 'paused' || mode === 'gameover') {
        dispatchAction('retry', { source: 'keyboard' });
      }
      return;
    }

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (mode === 'playing' || mode === 'paused') {
        dispatchAction('pause', { source: 'keyboard' });
      }
      return;
    }

    if (e.code === 'Enter') {
      if (mode === 'menu' || mode === 'gameover') {
        dispatchAction('start', { source: 'keyboard' });
      }
      return;
    }

    if (e.code === 'Space') {
      if (mode === 'menu' || mode === 'gameover') {
        dispatchAction('start', { source: 'keyboard' });
      } else if (mode === 'playing') {
        dispatchAction('interact', { source: 'keyboard' });
      }
      return;
    }

    if (e.code === 'KeyE') {
      dispatchAction('interact', { source: 'keyboard' });
      return;
    }

    if (e.code === 'KeyF') {
      dispatchAction('stoke', { source: 'keyboard' });
    }
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  // Clear ALL held keyboard & pointer input whenever the window loses focus or tab hides
  window.addEventListener('blur', clearHeldInputs);
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearHeldInputs();
    });
  }

  // Pointer input routed through the EXACT same dispatchAction pipeline
  canvas.addEventListener('pointerdown', (e) => {
    const wp = screenToWorld(e.clientX, e.clientY);
    pointer.worldX = wp.x;
    pointer.worldY = wp.y;
    pointer.hovering = true;
    updatePointerReadout(wp.x, wp.y);
    if (mode !== 'playing') return;
    audio.unlock();

    // Check if the player clicked directly on a collectible part or the campfire hearth
    for (const part of interactiveParts) {
      if (part.kind === 'hearth') {
        if (hitTestPart(part, wp.x, wp.y, 10)) {
          dispatchAction('interact', { targetId: 'hearth', source: 'pointer' });
          return;
        }
      } else if (!part.collected && !collectedIds.has(part.id) && hitTestPart(part, wp.x, wp.y, 10)) {
        dispatchAction('interact', { targetId: part.id, source: 'pointer' });
        return;
      }
    }

    for (const it of dynamicItems) {
      if (!collectedIds.has(it.id) && Math.hypot(wp.x - it.x, wp.y - it.y) <= it.r + 12) {
        dispatchAction('interact', { targetId: it.id, source: 'pointer' });
        return;
      }
    }

    // Otherwise drag/hold steers movement toward the pointer
    pointer.pendingTargetId = null;
    pointer.active = true;
  });

  canvas.addEventListener('pointerleave', () => {
    pointer.hovering = false;
    if (!pointer.active) updatePointerReadout(null, null);
  });

  window.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (pointer.active || inside) {
      const wp = screenToWorld(e.clientX, e.clientY);
      pointer.worldX = wp.x;
      pointer.worldY = wp.y;
      pointer.hovering = inside;
      updatePointerReadout(wp.x, wp.y);
    } else if (pointer.hovering) {
      pointer.hovering = false;
      updatePointerReadout(null, null);
    }
  });

  window.addEventListener('pointerup', () => {
    pointer.active = false;
  });

  startBtn.addEventListener('click', () => dispatchAction('start', { source: 'pointer' }));
  if (nextLevelBtn) nextLevelBtn.addEventListener('click', () => dispatchAction('nextLevel', { source: 'pointer' }));
  restartBtn.addEventListener('click', () => dispatchAction('playAgain', { source: 'pointer' }));
  retryBarBtn.addEventListener('click', () => dispatchAction('retry', { source: 'pointer' }));
  pauseBtn.addEventListener('click', () => dispatchAction('pause', { source: 'pointer' }));
  resumeBtn.addEventListener('click', () => dispatchAction('pause', { source: 'pointer' }));
  pauseRestartBtn.addEventListener('click', () => dispatchAction('retry', { source: 'pointer' }));
  muteBtn.addEventListener('click', () => dispatchAction('mute', { source: 'pointer' }));

  // Read-only snapshots for automated verification & inspection (no external mutation)
  window.__ICE_CAMP_PARTS__ = () =>
    interactiveParts.map((p) => ({
      id: p.id,
      kind: p.kind,
      position: { x: p.x, y: p.y },
      shape: cloneShape(p.shape),
      state: p.state,
      selectedBy: p.selectedBy,
      collected: p.collected,
      resetValue: {
        x: p.resetValue.x,
        y: p.resetValue.y,
        shape: cloneShape(p.resetValue.shape),
        state: p.resetValue.state,
      },
    }));

  window.__ICE_CAMP_STATE__ = () => ({
    mode,
    score: Math.floor(score),
    heat: Math.round(heat),
    fireFuel: Math.round(fireFuel),
    suppliesCollected,
    carrying: [...player.carrying],
    collectedIds: [...collectedIds],
    heldKeys: [...keys],
    pointerActive: pointer.active,
    pointerHovering: pointer.hovering,
    lastAction: lastActionInfo ? { ...lastActionInfo } : null,
    bindings: CONTROL_BINDINGS,
  });

  // Single requestAnimationFrame loop (started exactly once!)
  let rafId = 0;
  let lastTime = 0;

  function loop(now) {
    if (lastTime === 0) lastTime = now;
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    if (mode !== 'paused') {
      globalTime += dt;
      updateSnow(dt);
      updateAmbience(dt);
      if (mode === 'playing') {
        updatePlaying(dt);
      } else {
        coldVignette.style.opacity = mode === 'gameover' ? '0.68' : '0.06';
      }
    }

    render();
    rafId = window.requestAnimationFrame(loop);
  }

  initSnow();
  resetWorld('menu');
  resize();
  rafId = window.requestAnimationFrame(loop);

  window.addEventListener('pagehide', () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  });
})();
