(() => {
  'use strict';

  // Logical playfield dimensions (scaled smoothly into any viewport)
  const WORLD_W = 1120;
  const WORLD_H = 640;
  const CAMP_X = WORLD_W * 0.5;
  const CAMP_Y = WORLD_H * 0.52;
  const MAX_FUEL_CARRY = 4;
  const BEST_KEY = 'g0155_ice_camp_best';

  // DOM references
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

  const startOverlay = document.getElementById('startOverlay');
  const pauseOverlay = document.getElementById('pauseOverlay');
  const gameOverOverlay = document.getElementById('gameOverOverlay');
  const startBtn = document.getElementById('startBtn');
  const pauseBtn = document.getElementById('pauseBtn');
  const resumeBtn = document.getElementById('resumeBtn');
  const pauseRestartBtn = document.getElementById('pauseRestartBtn');
  const restartBtn = document.getElementById('restartBtn');
  const muteBtn = document.getElementById('muteBtn');
  const muteIconOn = document.getElementById('muteIconOn');
  const muteIconOff = document.getElementById('muteIconOff');

  const endKicker = document.getElementById('endKicker');
  const endReason = document.getElementById('endReason');
  const endTime = document.getElementById('endTime');
  const endSupplies = document.getElementById('endSupplies');
  const endScore = document.getElementById('endScore');
  const endBest = document.getElementById('endBest');

  // Viewport transform state
  const view = {
    cssW: window.innerWidth,
    cssH: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  };

  // Optional procedural Web Audio (graceful fallback if unavailable)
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
        // Ignore transient audio scheduling issues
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

  // Safe localStorage helpers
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

  // Deterministic PRNG for scenic terrain & props
  function createRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // Static camp layout
  const obstacles = [
    { kind: 'tent', x: 315, y: 245, r: 44, shelter: true, angle: -0.22 },
    { kind: 'rock', x: 805, y: 225, r: 31, shelter: true },
    { kind: 'rock', x: 255, y: 470, r: 28, shelter: true },
    { kind: 'rock', x: 855, y: 458, r: 33, shelter: true },
    { kind: 'rock', x: 560, y: 120, r: 24, shelter: true },
  ];

  // Scenic pines ringing the outer clearing
  const pines = [];
  (function buildPines() {
    const rng = createRng(1552026);
    const perimeter = [
      [58, 74], [142, 58], [230, 82], [902, 66], [992, 56], [1072, 92],
      [48, 178], [1068, 186], [42, 315], [1082, 326], [62, 438], [1058, 444],
      [54, 560], [145, 582], [250, 594], [878, 590], [978, 578], [1066, 558],
      [392, 58], [730, 56], [430, 592], [692, 594],
    ];
    for (const [bx, by] of perimeter) {
      pines.push({
        x: bx + (rng() - 0.5) * 20,
        y: by + (rng() - 0.5) * 16,
        scale: 0.8 + rng() * 0.42,
        phase: rng() * Math.PI * 2,
      });
    }
  })();

  // Offscreen snow ground canvas for crisp, fast 60fps terrain
  const terrainCanvas = document.createElement('canvas');
  terrainCanvas.width = WORLD_W;
  terrainCanvas.height = WORLD_H;

  function buildTerrain() {
    const tctx = terrainCanvas.getContext('2d');
    const rng = createRng(99155);

    // Base twilight snowfield gradient
    const bg = tctx.createRadialGradient(CAMP_X, CAMP_Y, 45, CAMP_X, CAMP_Y, 720);
    bg.addColorStop(0, '#304e6b');
    bg.addColorStop(0.45, '#203850');
    bg.addColorStop(0.82, '#132438');
    bg.addColorStop(1, '#0c1828');
    tctx.fillStyle = bg;
    tctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Subtle wind-carved snow drifts
    for (let i = 0; i < 24; i++) {
      const dx = rng() * WORLD_W;
      const dy = rng() * WORLD_H;
      const rx = 85 + rng() * 165;
      const ry = 22 + rng() * 44;
      const rot = -0.22 + (rng() - 0.5) * 0.16;

      tctx.save();
      tctx.translate(dx, dy);
      tctx.rotate(rot);

      tctx.fillStyle = 'rgba(182, 220, 250, 0.055)';
      tctx.beginPath();
      tctx.ellipse(0, -4, rx, ry, 0, 0, Math.PI * 2);
      tctx.fill();

      tctx.fillStyle = 'rgba(7, 17, 29, 0.14)';
      tctx.beginPath();
      tctx.ellipse(6, 7, rx * 0.92, ry * 0.72, 0, 0, Math.PI * 2);
      tctx.fill();
      tctx.restore();
    }

    // Camp clearing packed snow & subtle compass ring
    tctx.save();
    tctx.translate(CAMP_X, CAMP_Y);
    const pad = tctx.createRadialGradient(0, 0, 26, 0, 0, 128);
    pad.addColorStop(0, 'rgba(20, 28, 38, 0.52)');
    pad.addColorStop(0.48, 'rgba(140, 170, 198, 0.12)');
    pad.addColorStop(1, 'rgba(140, 170, 198, 0)');
    tctx.fillStyle = pad;
    tctx.beginPath();
    tctx.arc(0, 0, 128, 0, Math.PI * 2);
    tctx.fill();
    tctx.restore();

    // Subtle frosty snow sparkle speckles
    for (let i = 0; i < 240; i++) {
      const sx = rng() * WORLD_W;
      const sy = rng() * WORLD_H;
      const sr = 0.7 + rng() * 1.6;
      const a = 0.06 + rng() * 0.14;
      tctx.fillStyle = `rgba(220, 240, 255, ${a.toFixed(3)})`;
      tctx.beginPath();
      tctx.arc(sx, sy, sr, 0, Math.PI * 2);
      tctx.fill();
    }

    // Soft dashed arctic expedition perimeter markers
    tctx.save();
    tctx.strokeStyle = 'rgba(155, 200, 235, 0.13)';
    tctx.lineWidth = 2;
    tctx.setLineDash([8, 12]);
    tctx.beginPath();
    tctx.roundRect(72, 72, WORLD_W - 144, WORLD_H - 144, 48);
    tctx.stroke();
    tctx.restore();
  }

  buildTerrain();

  // Snowflakes (ambient multi-layer particle field)
  const snow = [];
  function initSnow() {
    snow.length = 0;
    for (let i = 0; i < 150; i++) {
      const depth = i < 70 ? 0 : i < 120 ? 1 : 2;
      snow.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        r: depth === 0 ? 1.1 + Math.random() * 0.9 : depth === 1 ? 1.7 + Math.random() * 1.3 : 2.5 + Math.random() * 1.6,
        vx: 16 + depth * 18 + Math.random() * 14,
        vy: 30 + depth * 28 + Math.random() * 20,
        alpha: depth === 0 ? 0.28 : depth === 1 ? 0.48 : 0.68,
        drift: Math.random() * Math.PI * 2,
        depth,
      });
    }
  }

  // Input tracking
  const keys = new Set();
  const pointer = {
    active: false,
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

  // Gust / Blizzard cycle
  const wind = {
    phase: 'calm', // 'calm' | 'warn' | 'gust'
    timer: 15,
    strength: 0, // smoothed 0..1
    dirX: 0.94,
    dirY: 0.34,
  };

  // Player
  const player = {
    x: CAMP_X - 88,
    y: CAMP_Y + 26,
    vx: 0,
    vy: 0,
    r: 15,
    angle: -0.25,
    stamina: 100,
    walkPhase: 0,
    stepDist: 0,
    breathTimer: 0.8,
    tossCooldown: 0,
    carrying: [], // array of 'wood' | 'coal'
    scarf: [],
    shiver: 0,
  };

  function resetScarf() {
    player.scarf = [];
    for (let i = 0; i < 5; i++) {
      player.scarf.push({ x: player.x - i * 5, y: player.y + i * 2 });
    }
  }

  // Dynamic collections
  let items = [];
  let particles = [];
  let footprints = [];
  let popups = [];
  let tossedLogs = [];
  let spawnTimer = 0;
  let ambientEmberTimer = 0;

  // Stone ring geometry around the campfire
  const fireStones = (() => {
    const rng = createRng(4012);
    const list = [];
    const count = 11;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.14;
      list.push({
        x: Math.cos(a) * (27 + rng() * 3),
        y: Math.sin(a) * (23 + rng() * 3),
        rx: 6 + rng() * 4,
        ry: 4.5 + rng() * 3,
        rot: rng() * Math.PI,
        shade: 0.82 + rng() * 0.32,
      });
    }
    return list;
  })();

  function getWarmRadius() {
    if (fireFuel <= 0.4) return 0;
    return 76 + (Math.min(100, fireFuel) / 100) * 144;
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

    // Try finding a clear snow spot
    const marginX = 96;
    const marginY = 98;
    for (let attempt = 0; attempt < 36; attempt++) {
      const x = marginX + Math.random() * (WORLD_W - marginX * 2);
      const y = marginY + Math.random() * (WORLD_H - marginY * 2);

      // Keep outside the immediate campfire ring
      const dCamp = Math.hypot(x - CAMP_X, y - CAMP_Y);
      if (dCamp < 118) continue;
      if (dCamp > 515 && attempt < 22) continue;

      // Avoid player overlap so items don't pop instantly on top of player
      if (Math.hypot(x - player.x, y - player.y) < 92 && attempt < 28) continue;

      // Avoid obstacles
      let blocked = false;
      for (const ob of obstacles) {
        if (Math.hypot(x - ob.x, y - ob.y) < ob.r + 36) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Avoid crowding other items
      for (const it of items) {
        if (Math.hypot(x - it.x, y - it.y) < 62) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      items.push({
        kind,
        x,
        y,
        r: kind === 'supply' ? 16 : kind === 'coal' ? 15 : 17,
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

    player.x = CAMP_X - 88;
    player.y = CAMP_Y + 26;
    player.vx = 0;
    player.vy = 0;
    player.angle = -0.25;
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

    // Wind status pill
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

    // Frost vignette smoothly follows body heat loss
    const coldFactor = Math.max(0, Math.min(1, (48 - heat) / 48));
    const pulse = heat < 25 ? 0.1 + 0.08 * Math.sin(globalTime * 7) : 0;
    const vignetteOpacity = mode === 'menu' ? 0.08 : Math.min(0.92, coldFactor * 0.82 + pulse);
    coldVignette.style.opacity = vignetteOpacity.toFixed(3);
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

  // Check if player is tucked downwind behind a boulder or tent
  function isPlayerSheltered() {
    for (const ob of obstacles) {
      const dx = player.x - ob.x;
      const dy = player.y - ob.y;
      const dist = Math.hypot(dx, dy);
      if (dist > ob.r + 58 || dist < ob.r + 6) continue;
      // Dot product along wind direction (downwind side of obstacle)
      const dot = (dx * wind.dirX + dy * wind.dirY) / dist;
      if (dot > 0.42) return true;
    }
    return false;
  }

  // Resolve circle-vs-circle collisions for player against obstacles & campfire
  function resolveCollisions() {
    // Soft camp boundaries inside the pine ring
    const minX = 82;
    const maxX = WORLD_W - 82;
    const minY = 82;
    const maxY = WORLD_H - 82;
    if (player.x < minX) player.x = minX;
    if (player.x > maxX) player.x = maxX;
    if (player.y < minY) player.y = minY;
    if (player.y > maxY) player.y = maxY;

    // Campfire ring collision (keep player from stepping directly into coals)
    const fdx = player.x - CAMP_X;
    const fdy = player.y - CAMP_Y;
    const fDist = Math.hypot(fdx, fdy);
    const minFireDist = player.r + 29;
    if (fDist < minFireDist && fDist > 0.001) {
      const push = minFireDist - fDist;
      player.x += (fdx / fDist) * push;
      player.y += (fdy / fDist) * push;
    }

    // Obstacles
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
      const wobble = Math.sin(s.drift) * (10 + s.depth * 6);
      s.x += (s.vx * gustBoost + wind.dirX * wind.strength * 185) * dt;
      s.y += (s.vy * (0.9 + wind.strength * 0.65) + wobble) * dt;

      if (s.x > WORLD_W + 18) {
        s.x = -12 - Math.random() * 20;
        s.y = Math.random() * WORLD_H;
      }
      if (s.y > WORLD_H + 16) {
        s.y = -12;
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
          x: CAMP_X + (Math.random() - 0.5) * 20,
          y: CAMP_Y - 4 + (Math.random() - 0.5) * 10,
          vx: wind.dirX * (22 + wind.strength * 95) + (Math.random() - 0.5) * 18,
          vy: -(38 + fireRatio * 48 + Math.random() * 28),
          size: 1.8 + Math.random() * 2.2 * (0.5 + fireRatio * 0.6),
          color: emberColor,
          life: 0.55 + Math.random() * 0.55,
          maxLife: 1.1,
          kind: 'ember',
        });
      }

      if (Math.random() < 0.45) {
        particles.push({
          x: CAMP_X + (Math.random() - 0.5) * 14,
          y: CAMP_Y - 12,
          vx: wind.dirX * (24 + wind.strength * 105) + (Math.random() - 0.5) * 12,
          vy: -(24 + Math.random() * 18),
          size: 6 + Math.random() * 7 * (0.35 + fireRatio * 0.65),
          color: fireRatio > 0.05 ? 'rgba(180, 200, 220, 0.2)' : 'rgba(160, 185, 210, 0.11)',
          life: 1.2 + Math.random() * 0.8,
          maxLife: 2.0,
          kind: 'smoke',
        });
      }
    }

    // Update particles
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
        p.size += dt * 7;
      }
    }

    // Update footprints
    for (let i = footprints.length - 1; i >= 0; i--) {
      footprints[i].life -= dt;
      if (footprints[i].life <= 0) footprints.splice(i, 1);
    }

    // Update tossed logs arcing into campfire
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
        triggerShake(isCoal ? 4.5 : 2.8, 0.16);
        burst(CAMP_X, CAMP_Y - 4, isCoal ? 22 : 14, isCoal ? '#ffcf6b' : '#ff9938', 45, 165, 0.3, 0.72, 3.6);
        addPopup(CAMP_X, CAMP_Y - 34, wasOut ? 'FIRE RELIT!' : `+${fuelGain} FIRE`, '#ffd97d');
      }
    }

    // Update floating text popups
    for (let i = popups.length - 1; i >= 0; i--) {
      const pp = popups[i];
      pp.life -= dt;
      pp.y -= 28 * dt;
      if (pp.life <= 0) popups.splice(i, 1);
    }
  }

  function updatePlaying(dt) {
    elapsed += dt;
    if (shieldTimer > 0) shieldTimer = Math.max(0, shieldTimer - dt);
    if (shakeTime > 0) shakeTime = Math.max(0, shakeTime - dt);

    // Passive survival score (bonus during gusts)
    score += dt * (wind.phase === 'gust' ? 9 : 4);

    // Blizzard wind cycle
    wind.timer -= dt;
    if (wind.phase === 'calm') {
      wind.strength += (0 - wind.strength) * Math.min(1, dt * 1.8);
      if (wind.timer <= 0) {
        wind.phase = 'warn';
        wind.timer = 3.5;
        audio.gustAlert();
        addPopup(player.x, player.y - 32, 'GUST COMING', '#9de2ff');
      }
    } else if (wind.phase === 'warn') {
      wind.strength += (0.28 - wind.strength) * Math.min(1, dt * 2.2);
      if (wind.timer <= 0) {
        wind.phase = 'gust';
        wind.timer = Math.min(11, 7.2 + elapsed * 0.025);
        triggerShake(3.2, 0.32);
      }
    } else if (wind.phase === 'gust') {
      wind.strength += (1 - wind.strength) * Math.min(1, dt * 2.4);
      if (wind.timer <= 0) {
        wind.phase = 'calm';
        wind.timer = Math.max(12, 21 - elapsed * 0.045);
      }
    }

    // Gather movement input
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
      if (dist > 14) {
        ix = dx / dist;
        iy = dy / dist;
      }
    }

    const inputLen = Math.hypot(ix, iy);
    if (inputLen > 0.001) {
      ix /= inputLen;
      iy /= inputLen;
    }

    // Sprint handling
    const wantsSprint = (keys.has('ShiftLeft') || keys.has('ShiftRight')) && inputLen > 0.1;
    const isSprinting = wantsSprint && player.stamina > 2;
    if (isSprinting) {
      player.stamina = Math.max(0, player.stamina - 32 * dt);
    } else {
      player.stamina = Math.min(100, player.stamina + (inputLen < 0.1 ? 30 : 18) * dt);
    }

    // Slight drag when heading straight into a gust
    let windPush = 0;
    if (wind.strength > 0.2 && !sheltered) {
      windPush = wind.strength * 24;
    }

    const maxSpeed = isSprinting ? 295 : 196;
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
      player.walkPhase += moved * 0.12;
      player.stepDist += moved;
      if (inputLen > 0.05) {
        const desiredAngle = Math.atan2(iy, ix);
        let diff = desiredAngle - player.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        player.angle += diff * Math.min(1, 14 * dt);
      }
      if (player.stepDist > 16) {
        player.stepDist = 0;
        const side = Math.sin(player.walkPhase) >= 0 ? 1 : -1;
        const perpX = -Math.sin(player.angle) * side * 4.5;
        const perpY = Math.cos(player.angle) * side * 4.5;
        footprints.push({
          x: player.x + perpX,
          y: player.y + perpY,
          angle: player.angle,
          life: 6.5,
          maxLife: 6.5,
        });
        if (footprints.length > 65) footprints.shift();
        if (isSprinting) {
          burst(player.x, player.y + 8, 2, 'rgba(220, 240, 255, 0.55)', 12, 34, 0.22, 0.4, 2.6);
        }
      }
    }

    // Scarf trail follows opposite movement + wind
    if (player.scarf.length > 0) {
      player.scarf[0].x = player.x - Math.cos(player.angle) * 6;
      player.scarf[0].y = player.y - Math.sin(player.angle) * 6;
      for (let i = 1; i < player.scarf.length; i++) {
        const prev = player.scarf[i - 1];
        const curr = player.scarf[i];
        curr.x += (wind.dirX * (22 + wind.strength * 95) - player.vx * 0.14) * dt;
        curr.y += (wind.dirY * (14 + wind.strength * 40) - player.vy * 0.14) * dt;
        const dx = curr.x - prev.x;
        const dy = curr.y - prev.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const segLen = 5.4;
        if (d > segLen) {
          curr.x = prev.x + (dx / d) * segLen;
          curr.y = prev.y + (dy / d) * segLen;
        }
      }
    }

    // Shelter check behind tent/rocks during gusts
    sheltered = wind.phase === 'gust' && isPlayerSheltered();

    // Campfire fuel burn (slowly ramps harder as minutes pass)
    const burnRate = (2.1 + Math.min(1.6, elapsed * 0.014)) * (wind.phase === 'gust' ? 1.4 : 1.0);
    fireFuel = Math.max(0, fireFuel - burnRate * dt);

    // Body heat calculation
    const warmRadius = getWarmRadius();
    const distToFire = Math.hypot(player.x - CAMP_X, player.y - CAMP_Y);
    if (warmRadius > 0 && distToFire <= warmRadius) {
      const closeness = 1 - Math.max(0, (distToFire - 35) / Math.max(1, warmRadius - 35));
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

    if (heat < 24 && heat > 0) {
      audio.lowHeatPulse(elapsed);
    }

    // Cold breath puffs
    player.breathTimer -= dt;
    if (player.breathTimer <= 0) {
      player.breathTimer = heat < 45 ? 0.85 : 1.65;
      particles.push({
        x: player.x + Math.cos(player.angle) * 11,
        y: player.y + Math.sin(player.angle) * 11 - 4,
        vx: Math.cos(player.angle) * 10 + wind.dirX * (16 + wind.strength * 65),
        vy: Math.sin(player.angle) * 6 - 10,
        size: 3.2,
        color: 'rgba(225, 242, 255, 0.34)',
        life: 0.65,
        maxLife: 0.65,
        kind: 'smoke',
      });
    }

    // Auto-toss carried wood/coal into the campfire when nearby
    if (player.tossCooldown > 0) player.tossCooldown -= dt;
    if (distToFire <= 86 && player.carrying.length > 0 && player.tossCooldown <= 0) {
      const nextFuel = player.carrying.shift();
      player.tossCooldown = 0.2;
      tossedLogs.push({
        kind: nextFuel,
        startX: player.x,
        startY: player.y - 6,
        t: 0,
        dur: 0.28,
      });
    }

    // Collect items
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      it.age += dt;
      it.bob += dt * 3.4;

      const d = Math.hypot(player.x - it.x, player.y - it.y);
      if (d > player.r + it.r + 10) continue;

      if (it.kind === 'wood' || it.kind === 'coal') {
        if (player.carrying.length >= MAX_FUEL_CARRY) {
          // Gentle feedback popup once per cooldown
          if (it.fullHintCooldown === undefined || elapsed > it.fullHintCooldown) {
            addPopup(player.x, player.y - 30, 'PACK FULL', '#ffd2a1');
            it.fullHintCooldown = elapsed + 1.2;
          }
          continue;
        }
        player.carrying.push(it.kind);
        score += it.kind === 'coal' ? 20 : 10;
        audio.pickup(it.kind);
        burst(it.x, it.y, 8, it.kind === 'coal' ? '#ffb357' : '#d89b60', 30, 88, 0.25, 0.5, 2.8);
        addPopup(it.x, it.y - 14, it.kind === 'coal' ? '+COAL' : '+WOOD', '#ffe0b3');
        items.splice(i, 1);
      } else if (it.kind === 'supply') {
        suppliesCollected += 1;
        heat = Math.min(100, heat + 14);
        player.stamina = 100;
        score += 75;
        audio.pickup('supply');
        burst(it.x, it.y, 12, '#62f0df', 35, 115, 0.3, 0.58, 3.2);
        addPopup(it.x, it.y - 14, '+14 HEAT · +75', '#8afff0');
        items.splice(i, 1);
      } else if (it.kind === 'flare') {
        heat = Math.min(100, heat + 24);
        shieldTimer = Math.max(shieldTimer, 5.5);
        score += 100;
        audio.pickup('flare');
        burst(it.x, it.y, 18, '#ff99b8', 42, 138, 0.34, 0.66, 3.5);
        addPopup(it.x, it.y - 14, 'WARMTH SHIELD!', '#ffd6e2');
        items.splice(i, 1);
      }
    }

    // Keep supplies spawning at a lively, fair pace
    spawnTimer -= dt;
    const maxItems = 7;
    if (spawnTimer <= 0 && items.length < maxItems) {
      spawnItem();
      const fuelCountOnMap = items.filter((it) => it.kind === 'wood' || it.kind === 'coal').length;
      if (fuelCountOnMap < 2) {
        spawnItem('wood');
      }
      spawnTimer = Math.max(1.8, 3.2 - elapsed * 0.01);
    }

    // Check defeat condition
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

  // Drawing helpers
  function drawWarmthGlow(targetCtx) {
    const r = getWarmRadius();
    if (r <= 1) return;

    const flicker = 1 + Math.sin(globalTime * 8.3) * 0.02 + Math.sin(globalTime * 13.7) * 0.014;
    const gr = r * flicker;

    targetCtx.save();
    const grad = targetCtx.createRadialGradient(CAMP_X, CAMP_Y, 10, CAMP_X, CAMP_Y, gr);
    grad.addColorStop(0, 'rgba(255, 178, 72, 0.38)');
    grad.addColorStop(0.38, 'rgba(255, 128, 42, 0.2)');
    grad.addColorStop(0.75, 'rgba(255, 105, 36, 0.08)');
    grad.addColorStop(1, 'rgba(255, 105, 36, 0)');
    targetCtx.fillStyle = grad;
    targetCtx.beginPath();
    targetCtx.arc(CAMP_X, CAMP_Y, gr, 0, Math.PI * 2);
    targetCtx.fill();

    // Subtle thermal boundary dashed ring so player reads safe zone clearly
    targetCtx.strokeStyle = 'rgba(255, 200, 118, 0.34)';
    targetCtx.lineWidth = 2;
    targetCtx.setLineDash([7, 9]);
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
      targetCtx.ellipse(0, 0, 4.2, 2.3, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }
  }

  function drawCampfire(targetCtx) {
    const ratio = Math.max(0, Math.min(1, fireFuel / 100));

    targetCtx.save();
    targetCtx.translate(CAMP_X, CAMP_Y);

    // Ash bed shadow
    targetCtx.fillStyle = 'rgba(8, 12, 18, 0.52)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 4, 34, 29, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Stone ring
    for (const st of fireStones) {
      targetCtx.save();
      targetCtx.translate(st.x, st.y);
      targetCtx.rotate(st.rot);
      const tone = Math.round(92 * st.shade);
      targetCtx.fillStyle = `rgb(${tone}, ${tone + 8}, ${tone + 20})`;
      targetCtx.beginPath();
      targetCtx.ellipse(0, 0, st.rx, st.ry, 0, 0, Math.PI * 2);
      targetCtx.fill();
      // tiny snow/light rim
      targetCtx.fillStyle = ratio > 0.1 ? 'rgba(255, 198, 128, 0.25)' : 'rgba(200, 224, 245, 0.28)';
      targetCtx.beginPath();
      targetCtx.ellipse(-1, -1.5, st.rx * 0.65, st.ry * 0.45, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
    }

    // Crossed firewood logs
    targetCtx.strokeStyle = '#4e2f1d';
    targetCtx.lineWidth = 7;
    targetCtx.lineCap = 'round';
    targetCtx.beginPath();
    targetCtx.moveTo(-16, 7);
    targetCtx.lineTo(15, -8);
    targetCtx.moveTo(-14, -9);
    targetCtx.lineTo(16, 8);
    targetCtx.stroke();

    // Glowing coals underneath
    const emberAlpha = 0.26 + ratio * 0.68 + Math.sin(globalTime * 6) * 0.06;
    targetCtx.fillStyle = `rgba(255, 92, 32, ${Math.min(1, emberAlpha).toFixed(3)})`;
    targetCtx.beginPath();
    targetCtx.ellipse(0, 1, 13, 9, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Multi-layer animated flame tongues
    if (ratio > 0.02) {
      const hScale = 0.45 + ratio * 0.85;
      const sway = Math.sin(globalTime * 11.2) * 3.5 + wind.dirX * wind.strength * 8;
      const sway2 = Math.cos(globalTime * 14.5) * 2.8 + wind.dirX * wind.strength * 6;

      // Outer deep orange tongue
      targetCtx.fillStyle = '#ff632b';
      targetCtx.beginPath();
      targetCtx.moveTo(-14 * hScale, 3);
      targetCtx.quadraticCurveTo(-15 * hScale, -18 * hScale, sway, -38 * hScale);
      targetCtx.quadraticCurveTo(15 * hScale, -18 * hScale, 14 * hScale, 3);
      targetCtx.closePath();
      targetCtx.fill();

      // Middle warm amber tongue
      targetCtx.fillStyle = '#ffab36';
      targetCtx.beginPath();
      targetCtx.moveTo(-9.5 * hScale, 3);
      targetCtx.quadraticCurveTo(-9 * hScale, -13 * hScale, sway2 * 0.8, -28 * hScale);
      targetCtx.quadraticCurveTo(10 * hScale, -13 * hScale, 9.5 * hScale, 3);
      targetCtx.closePath();
      targetCtx.fill();

      // Inner bright core
      targetCtx.fillStyle = '#fff0a6';
      targetCtx.beginPath();
      targetCtx.moveTo(-5.5 * hScale, 2);
      targetCtx.quadraticCurveTo(-5 * hScale, -8 * hScale, sway * 0.35, -16 * hScale);
      targetCtx.quadraticCurveTo(5 * hScale, -8 * hScale, 5.5 * hScale, 2);
      targetCtx.closePath();
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawObstacle(targetCtx, ob) {
    targetCtx.save();
    targetCtx.translate(ob.x, ob.y);

    if (ob.kind === 'tent') {
      // Soft ground shadow
      targetCtx.fillStyle = 'rgba(7, 15, 27, 0.38)';
      targetCtx.beginPath();
      targetCtx.ellipse(8, 12, 48, 28, ob.angle || 0, 0, Math.PI * 2);
      targetCtx.fill();

      targetCtx.rotate(ob.angle || 0);

      // Tent guy lines
      targetCtx.strokeStyle = 'rgba(220, 238, 255, 0.25)';
      targetCtx.lineWidth = 1.5;
      targetCtx.beginPath();
      targetCtx.moveTo(-40, 0);
      targetCtx.lineTo(-56, -8);
      targetCtx.moveTo(40, 0);
      targetCtx.lineTo(56, 8);
      targetCtx.stroke();

      // Rear shaded slope
      targetCtx.fillStyle = '#1b5d6c';
      targetCtx.beginPath();
      targetCtx.moveTo(-40, -24);
      targetCtx.lineTo(40, -24);
      targetCtx.lineTo(42, 0);
      targetCtx.lineTo(-42, 0);
      targetCtx.closePath();
      targetCtx.fill();

      // Front sunlit/warm slope
      targetCtx.fillStyle = '#e07a3c';
      targetCtx.beginPath();
      targetCtx.moveTo(-42, 0);
      targetCtx.lineTo(42, 0);
      targetCtx.lineTo(38, 24);
      targetCtx.lineTo(-38, 24);
      targetCtx.closePath();
      targetCtx.fill();

      // Snow cap clinging along ridge
      targetCtx.fillStyle = '#e3f1fc';
      targetCtx.beginPath();
      targetCtx.roundRect(-38, -7, 76, 11, 5);
      targetCtx.fill();

      // Ridge pole
      targetCtx.strokeStyle = '#6b472b';
      targetCtx.lineWidth = 3;
      targetCtx.beginPath();
      targetCtx.moveTo(-43, 0);
      targetCtx.lineTo(43, 0);
      targetCtx.stroke();

      // Dark doorway + warm tiny lantern glow facing camp
      targetCtx.fillStyle = '#203242';
      targetCtx.beginPath();
      targetCtx.moveTo(10, 24);
      targetCtx.lineTo(22, 6);
      targetCtx.lineTo(32, 24);
      targetCtx.closePath();
      targetCtx.fill();

      targetCtx.fillStyle = 'rgba(255, 204, 112, 0.58)';
      targetCtx.beginPath();
      targetCtx.arc(21.5, 19, 3.5, 0, Math.PI * 2);
      targetCtx.fill();
    } else {
      // Faceted granite boulder with snow cap
      targetCtx.fillStyle = 'rgba(6, 14, 24, 0.36)';
      targetCtx.beginPath();
      targetCtx.ellipse(7, 9, ob.r * 1.04, ob.r * 0.78, 0.15, 0, Math.PI * 2);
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

      // Dark lower facet
      targetCtx.fillStyle = '#2b3a4b';
      targetCtx.beginPath();
      targetCtx.moveTo(-ob.r * 0.32, ob.r * 0.76);
      targetCtx.lineTo(ob.r * 0.72, ob.r * 0.62);
      targetCtx.lineTo(ob.r * 0.92, -ob.r * 0.18);
      targetCtx.lineTo(0, ob.r * 0.08);
      targetCtx.closePath();
      targetCtx.fill();

      // Snow pillow cap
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
    const hover = Math.sin(it.bob) * 2.5;

    targetCtx.save();
    targetCtx.translate(it.x, it.y);
    targetCtx.scale(bounce, bounce);

    // Soft ground shadow
    targetCtx.fillStyle = 'rgba(5, 14, 24, 0.34)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 10, 14, 7, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Subtle beacon halo for readability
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
    targetCtx.arc(0, hover, 20 + Math.sin(it.bob) * 2.2, 0, Math.PI * 2);
    targetCtx.fill();

    targetCtx.translate(0, hover);

    if (it.kind === 'wood') {
      // Stacked firewood logs with twine
      targetCtx.fillStyle = '#7e4823';
      targetCtx.beginPath();
      targetCtx.roundRect(-14, -3, 28, 8, 4);
      targetCtx.fill();
      targetCtx.fillStyle = '#a05d2f';
      targetCtx.beginPath();
      targetCtx.roundRect(-11, -9, 24, 8, 4);
      targetCtx.fill();
      // Cut wood end ring
      targetCtx.fillStyle = '#e6bd8a';
      targetCtx.beginPath();
      targetCtx.ellipse(12, 1, 2.8, 3.8, 0, 0, Math.PI * 2);
      targetCtx.ellipse(11, -5, 2.6, 3.6, 0, 0, Math.PI * 2);
      targetCtx.fill();
      // Binding twine
      targetCtx.strokeStyle = '#d7c097';
      targetCtx.lineWidth = 2;
      targetCtx.beginPath();
      targetCtx.moveTo(-2, -10);
      targetCtx.lineTo(-2, 6);
      targetCtx.stroke();
    } else if (it.kind === 'coal') {
      // Faceted ember coal core
      targetCtx.fillStyle = '#202631';
      targetCtx.beginPath();
      targetCtx.moveTo(-11, 6);
      targetCtx.lineTo(-13, -4);
      targetCtx.lineTo(-3, -12);
      targetCtx.lineTo(10, -8);
      targetCtx.lineTo(13, 3);
      targetCtx.lineTo(2, 10);
      targetCtx.closePath();
      targetCtx.fill();

      // Hot glowing veins
      const glow = 0.72 + 0.25 * Math.sin(globalTime * 6 + it.bob);
      targetCtx.strokeStyle = `rgba(255, 148, 42, ${glow.toFixed(3)})`;
      targetCtx.lineWidth = 2.4;
      targetCtx.beginPath();
      targetCtx.moveTo(-7, 2);
      targetCtx.lineTo(0, -3);
      targetCtx.lineTo(7, 2);
      targetCtx.moveTo(0, -3);
      targetCtx.lineTo(1, -8);
      targetCtx.stroke();
    } else if (it.kind === 'supply') {
      // Arctic expedition supply crate
      targetCtx.fillStyle = '#185e6a';
      targetCtx.strokeStyle = '#9efbf0';
      targetCtx.lineWidth = 1.6;
      targetCtx.beginPath();
      targetCtx.roundRect(-12, -11, 24, 22, 4);
      targetCtx.fill();
      targetCtx.stroke();

      // Crisp cross emblem
      targetCtx.fillStyle = '#e7fffa';
      targetCtx.fillRect(-2.5, -6, 5, 12);
      targetCtx.fillRect(-6, -2.5, 12, 5);
    } else if (it.kind === 'flare') {
      // Thermal flare capsule
      targetCtx.rotate(-0.45);
      targetCtx.fillStyle = '#d9416c';
      targetCtx.beginPath();
      targetCtx.roundRect(-13, -5, 22, 10, 4);
      targetCtx.fill();
      targetCtx.fillStyle = '#ffd97d';
      targetCtx.beginPath();
      targetCtx.arc(10, 0, 5.5 + Math.sin(globalTime * 12) * 1.4, 0, Math.PI * 2);
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function drawTossedLogs(targetCtx) {
    for (const tl of tossedLogs) {
      const p = tl.t;
      const x = tl.startX + (CAMP_X - tl.startX) * p;
      const y = tl.startY + (CAMP_Y - 6 - tl.startY) * p - Math.sin(p * Math.PI) * 38;
      targetCtx.save();
      targetCtx.translate(x, y);
      targetCtx.rotate(p * Math.PI * 3);
      targetCtx.fillStyle = tl.kind === 'coal' ? '#2c3440' : '#9c5b2e';
      targetCtx.beginPath();
      targetCtx.roundRect(-7, -3.5, 14, 7, 3);
      targetCtx.fill();
      if (tl.kind === 'coal') {
        targetCtx.fillStyle = '#ff9d38';
        targetCtx.beginPath();
        targetCtx.arc(0, 0, 2.2, 0, Math.PI * 2);
        targetCtx.fill();
      }
      targetCtx.restore();
    }
  }

  function drawPlayer(targetCtx) {
    const shiverX = player.shiver > 0.1 ? Math.sin(globalTime * 48) * 1.8 * player.shiver : 0;
    const bob = Math.abs(Math.sin(player.walkPhase)) * 2.2;

    // Warm flare shield aura if active
    if (shieldTimer > 0) {
      targetCtx.save();
      targetCtx.strokeStyle = `rgba(255, 178, 198, ${(0.35 + Math.sin(globalTime * 8) * 0.15).toFixed(3)})`;
      targetCtx.lineWidth = 2.5;
      targetCtx.beginPath();
      targetCtx.arc(player.x, player.y, 29, 0, Math.PI * 2);
      targetCtx.stroke();
      targetCtx.restore();
    }

    // Trailing scarf
    if (player.scarf.length > 1) {
      targetCtx.save();
      targetCtx.strokeStyle = '#ff574d';
      targetCtx.lineWidth = 5.5;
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

    // Ground shadow
    targetCtx.fillStyle = 'rgba(5, 12, 22, 0.42)';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 12, 13, 6.5, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Subtle stamina arc only when depleted
    if (mode === 'playing' && player.stamina < 98) {
      const frac = player.stamina / 100;
      targetCtx.strokeStyle = 'rgba(130, 225, 255, 0.72)';
      targetCtx.lineWidth = 2.6;
      targetCtx.beginPath();
      targetCtx.arc(0, 11, 20, Math.PI * 0.15, Math.PI * 0.15 + Math.PI * 0.7 * frac);
      targetCtx.stroke();
    }

    targetCtx.translate(0, -bob);
    targetCtx.rotate(player.angle);

    // Backpack behind explorer
    targetCtx.fillStyle = '#5c412f';
    targetCtx.beginPath();
    targetCtx.roundRect(-14, -9, 9, 18, 3);
    targetCtx.fill();

    // Parka body
    targetCtx.fillStyle = '#2b8a9e';
    targetCtx.beginPath();
    targetCtx.ellipse(0, 0, 12, 11, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Fur trim hood collar
    targetCtx.fillStyle = '#f2e8d8';
    targetCtx.beginPath();
    targetCtx.arc(2.5, 0, 9.2, 0, Math.PI * 2);
    targetCtx.fill();

    // Inner hood / face
    targetCtx.fillStyle = '#236f80';
    targetCtx.beginPath();
    targetCtx.arc(1.2, 0, 7.2, 0, Math.PI * 2);
    targetCtx.fill();

    // Warm face visor
    targetCtx.fillStyle = '#f6cfa9';
    targetCtx.beginPath();
    targetCtx.ellipse(6.5, 0, 3.6, 4.6, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Small dark goggles
    targetCtx.fillStyle = '#182b3d';
    targetCtx.fillRect(6, -3.5, 2.2, 7);

    targetCtx.restore();

    // Mini carried-fuel stack dots hovering cleanly near explorer
    if (player.carrying.length > 0) {
      const startX = player.x - ((player.carrying.length - 1) * 9) / 2;
      for (let i = 0; i < player.carrying.length; i++) {
        const cx = startX + i * 9;
        const cy = player.y - 25;
        targetCtx.fillStyle = player.carrying[i] === 'coal' ? '#252c36' : '#a86432';
        targetCtx.strokeStyle = player.carrying[i] === 'coal' ? '#ff9d38' : '#f2c18a';
        targetCtx.lineWidth = 1.4;
        targetCtx.beginPath();
        targetCtx.arc(cx, cy, 3.6, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.stroke();
      }
    }
  }

  function drawPine(targetCtx, p) {
    const sway = Math.sin(globalTime * 1.9 + p.phase) * (1.2 + wind.strength * 4.5) + wind.strength * 4;
    targetCtx.save();
    targetCtx.translate(p.x, p.y);
    targetCtx.scale(p.scale, p.scale);

    // Shadow
    targetCtx.fillStyle = 'rgba(6, 13, 24, 0.36)';
    targetCtx.beginPath();
    targetCtx.ellipse(6, 10, 26, 15, 0, 0, Math.PI * 2);
    targetCtx.fill();

    // Layered pine boughs
    const layers = [
      { r: 28, y: 0, s: sway * 0.25, col: '#13313d', snow: '#a9cce5' },
      { r: 21, y: -11, s: sway * 0.55, col: '#18404d', snow: '#cbe3f4' },
      { r: 13, y: -21, s: sway * 0.9, col: '#1f505d', snow: '#e8f4fc' },
    ];
    for (const ly of layers) {
      targetCtx.fillStyle = ly.col;
      targetCtx.beginPath();
      targetCtx.arc(ly.s, ly.y, ly.r, 0, Math.PI * 2);
      targetCtx.fill();

      // Snow crest on windward/top side
      targetCtx.fillStyle = ly.snow;
      targetCtx.beginPath();
      targetCtx.arc(ly.s - 3, ly.y - 4, ly.r * 0.68, Math.PI * 0.9, Math.PI * 2.05);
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
    targetCtx.font = '800 13px "Segoe UI", system-ui, sans-serif';
    targetCtx.textAlign = 'center';
    for (const pp of popups) {
      const a = Math.max(0, pp.life / pp.maxLife);
      targetCtx.globalAlpha = a;
      targetCtx.lineWidth = 3.5;
      targetCtx.strokeStyle = 'rgba(7, 16, 28, 0.8)';
      targetCtx.strokeText(pp.text, pp.x, pp.y);
      targetCtx.fillStyle = pp.color;
      targetCtx.fillText(pp.text, pp.x, pp.y);
    }
    targetCtx.restore();
  }

  function drawSnowAndWind(targetCtx) {
    // Wind streaks across viewport during blizzard gusts
    if (wind.strength > 0.14) {
      targetCtx.save();
      targetCtx.strokeStyle = `rgba(210, 238, 255, ${(wind.strength * 0.24).toFixed(3)})`;
      targetCtx.lineWidth = 1.6;
      const streakCount = Math.floor(8 + wind.strength * 20);
      for (let i = 0; i < streakCount; i++) {
        const sx = ((globalTime * (420 + i * 27) + i * 193) % (WORLD_W + 220)) - 110;
        const sy = ((i * 89 + globalTime * 110) % (WORLD_H + 80)) - 40;
        targetCtx.beginPath();
        targetCtx.moveTo(sx, sy);
        targetCtx.lineTo(sx - wind.dirX * (45 + wind.strength * 55), sy - wind.dirY * (18 + wind.strength * 20));
        targetCtx.stroke();
      }
      targetCtx.restore();
    }

    // Multi-layer blowing snowflakes
    targetCtx.save();
    for (const s of snow) {
      targetCtx.fillStyle = `rgba(232, 246, 255, ${s.alpha})`;
      if (wind.strength > 0.45 && s.depth >= 1) {
        targetCtx.beginPath();
        targetCtx.moveTo(s.x, s.y);
        targetCtx.lineTo(s.x - wind.dirX * (7 + wind.strength * 9), s.y - wind.dirY * 4);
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
    // Full-bleed dark polar night background (eliminates letterbox seams)
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.fillStyle = '#0c1828';
    ctx.fillRect(0, 0, view.cssW, view.cssH);

    // Optional micro screen-shake
    let sx = 0;
    let sy = 0;
    if (shakeTime > 0) {
      const mag = shakeAmp * (shakeTime / 0.32);
      sx = (Math.random() - 0.5) * mag * 2;
      sy = (Math.random() - 0.5) * mag * 2;
    }

    ctx.save();
    ctx.translate(view.offsetX + sx, view.offsetY + sy);
    ctx.scale(view.scale, view.scale);

    // Ground
    ctx.drawImage(terrainCanvas, 0, 0);
    drawWarmthGlow(ctx);
    drawFootprints(ctx);

    // Depth-sorted world entities (camp props, campfire, items, explorer)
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

    // Framing pine ring drawn above edges
    for (const p of pines) drawPine(ctx, p);

    // Atmospheric blizzard veil
    if (wind.strength > 0.05) {
      ctx.fillStyle = `rgba(175, 220, 250, ${(wind.strength * 0.1).toFixed(3)})`;
      ctx.fillRect(-120, -120, WORLD_W + 240, WORLD_H + 240);
    }

    drawSnowAndWind(ctx);
    drawPopups(ctx);

    ctx.restore();
  }

  // Responsive viewport sizing (keeps full single-screen playfield visible)
  function resize() {
    view.cssW = window.innerWidth;
    view.cssH = window.innerHeight;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.max(1, Math.floor(view.cssW * view.dpr));
    canvas.height = Math.max(1, Math.floor(view.cssH * view.dpr));

    const padX = view.cssW > 860 ? 18 : 6;
    const padY = view.cssH > 600 ? 14 : 6;
    const scaleX = (view.cssW - padX * 2) / WORLD_W;
    const scaleY = (view.cssH - padY * 2) / WORLD_H;
    view.scale = Math.max(0.25, Math.min(scaleX, scaleY));
    view.offsetX = (view.cssW - WORLD_W * view.scale) * 0.5;
    view.offsetY = (view.cssH - WORLD_H * view.scale) * 0.5;
  }

  function screenToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    return {
      x: (lx - view.offsetX) / view.scale,
      y: (ly - view.offsetY) / view.scale,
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
    if (mode !== 'playing') return;
    audio.unlock();
    pointer.active = true;
    const wp = screenToWorld(e.clientX, e.clientY);
    pointer.worldX = wp.x;
    pointer.worldY = wp.y;
  });

  window.addEventListener('pointermove', (e) => {
    if (!pointer.active) return;
    const wp = screenToWorld(e.clientX, e.clientY);
    pointer.worldX = wp.x;
    pointer.worldY = wp.y;
  });

  window.addEventListener('pointerup', () => {
    pointer.active = false;
  });

  startBtn.addEventListener('click', startGame);
  restartBtn.addEventListener('click', startGame);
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
        // Gentle idle warmth shimmer on menu / gameover
        coldVignette.style.opacity = mode === 'gameover' ? '0.68' : '0.08';
      }
    }

    render();
    rafId = window.requestAnimationFrame(loop);
  }

  // Boot
  initSnow();
  resetWorld('menu');
  resize();
  rafId = window.requestAnimationFrame(loop);

  // Clean up only if page unloads
  window.addEventListener('pagehide', () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  });
})();
