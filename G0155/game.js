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
    minY: 62,
    maxY: WORLD_H - 62,
  };
  const MAX_FUEL_CARRY = 4;
  const BEST_KEY = 'g0155_ice_camp_best';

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
  const restartBtn = document.getElementById('restartBtn');
  const retryBarBtn = document.getElementById('retryBarBtn');
  const muteBtn = document.getElementById('muteBtn');
  const muteIconOn = document.getElementById('muteIconOn');
  const muteIconOff = document.getElementById('muteIconOff');

  const endKicker = document.getElementById('endKicker');
  const endReason = document.getElementById('endReason');
  const endTime = document.getElementById('endTime');
  const endSupplies = document.getElementById('endSupplies');
  const endScore = document.getElementById('endScore');
  const endBest = document.getElementById('endBest');

  // Fitted canvas display metrics (backing pixels scale crisp while world stays 960x540)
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
      } else if (kind === 'flare') {
        this.tone(520, 880, 0.24, 'triangle', 0.075);
      } else {
        this.tone(190, 265, 0.1, 'triangle', 0.065);
      }
    },
    stoke() {
      this.tone(160, 420, 0.18, 'triangle', 0.085);
      this.tone(360, 640, 0.14, 'sine', 0.04);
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

  // Tactical windbreak layout tuned for the 960x540 playfield
  const obstacles = [
    { kind: 'tent', x: 256, y: 196, r: 38, shelter: true, angle: -0.22 },
    { kind: 'rock', x: 708, y: 180, r: 26, shelter: true },
    { kind: 'rock', x: 214, y: 392, r: 24, shelter: true },
    { kind: 'rock', x: 746, y: 380, r: 28, shelter: true },
    { kind: 'rock', x: 480, y: 102, r: 20, shelter: true },
  ];

  // Perimeter pines framing all four sides of the 960x540 clearing without clipping corners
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

  // Offscreen snow terrain sized to exact 960x540 logical units
  const terrainCanvas = document.createElement('canvas');
  terrainCanvas.width = WORLD_W;
  terrainCanvas.height = WORLD_H;

  function buildTerrain() {
    const tctx = terrainCanvas.getContext('2d');
    const rng = createRng(99155);

    const bg = tctx.createRadialGradient(CAMP_X, CAMP_Y, 36, CAMP_X, CAMP_Y, 610);
    bg.addColorStop(0, '#31506e');
    bg.addColorStop(0.46, '#203850');
    bg.addColorStop(0.84, '#132438');
    bg.addColorStop(1, '#0c1828');
    tctx.fillStyle = bg;
    tctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Wind-carved snow drifts
    for (let i = 0; i < 20; i++) {
      const dx = rng() * WORLD_W;
      const dy = rng() * WORLD_H;
      const rx = 70 + rng() * 140;
      const ry = 18 + rng() * 36;
      const rot = -0.22 + (rng() - 0.5) * 0.16;

      tctx.save();
      tctx.translate(dx, dy);
      tctx.rotate(rot);

      tctx.fillStyle = 'rgba(182, 220, 250, 0.055)';
      tctx.beginPath();
      tctx.ellipse(0, -3, rx, ry, 0, 0, Math.PI * 2);
      tctx.fill();

      tctx.fillStyle = 'rgba(7, 17, 29, 0.14)';
      tctx.beginPath();
      tctx.ellipse(5, 6, rx * 0.92, ry * 0.72, 0, 0, Math.PI * 2);
      tctx.fill();
      tctx.restore();
    }

    // Packed snow clearing around campfire hearth
    tctx.save();
    tctx.translate(CAMP_X, CAMP_Y);
    const pad = tctx.createRadialGradient(0, 0, 22, 0, 0, 108);
    pad.addColorStop(0, 'rgba(20, 28, 38, 0.54)');
    pad.addColorStop(0.5, 'rgba(140, 170, 198, 0.12)');
    pad.addColorStop(1, 'rgba(140, 170, 198, 0)');
    tctx.fillStyle = pad;
    tctx.beginPath();
    tctx.arc(0, 0, 108, 0, Math.PI * 2);
    tctx.fill();
    tctx.restore();

    // Frost sparkle specks
    for (let i = 0; i < 200; i++) {
      const sx = rng() * WORLD_W;
      const sy = rng() * WORLD_H;
      const sr = 0.65 + rng() * 1.4;
      const a = 0.06 + rng() * 0.14;
      tctx.fillStyle = `rgba(220, 240, 255, ${a.toFixed(3)})`;
      tctx.beginPath();
      tctx.arc(sx, sy, sr, 0, Math.PI * 2);
      tctx.fill();
    }

    // Playable perimeter boundary trail inside the pine ring
    tctx.save();
    tctx.strokeStyle = 'rgba(165, 208, 240, 0.18)';
    tctx.lineWidth = 1.8;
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

    // Crisp corner survey brackets inside all 4 corners of the 960x540 logical frame
    tctx.save();
    const padC = 14;
    const arm = 18;
    tctx.strokeStyle = 'rgba(205, 232, 255, 0.42)';
    tctx.lineWidth = 2;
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

  // Snowflakes
  const snow = [];
  function initSnow() {
    snow.length = 0;
    for (let i = 0; i < 130; i++) {
      const depth = i < 60 ? 0 : i < 104 ? 1 : 2;
      snow.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        r: depth === 0 ? 1.0 + Math.random() * 0.8 : depth === 1 ? 1.5 + Math.random() * 1.1 : 2.2 + Math.random() * 1.4,
        vx: 15 + depth * 16 + Math.random() * 12,
        vy: 26 + depth * 24 + Math.random() * 18,
        alpha: depth === 0 ? 0.28 : depth === 1 ? 0.48 : 0.68,
        drift: Math.random() * Math.PI * 2,
        depth,
      });
    }
  }

  // Input state
  const keys = new Set();
  const pointer = {
    active: false,
    hovering: false,
    worldX: CAMP_X,
    worldY: CAMP_Y,
  };

  // Game state
  let bestScore = loadBestScore();
  let mode = 'menu'; // 'menu' | 'playing' | 'paused' | 'gameover'
  let elapsed = 0;
  let globalTime = 0;
  let score = 0;
  let suppliesCollected = 0;
  let heat = 100;
  let fireFuel = 85;
  let shieldTimer = 0;
  let sheltered = false;
  let shakeTime = 0;
  let shakeAmp = 0;

  const wind = {
    phase: 'calm', // 'calm' | 'warn' | 'gust'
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
    angle: -0.22,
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

  let items = [];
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
    shakeAmp = Math.max(shakeAmp, amp);
    shakeTime = Math.max(shakeTime, duration);
  }

  function spawnItem(forcedKind) {
    const roll = Math.random();
    let kind = forcedKind;
    if (!kind) {
      if (roll < 0.46) {
        kind = 'wood';
      } else if (roll < 0.67) {
        kind = 'supply';
      } else if (roll < 0.88) {
        kind = elapsed > 12 ? 'coal' : 'wood';
      } else {
        kind = 'flare';
      }
    }

    const marginX = 78;
    const marginY = 78;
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

      for (const it of items) {
        if (Math.hypot(x - it.x, y - it.y) < 52) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      items.push({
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

  function seedInitialItems() {
    items = [];
    spawnItem('wood');
    spawnItem('wood');
    spawnItem('wood');
    spawnItem('supply');
    spawnItem('coal');
  }

  function resetWorld(nextMode) {
    mode = nextMode;
    elapsed = 0;
    score = 0;
    suppliesCollected = 0;
    heat = 100;
    fireFuel = 85;
    shieldTimer = 0;
    sheltered = false;
    shakeTime = 0;
    shakeAmp = 0;

    wind.phase = 'calm';
    wind.timer = 15;
    wind.strength = 0;

    player.x = CAMP_X - 78;
    player.y = CAMP_Y + 22;
    player.vx = 0;
    player.vy = 0;
    player.angle = -0.22;
    player.stamina = 100;
    player.walkPhase = 0;
    player.stepDist = 0;
    player.breathTimer = 0.7;
    player.tossCooldown = 0;
    player.carrying = [];
    player.shiver = 0;
    resetScarf();

    particles = [];
    footprints = [];
    popups = [];
    tossedLogs = [];
    spawnTimer = 2.4;

    seedInitialItems();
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
    }
  }

  function formatTime(sec) {
    const total = Math.max(0, Math.floor(sec));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateHud() {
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
    timeValue.textContent = formatTime(elapsed);
    scoreValue.textContent = String(Math.floor(score));

    if (mode === 'playing') {
      if (wind.phase === 'warn') {
        windBadge.classList.remove('hidden', 'active');
        windText.textContent = 'GUST INCOMING';
      } else if (wind.phase === 'gust') {
        windBadge.classList.remove('hidden');
        windBadge.classList.add('active');
        windText.textContent = sheltered ? 'SHELTERED' : 'BLIZZARD GUST';
      } else if (shieldTimer > 0) {
        windBadge.classList.remove('hidden', 'active');
        windText.textContent = `FLARE WARMTH ${Math.ceil(shieldTimer)}s`;
      } else {
        windBadge.classList.add('hidden');
      }
    }

    const coldFactor = Math.max(0, Math.min(1, (48 - heat) / 48));
    const pulse = heat < 25 ? 0.1 + 0.08 * Math.sin(globalTime * 7) : 0;
    const vignetteOpacity = mode === 'menu' ? 0.08 : Math.min(0.92, coldFactor * 0.82 + pulse);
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

  function startGame() {
    audio.unlock();
    keys.clear();
    pointer.active = false;
    resetWorld('playing');
    audio.stoke();
  }

  function togglePause() {
    if (mode === 'playing') {
      mode = 'paused';
      keys.clear();
      pointer.active = false;
      syncOverlays();
      updateHud();
    } else if (mode === 'paused') {
      mode = 'playing';
      syncOverlays();
      updateHud();
    }
  }

  function endGame(reason) {
    mode = 'gameover';
    const finalScore = Math.floor(score);
    if (finalScore > bestScore) {
      bestScore = finalScore;
      saveBestScore(bestScore);
    }

    endKicker.textContent = fireFuel <= 0.5 ? 'CAMPFIRE EXTINGUISHED' : 'BODY HEAT LOST';
    endReason.textContent = reason;
    endTime.textContent = formatTime(elapsed);
    endSupplies.textContent = String(suppliesCollected);
    endScore.textContent = String(finalScore);
    endBest.textContent = String(bestScore);

    audio.gameOver();
    syncOverlays();
    updateHud();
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
          color: fireRatio > 0.05 ? 'rgba(180, 200, 220, 0.2)' : 'rgba(160, 185, 210, 0.11)',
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

    // Blizzard wind cycle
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
        wind.timer = Math.min(11, 7.2 + elapsed * 0.025);
        triggerShake(2.8, 0.32);
      }
    } else if (wind.phase === 'gust') {
      wind.strength += (1 - wind.strength) * Math.min(1, dt * 2.4);
      if (wind.timer <= 0) {
        wind.phase = 'calm';
        wind.timer = Math.max(12, 21 - elapsed * 0.045);
      }
    }

    // Input vector
    let ix = 0;
    let iy = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) iy -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) iy += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;

    if (ix === 0 && iy === 0 && pointer.active) {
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

    sheltered = wind.phase === 'gust' && isPlayerSheltered();

    const burnRate = (2.1 + Math.min(1.6, elapsed * 0.014)) * (wind.phase === 'gust' ? 1.4 : 1.0);
    fireFuel = Math.max(0, fireFuel - burnRate * dt);

    const warmRadius = getWarmRadius();
    const distToFire = Math.hypot(player.x - CAMP_X, player.y - CAMP_Y);
    if (warmRadius > 0 && distToFire <= warmRadius) {
      const closeness = 1 - Math.max(0, (distToFire - 30) / Math.max(1, warmRadius - 30));
      const firePower = 0.55 + (fireFuel / 100) * 0.65;
      const gain = (16 + closeness * 24) * firePower;
      heat = Math.min(100, heat + gain * dt);
      player.shiver = Math.max(0, player.shiver - dt * 3);
    } else {
      let chill = 4.9 + Math.min(3.8, elapsed * 0.025);
      if (fireFuel <= 0.4) chill += 2.6;
      if (wind.phase === 'gust') chill *= sheltered ? 1.05 : 1.72;
      else if (wind.phase === 'warn') chill *= 1.15;
      if (shieldTimer > 0) chill *= 0.28;

      heat = Math.max(0, heat - chill * dt);
      player.shiver = Math.max(0, Math.min(1, (48 - heat) / 48));
    }

    if (heat < 24 && heat > 0) audio.lowHeatPulse(elapsed);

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
    if (distToFire <= 76 && player.carrying.length > 0 && player.tossCooldown <= 0) {
      const nextFuel = player.carrying.shift();
      player.tossCooldown = 0.2;
      tossedLogs.push({
        kind: nextFuel,
        startX: player.x,
        startY: player.y - 5,
        t: 0,
        dur: 0.28,
      });
    }

    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      it.age += dt;
      it.bob += dt * 3.4;

      const d = Math.hypot(player.x - it.x, player.y - it.y);
      if (d > player.r + it.r + 9) continue;

      if (it.kind === 'wood' || it.kind === 'coal') {
        if (player.carrying.length >= MAX_FUEL_CARRY) {
          if (it.fullHintCooldown === undefined || elapsed > it.fullHintCooldown) {
            addPopup(player.x, player.y - 26, 'PACK FULL', '#ffd2a1');
            it.fullHintCooldown = elapsed + 1.2;
          }
          continue;
        }
        player.carrying.push(it.kind);
        score += it.kind === 'coal' ? 20 : 10;
        audio.pickup(it.kind);
        burst(it.x, it.y, 7, it.kind === 'coal' ? '#ffb357' : '#d89b60', 26, 76, 0.24, 0.46, 2.5);
        addPopup(it.x, it.y - 12, it.kind === 'coal' ? '+COAL' : '+WOOD', '#ffe0b3');
        items.splice(i, 1);
      } else if (it.kind === 'supply') {
        suppliesCollected += 1;
        heat = Math.min(100, heat + 14);
        player.stamina = 100;
        score += 75;
        audio.pickup('supply');
        burst(it.x, it.y, 11, '#62f0df', 30, 100, 0.28, 0.52, 2.8);
        addPopup(it.x, it.y - 12, '+14 HEAT · +75', '#8afff0');
        items.splice(i, 1);
      } else if (it.kind === 'flare') {
        heat = Math.min(100, heat + 24);
        shieldTimer = Math.max(shieldTimer, 5.5);
        score += 100;
        audio.pickup('flare');
        burst(it.x, it.y, 15, '#ff99b8', 36, 120, 0.3, 0.6, 3.1);
        addPopup(it.x, it.y - 12, 'WARMTH SHIELD!', '#ffd6e2');
        items.splice(i, 1);
      }
    }

    spawnTimer -= dt;
    if (spawnTimer <= 0 && items.length < 7) {
      spawnItem();
      const fuelOnMap = items.filter((it) => it.kind === 'wood' || it.kind === 'coal').length;
      if (fuelOnMap < 2) spawnItem('wood');
      spawnTimer = Math.max(1.8, 3.2 - elapsed * 0.01);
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

  // Drawing helpers (in exact 960x540 logical units)
  function drawWarmthGlow(targetCtx) {
    const r = getWarmRadius();
    if (r <= 1) return;

    const flicker = 1 + Math.sin(globalTime * 8.3) * 0.02 + Math.sin(globalTime * 13.7) * 0.014;
    const gr = r * flicker;

    targetCtx.save();
    const grad = targetCtx.createRadialGradient(CAMP_X, CAMP_Y, 8, CAMP_X, CAMP_Y, gr);
    grad.addColorStop(0, 'rgba(255, 178, 72, 0.38)');
    grad.addColorStop(0.38, 'rgba(255, 128, 42, 0.2)');
    grad.addColorStop(0.75, 'rgba(255, 105, 36, 0.08)');
    grad.addColorStop(1, 'rgba(255, 105, 36, 0)');
    targetCtx.fillStyle = grad;
    targetCtx.beginPath();
    targetCtx.arc(CAMP_X, CAMP_Y, gr, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.strokeStyle = 'rgba(255, 200, 118, 0.36)';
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
      const a = (fp.life / fp.maxLife) * 0.32;
      targetCtx.save();
      targetCtx.translate(fp.x, fp.y);
      targetCtx.rotate(fp.angle);
      targetCtx.fillStyle = `rgba(12, 26, 44, ${a.toFixed(3)})`;
      targetCtx.beginPath();
      targetCtx.ellipse(0, 0, 3.8, 2, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }
  }

  function drawCampfire(targetCtx) {
    const ratio = Math.max(0, Math.min(1, fireFuel / 100));

    targetCtx.save();
    targetCtx.translate(CAMP_X, CAMP_Y);

    targetCtx.fillStyle = 'rgba(8, 12, 18, 0.52)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 3, 29, 25, 0, 0, Math.PI * 2);
    targetCtx.fill();

    for (const st of fireStones) {
      targetCtx.save();
      targetCtx.translate(st.x, st.y);
      targetCtx.rotate(st.rot);
      const tone = Math.round(92 * st.shade);
      targetCtx.fillStyle = `rgb(${tone}, ${tone + 8}, ${tone + 20})`;
      targetCtx.beginPath();
      targetCtx.ellipse(0, 0, st.rx, st.ry, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = ratio > 0.1 ? 'rgba(255, 198, 128, 0.25)' : 'rgba(200, 224, 245, 0.28)';
      targetCtx.beginPath();
      targetCtx.ellipse(-1, -1, st.rx * 0.65, st.ry * 0.45, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }

    targetCtx.strokeStyle = '#4e2f1d';
    targetCtx.lineWidth = 6;
    targetCtx.lineCap = 'round';
    targetCtx.beginPath();
    targetCtx.moveTo(-14, 6);
    targetCtx.lineTo(13, -7);
    targetCtx.moveTo(-12, -8);
    targetCtx.lineTo(14, 7);
    targetCtx.stroke();

    const emberAlpha = 0.26 + ratio * 0.68 + Math.sin(globalTime * 6) * 0.06;
    targetCtx.fillStyle = `rgba(255, 92, 32, ${Math.min(1, emberAlpha).toFixed(3)})`;
    targetCtx.beginPath();
    targetCtx.ellipse(0, 1, 11, 7.5, 0, 0, Math.PI * 2);
    targetCtx.fill();

    if (ratio > 0.02) {
      const hScale = 0.42 + ratio * 0.8;
      const sway = Math.sin(globalTime * 11.2) * 3 + wind.dirX * wind.strength * 7;
      const sway2 = Math.cos(globalTime * 14.5) * 2.4 + wind.dirX * wind.strength * 5;

      targetCtx.fillStyle = '#ff632b';
      targetCtx.beginPath();
      targetCtx.moveTo(-12 * hScale, 2);
      targetCtx.quadraticCurveTo(-13 * hScale, -16 * hScale, sway, -33 * hScale);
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

      targetCtx.fillStyle = '#fff0a6';
      targetCtx.beginPath();
      targetCtx.moveTo(-4.8 * hScale, 1.5);
      targetCtx.quadraticCurveTo(-4.2 * hScale, -7 * hScale, sway * 0.35, -14 * hScale);
      targetCtx.quadraticCurveTo(4.2 * hScale, -7 * hScale, 4.8 * hScale, 1.5);
      targetCtx.closePath();
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawObstacle(targetCtx, ob) {
    targetCtx.save();
    targetCtx.translate(ob.x, ob.y);

    if (ob.kind === 'tent') {
      targetCtx.fillStyle = 'rgba(7, 15, 27, 0.38)';
      targetCtx.beginPath();
      targetCtx.ellipse(7, 10, 42, 24, ob.angle || 0, 0, Math.PI * 2);
      targetCtx.fill();

      targetCtx.rotate(ob.angle || 0);

      targetCtx.strokeStyle = 'rgba(220, 238, 255, 0.25)';
      targetCtx.lineWidth = 1.4;
      targetCtx.beginPath();
      targetCtx.moveTo(-34, 0);
      targetCtx.lineTo(-48, -7);
      targetCtx.moveTo(34, 0);
      targetCtx.lineTo(48, 7);
      targetCtx.stroke();

      targetCtx.fillStyle = '#1b5d6c';
      targetCtx.beginPath();
      targetCtx.moveTo(-34, -20);
      targetCtx.lineTo(34, -20);
      targetCtx.lineTo(36, 0);
      targetCtx.lineTo(-36, 0);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = '#e07a3c';
      targetCtx.beginPath();
      targetCtx.moveTo(-36, 0);
      targetCtx.lineTo(36, 0);
      targetCtx.lineTo(32, 20);
      targetCtx.lineTo(-32, 20);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = '#e3f1fc';
      targetCtx.beginPath();
      targetCtx.roundRect(-32, -6, 64, 9.5, 4.5);
      targetCtx.fill();

      targetCtx.strokeStyle = '#6b472b';
      targetCtx.lineWidth = 2.6;
      targetCtx.beginPath();
      targetCtx.moveTo(-37, 0);
      targetCtx.lineTo(37, 0);
      targetCtx.stroke();

      targetCtx.fillStyle = '#203242';
      targetCtx.beginPath();
      targetCtx.moveTo(8, 20);
      targetCtx.lineTo(18, 5);
      targetCtx.lineTo(27, 20);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = 'rgba(255, 204, 112, 0.58)';
      targetCtx.beginPath();
      targetCtx.arc(17.5, 16, 3, 0, Math.PI * 2);
      targetCtx.fill();
    } else {
      targetCtx.fillStyle = 'rgba(6, 14, 24, 0.36)';
      targetCtx.beginPath();
      targetCtx.ellipse(6, 8, ob.r * 1.04, ob.r * 0.78, 0.15, 0, Math.PI * 2);
      targetCtx.fill();

      targetCtx.fillStyle = '#405368';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.92, ob.r * 0.2);
      targetCtx.lineTo(-ob.r * 0.58, -ob.r * 0.62);
      targetCtx.lineTo(ob.r * 0.24, -ob.r * 0.8);
      targetCtx.lineTo(ob.r * 0.92, -ob.r * 0.18);
      targetCtx.lineTo(ob.r * 0.72, ob.r * 0.62);
      targetCtx.lineTo(-ob.r * 0.32, ob.r * 0.76);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = '#2b3a4b';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.32, ob.r * 0.76);
      targetCtx.lineTo(ob.r * 0.72, ob.r * 0.62);
      targetCtx.lineTo(ob.r * 0.92, -ob.r * 0.18);
      targetCtx.lineTo(0, ob.r * 0.08);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = '#dcedfa';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.62, -ob.r * 0.5);
      targetCtx.quadraticCurveTo(-ob.r * 0.1, -ob.r * 0.92, ob.r * 0.52, -ob.r * 0.56);
      targetCtx.quadraticCurveTo(ob.r * 0.12, -ob.r * 0.12, -ob.r * 0.45, -ob.r * 0.18);
      targetCtx.closePath();
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawItem(targetCtx, it) {
    const pop = Math.min(1, it.age / 0.28);
    const bounce = pop < 1 ? 0.4 + 0.6 * Math.sin(pop * Math.PI * 0.5) * (1 + (1 - pop) * 0.25) : 1;
    const hover = Math.sin(it.bob) * 2.2;

    targetCtx.save();
    targetCtx.translate(it.x, it.y);
    targetCtx.scale(bounce, bounce);

    targetCtx.fillStyle = 'rgba(5, 14, 24, 0.34)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 9, 12, 6, 0, 0, Math.PI * 2);
    targetCtx.fill();

    const haloColor =
      it.kind === 'supply'
        ? 'rgba(70, 217, 200, 0.22)'
        : it.kind === 'coal'
          ? 'rgba(255, 148, 52, 0.24)'
          : it.kind === 'flare'
            ? 'rgba(255, 112, 152, 0.28)'
            : 'rgba(240, 182, 112, 0.18)';
    targetCtx.fillStyle = haloColor;
    targetCtx.beginPath();
    targetCtx.arc(0, hover, 17 + Math.sin(it.bob) * 1.8, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.translate(0, hover);

    if (it.kind === 'wood') {
      targetCtx.fillStyle = '#7e4823';
      targetCtx.beginPath();
      targetCtx.roundRect(-12, -2.5, 24, 7, 3.5);
      targetCtx.fill();
      targetCtx.fillStyle = '#a05d2f';
      targetCtx.beginPath();
      targetCtx.roundRect(-9.5, -7.5, 21, 7, 3.5);
      targetCtx.fill();
      targetCtx.fillStyle = '#e6bd8a';
      targetCtx.beginPath();
      targetCtx.ellipse(10.5, 1, 2.4, 3.2, 0, 0, Math.PI * 2);
      targetCtx.ellipse(9.5, -4, 2.2, 3, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.strokeStyle = '#d7c097';
      targetCtx.lineWidth = 1.8;
      targetCtx.beginPath();
      targetCtx.moveTo(-2, -8.5);
      targetCtx.lineTo(-2, 5);
      targetCtx.stroke();
    } else if (it.kind === 'coal') {
      targetCtx.fillStyle = '#202631';
      targetCtx.beginPath();
      targetCtx.moveTo(-9.5, 5);
      targetCtx.lineTo(-11, -3.5);
      targetCtx.lineTo(-2.5, -10.5);
      targetCtx.lineTo(8.5, -7);
      targetCtx.lineTo(11, 2.5);
      targetCtx.lineTo(2, 8.5);
      targetCtx.closePath();
      targetCtx.fill();

      const glow = 0.72 + 0.25 * Math.sin(globalTime * 6 + it.bob);
      targetCtx.strokeStyle = `rgba(255, 148, 42, ${glow.toFixed(3)})`;
      targetCtx.lineWidth = 2.1;
      targetCtx.beginPath();
      targetCtx.moveTo(-6, 1.5);
      targetCtx.lineTo(0, -2.5);
      targetCtx.lineTo(6, 1.5);
      targetCtx.moveTo(0, -2.5);
      targetCtx.lineTo(1, -7);
      targetCtx.stroke();
    } else if (it.kind === 'supply') {
      targetCtx.fillStyle = '#185e6a';
      targetCtx.strokeStyle = '#9efbf0';
      targetCtx.lineWidth = 1.5;
      targetCtx.beginPath();
      targetCtx.roundRect(-10.5, -9.5, 21, 19, 3.5);
      targetCtx.fill();
      targetCtx.stroke();

      targetCtx.fillStyle = '#e7fffa';
      targetCtx.fillRect(-2.2, -5.2, 4.4, 10.4);
      targetCtx.fillRect(-5.2, -2.2, 10.4, 4.4);
    } else if (it.kind === 'flare') {
      targetCtx.rotate(-0.45);
      targetCtx.fillStyle = '#d9416c';
      targetCtx.beginPath();
      targetCtx.roundRect(-11, -4.5, 19, 9, 3.5);
      targetCtx.fill();
      targetCtx.fillStyle = '#ffd97d';
      targetCtx.beginPath();
      targetCtx.arc(8.5, 0, 4.8 + Math.sin(globalTime * 12) * 1.2, 0, Math.PI * 2);
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawTossedLogs(targetCtx) {
    for (const tl of tossedLogs) {
      const p = tl.t;
      const x = tl.startX + (CAMP_X - tl.startX) * p;
      const y = tl.startY + (CAMP_Y - 5 - tl.startY) * p - Math.sin(p * Math.PI) * 32;
      targetCtx.save();
      targetCtx.translate(x, y);
      targetCtx.rotate(p * Math.PI * 3);
      targetCtx.fillStyle = tl.kind === 'coal' ? '#2c3440' : '#9c5b2e';
      targetCtx.beginPath();
      targetCtx.roundRect(-6, -3, 12, 6, 2.5);
      targetCtx.fill();
      if (tl.kind === 'coal') {
        targetCtx.fillStyle = '#ff9d38';
        targetCtx.beginPath();
        targetCtx.arc(0, 0, 2, 0, Math.PI * 2);
        targetCtx.fill();
      }
      targetCtx.restore();
    }
  }

  function drawPlayer(targetCtx) {
    const shiverX = player.shiver > 0.1 ? Math.sin(globalTime * 48) * 1.5 * player.shiver : 0;
    const bob = Math.abs(Math.sin(player.walkPhase)) * 2;

    if (shieldTimer > 0) {
      targetCtx.save();
      targetCtx.strokeStyle = `rgba(255, 178, 198, ${(0.35 + Math.sin(globalTime * 8) * 0.15).toFixed(3)})`;
      targetCtx.lineWidth = 2.2;
      targetCtx.beginPath();
      targetCtx.arc(player.x, player.y, 25, 0, Math.PI * 2);
      targetCtx.stroke();
      targetCtx.restore();
    }

    if (player.scarf.length > 1) {
      targetCtx.save();
      targetCtx.strokeStyle = '#ff574d';
      targetCtx.lineWidth = 4.8;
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

    targetCtx.fillStyle = 'rgba(5, 12, 22, 0.42)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 10, 11, 5.5, 0, 0, Math.PI * 2);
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

    targetCtx.fillStyle = '#5c412f';
    targetCtx.beginPath();
    targetCtx.roundRect(-12, -7.5, 8, 15, 2.5);
    targetCtx.fill();

    targetCtx.fillStyle = '#2b8a9e';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 0, 10.5, 9.5, 0, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#f2e8d8';
    targetCtx.beginPath();
    targetCtx.arc(2.2, 0, 8, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#236f80';
    targetCtx.beginPath();
    targetCtx.arc(1, 0, 6.2, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#f6cfa9';
    targetCtx.beginPath();
    targetCtx.ellipse(5.5, 0, 3.1, 4, 0, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.fillStyle = '#182b3d';
    targetCtx.fillRect(5.2, -3, 2, 6);

    targetCtx.restore();

    if (player.carrying.length > 0) {
      const startX = player.x - ((player.carrying.length - 1) * 8) / 2;
      for (let i = 0; i < player.carrying.length; i++) {
        const cx = startX + i * 8;
        const cy = player.y - 22;
        targetCtx.fillStyle = player.carrying[i] === 'coal' ? '#252c36' : '#a86432';
        targetCtx.strokeStyle = player.carrying[i] === 'coal' ? '#ff9d38' : '#f2c18a';
        targetCtx.lineWidth = 1.3;
        targetCtx.beginPath();
        targetCtx.arc(cx, cy, 3.2, 0, Math.PI * 2);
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

    targetCtx.fillStyle = 'rgba(6, 13, 24, 0.36)';
    targetCtx.beginPath();
    targetCtx.ellipse(5, 9, 25, 14, 0, 0, Math.PI * 2);
    targetCtx.fill();

    const layers = [
      { r: 26, y: 0, s: sway * 0.25, col: '#13313d', snow: '#a9cce5' },
      { r: 19.5, y: -10, s: sway * 0.55, col: '#18404d', snow: '#cbe3f4' },
      { r: 12, y: -19, s: sway * 0.9, col: '#1f505d', snow: '#e8f4fc' },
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
      targetCtx.strokeStyle = 'rgba(7, 16, 28, 0.8)';
      targetCtx.strokeText(pp.text, pp.x, pp.y);
      targetCtx.fillStyle = pp.color;
      targetCtx.fillText(pp.text, pp.x, pp.y);
    }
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
      targetCtx.fillStyle = `rgba(232, 246, 255, ${s.alpha})`;
      if (wind.strength > 0.45 && s.depth >= 1) {
        targetCtx.beginPath();
        targetCtx.moveTo(s.x, s.y);
        targetCtx.lineTo(s.x - wind.dirX * (6 + wind.strength * 8), s.y - wind.dirY * 3.5);
        targetCtx.strokeStyle = `rgba(232, 246, 255, ${(s.alpha * 0.85).toFixed(3)})`;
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
    // Draw directly in exact 960x540 logical units scaled smoothly into backing buffer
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
    drawWarmthGlow(ctx);
    drawFootprints(ctx);
    drawPointerReticle(ctx);

    const drawables = [];
    drawables.push({ y: CAMP_Y, draw: () => drawCampfire(ctx) });
    for (const ob of obstacles) {
      drawables.push({ y: ob.y + ob.r * 0.25, draw: () => drawObstacle(ctx, ob) });
    }
    for (const it of items) {
      drawables.push({ y: it.y, draw: () => drawItem(ctx, it) });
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
    drawPopups(ctx);

    ctx.restore();
  }

  // Fit the 960x540 (16:9) logical canvas strictly inside the flexible stage slot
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

  // Map pointer coordinates strictly through the canvas bounding rectangle into 960x540 space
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

  // Event listeners
  window.addEventListener('resize', resize);

  window.addEventListener('keydown', (e) => {
    const moveKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];
    if (moveKeys.includes(e.code)) e.preventDefault();

    if (e.code === 'KeyM') {
      audio.muted = !audio.muted;
      muteIconOn.classList.toggle('hidden', audio.muted);
      muteIconOff.classList.toggle('hidden', !audio.muted);
      return;
    }

    if (e.code === 'KeyR') {
      if (mode === 'playing' || mode === 'paused' || mode === 'gameover') {
        startGame();
      }
      return;
    }

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (mode === 'playing' || mode === 'paused') {
        togglePause();
      }
      return;
    }

    if (e.code === 'Enter' || e.code === 'Space') {
      if (mode === 'menu' || mode === 'gameover') {
        startGame();
        return;
      }
    }

    keys.add(e.code);
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  window.addEventListener('blur', () => {
    keys.clear();
    pointer.active = false;
  });

  canvas.addEventListener('pointerdown', (e) => {
    const wp = screenToWorld(e.clientX, e.clientY);
    pointer.worldX = wp.x;
    pointer.worldY = wp.y;
    updatePointerReadout(wp.x, wp.y);
    if (mode !== 'playing') return;
    audio.unlock();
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

  startBtn.addEventListener('click', startGame);
  restartBtn.addEventListener('click', startGame);
  retryBarBtn.addEventListener('click', startGame);
  pauseBtn.addEventListener('click', togglePause);
  resumeBtn.addEventListener('click', togglePause);
  pauseRestartBtn.addEventListener('click', startGame);

  muteBtn.addEventListener('click', () => {
    audio.unlock();
    audio.muted = !audio.muted;
    muteIconOn.classList.toggle('hidden', audio.muted);
    muteIconOff.classList.toggle('hidden', !audio.muted);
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
        coldVignette.style.opacity = mode === 'gameover' ? '0.68' : '0.08';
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
