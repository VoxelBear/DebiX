// src/player/LiquidCameraFilter.js
import { S, clamp } from '../core/State.js';
import { scene, camera } from '../core/SceneManager.js';
import { sfx } from '../core/AudioEngine.js';
import { getEffectStacks } from '../core/StatusEffects.js';
import { normalizeWeatherSubstance } from '../core/WeatherAndClouds.js';
import { sampleGlobalOceanHeight, getGlobalOceanVirtualBlock } from '../core/WaterAndOcean.js';

let filterCv = null;
let filterCtx = null;
let mediaBlend = 0;
let lastMediumType = null; // null | 'liquid' | 'gas'
let activeMediumType = null; // null | 'liquid' | 'gas'
let currentRgb = { r: 56, g: 159, b: 255 };
let targetRgb = { r: 56, g: 159, b: 255 };

const _vCamLocal = new THREE.Vector3();
const _baseFogColTmp = new THREE.Color();
const _medFogColTmp = new THREE.Color();

function getActiveAirFog() {
  const wr = S.weatherRuntime;
  const ws = S.worldSettings || {};
  const color = (wr && wr.effectiveFogColor) ? wr.effectiveFogColor : (ws.fogColor || '#88ccff');
  const density = (wr && typeof wr.effectiveFogDensity === 'number')
    ? wr.effectiveFogDensity
    : (ws.fogDensity ?? 0.0038);
  return { color, density };
}

// Пул пузырьков для жидкости
const BUBBLE_COUNT = 18;
const bubbles = [];

function initBubbles() {
  if (bubbles.length > 0) return;
  for (let i = 0; i < BUBBLE_COUNT; i++) {
    bubbles.push({
      x: Math.random(),
      y: Math.random(),
      size: 5 + Math.random() * 12,
      speed: 0.12 + Math.random() * 0.28,
      wobbleSpeed: 2.0 + Math.random() * 3.0,
      wobbleAmp: 0.015 + Math.random() * 0.025,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.35 + Math.random() * 0.45
    });
  }
}

// Пул мягких облачных частиц для газа / тумана
const GAS_PARTICLE_COUNT = 20;
const gasPuffs = [];

function initGasPuffs() {
  if (gasPuffs.length > 0) return;
  for (let i = 0; i < GAS_PARTICLE_COUNT; i++) {
    gasPuffs.push({
      x: Math.random(),
      y: Math.random(),
      size: 16 + Math.random() * 32,
      speedX: 0.04 + Math.random() * 0.09,
      speedY: (Math.random() - 0.5) * 0.02,
      wobbleSpeed: 1.2 + Math.random() * 1.8,
      wobbleAmp: 0.02 + Math.random() * 0.03,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.16 + Math.random() * 0.28
    });
  }
}

// Стекающие капли на «стекле» камеры после выныривания из жидкости
const lensDrops = [];

function spawnLensExitDrops(r, g, b) {
  lensDrops.length = 0;
  for (let i = 0; i < 11; i++) {
    lensDrops.push({
      x: 0.08 + Math.random() * 0.84,
      y: 0.06 + Math.random() * 0.62,
      rad: 4 + Math.random() * 9,
      vy: 0.02 + Math.random() * 0.05,
      age: 0,
      maxAge: 2.0 + Math.random() * 1.5,
      r, g, b
    });
  }
}

function updateAndDrawLensDrops(ctx, w, h, dt) {
  if (lensDrops.length === 0) return false;
  for (let i = lensDrops.length - 1; i >= 0; i--) {
    const d = lensDrops[i];
    d.age += dt;
    if (d.age >= d.maxAge) {
      lensDrops.splice(i, 1);
      continue;
    }
    const t01 = d.age / d.maxAge;
    // Капля чуть держится, потом ускоренно стекает вниз
    d.vy += (0.045 + d.rad * 0.008) * dt;
    d.y += d.vy * dt * (t01 > 0.15 ? 1.0 : 0.25);
    const alpha = (1 - t01) * 0.62;
    const px = d.x * w;
    const py = d.y * h;
    const rx = d.rad * (0.92 - t01 * 0.2);
    const ry = rx * (1.28 + Math.min(0.65, d.vy * 2.2));

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${d.r},${d.g},${d.b},${(alpha * 0.34).toFixed(3)})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.68).toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Глянцевый блик в верхней части капли
    ctx.beginPath();
    ctx.arc(px - rx * 0.3, py - ry * 0.32, Math.max(1.2, rx * 0.26), 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${(alpha * 0.9).toFixed(3)})`;
    ctx.fill();
    ctx.restore();
  }
  return lensDrops.length > 0;
}

function drawUnderwaterGodRays(ctx, w, h, t, blend, isAcid, isBlood) {
  if (isBlood || blend < 0.08) return;
  const col = isAcid ? '155, 255, 165' : '185, 240, 255';
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < 6; i++) {
    const baseX = w * (0.10 + i * 0.16) + Math.sin(t * (0.45 + i * 0.08) + i * 1.7) * 28;
    const rayW = (24 + (i % 3) * 18);
    const tilt = 55 + Math.sin(t * 0.35 + i) * 14;
    const rayH = h * (0.68 + (i % 2) * 0.22);
    const a = (0.065 + 0.035 * Math.sin(t * 1.1 + i * 2.1)) * blend;

    const gr = ctx.createLinearGradient(baseX, 0, baseX + tilt, rayH);
    gr.addColorStop(0.0, `rgba(${col},${a.toFixed(3)})`);
    gr.addColorStop(0.65, `rgba(${col},${(a * 0.35).toFixed(3)})`);
    gr.addColorStop(1.0, `rgba(${col},0)`);
    ctx.fillStyle = gr;

    ctx.beginPath();
    ctx.moveTo(baseX - rayW * 0.35, 0);
    ctx.lineTo(baseX + rayW * 0.35, 0);
    ctx.lineTo(baseX + tilt + rayW * 0.95, rayH);
    ctx.lineTo(baseX + tilt - rayW * 0.95, rayH);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function hexToRgb(hex) {
  if (!hex) return { r: 56, g: 159, b: 255 };
  let c = hex.replace('#', '').trim();
  if (c.length === 3) {
    c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
  }
  const num = parseInt(c, 16);
  if (isNaN(num)) return { r: 56, g: 159, b: 255 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255
  };
}

function ensureFilterCanvas() {
  if (filterCv) return filterCv;
  filterCv = document.createElement('canvas');
  filterCv.id = 'liquidFilterCanvas';
  filterCv.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:16;display:none;';
  document.body.appendChild(filterCv);
  filterCtx = filterCv.getContext('2d');
  initBubbles();
  initGasPuffs();
  return filterCv;
}

/* ---------- СМЕШИВАЕМЫЕ ПОГОДНЫЕ И ТЕМПЕРАТУРНЫЕ ФИЛЬТРЫ КАМЕРЫ ---------- */

let envFilterCv = null;
let envFilterCtx = null;
let frostBorderCv = null;
const _envBlend = { cold: 0, superCold: 0, warm: 0, burn: 0, blood: 0, toxic: 0 };

// Процедурная текстура обледеневшего стекла и морозных узоров (генерируется 1 раз — 0 нагрузки в кадре)
function ensureFrostBorderTexture() {
  if (frostBorderCv) return frostBorderCv;
  const fw = 640;
  const fh = 360;
  frostBorderCv = document.createElement('canvas');
  frostBorderCv.width = fw;
  frostBorderCv.height = fh;
  const g = frostBorderCv.getContext('2d');

  // Детерминированный генератор, чтобы узор был стабильным
  let seed = 731921;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // 1. Базовая матовая изморозь в 4 углах и вдоль кромок
  const corners = [[0, 0], [fw, 0], [fw, fh], [0, fh]];
  for (let i = 0; i < corners.length; i++) {
    const [cx0, cy0] = corners[i];
    const rad = fw * 0.34;
    const gr = g.createRadialGradient(cx0, cy0, rad * 0.05, cx0, cy0, rad);
    gr.addColorStop(0.0, 'rgba(226, 247, 255, 0.72)');
    gr.addColorStop(0.42, 'rgba(182, 232, 255, 0.34)');
    gr.addColorStop(0.78, 'rgba(140, 214, 255, 0.09)');
    gr.addColorStop(1.0, 'rgba(140, 214, 255, 0.0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, fw, fh);
  }

  // 2. Полупрозрачные ледяные грани / кристаллы, растущие из углов
  for (let c = 0; c < 4; c++) {
    const [cx0, cy0] = corners[c];
    const baseAng = Math.atan2(fh * 0.5 - cy0, fw * 0.5 - cx0);
    for (let k = 0; k < 14; k++) {
      const ang = baseAng + (rand() - 0.5) * 1.45;
      const len = 36 + rand() * 92;
      const halfW = 8 + rand() * 20;
      const tipX = cx0 + Math.cos(ang) * len;
      const tipY = cy0 + Math.sin(ang) * len;
      const px = -Math.sin(ang);
      const py = Math.cos(ang);
      const midDist = len * (0.28 + rand() * 0.25);
      const mx = cx0 + Math.cos(ang) * midDist;
      const my = cy0 + Math.sin(ang) * midDist;

      g.beginPath();
      g.moveTo(cx0, cy0);
      g.lineTo(mx + px * halfW, my + py * halfW);
      g.lineTo(tipX, tipY);
      g.lineTo(mx - px * halfW, my - py * halfW);
      g.closePath();

      const a = 0.07 + rand() * 0.14;
      g.fillStyle = `rgba(214, 245, 255, ${a.toFixed(3)})`;
      g.fill();
      g.strokeStyle = `rgba(245, 252, 255, ${(a * 1.45).toFixed(3)})`;
      g.lineWidth = 0.7;
      g.stroke();
    }
  }

  // 3. Рекурсивные морозные узоры-дендриты («папоротники» инея) по углам и периметру
  const drawFrostBranch = (x, y, ang, len, depth, width, alpha) => {
    if (depth <= 0 || len < 4) return;
    const steps = depth >= 3 ? 3 : 2;
    let curX = x;
    let curY = y;
    let curAng = ang;
    const segLen = len / steps;

    for (let s = 0; s < steps; s++) {
      curAng += (rand() - 0.5) * 0.24;
      const nx = curX + Math.cos(curAng) * segLen;
      const ny = curY + Math.sin(curAng) * segLen;

      g.strokeStyle = `rgba(232, 250, 255, ${(alpha * (1 - s * 0.18)).toFixed(3)})`;
      g.lineWidth = Math.max(0.45, width * (1 - s * 0.22));
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(curX, curY);
      g.lineTo(nx, ny);
      g.stroke();

      // Боковые кристаллические иголочки под ~48° в обе стороны
      if (depth > 1) {
        const subLen = len * (0.42 + rand() * 0.22) * (1 - s * 0.2);
        const spread = 0.68 + rand() * 0.28;
        drawFrostBranch(nx, ny, curAng - spread, subLen, depth - 1, width * 0.62, alpha * 0.78);
        drawFrostBranch(nx, ny, curAng + spread, subLen, depth - 1, width * 0.62, alpha * 0.78);
      }

      curX = nx;
      curY = ny;
    }
  };

  // Плотные кусты инея из углов
  for (let c = 0; c < 4; c++) {
    const [cx0, cy0] = corners[c];
    const inward = Math.atan2(fh * 0.5 - cy0, fw * 0.5 - cx0);
    for (let b = 0; b < 5; b++) {
      const a = inward + (b - 2) * 0.34 + (rand() - 0.5) * 0.14;
      const l = 52 + rand() * 56;
      drawFrostBranch(cx0, cy0, a, l, 3, 1.85, 0.52);
    }
  }

  // Более короткие ветви вдоль верхнего, нижнего и боковых краёв
  for (let i = 1; i <= 5; i++) {
    const tx = (fw * i) / 6 + (rand() - 0.5) * 32;
    drawFrostBranch(tx, 0, Math.PI * 0.5 + (rand() - 0.5) * 0.55, 22 + rand() * 24, 2, 1.25, 0.34);
    drawFrostBranch(tx, fh, -Math.PI * 0.5 + (rand() - 0.5) * 0.55, 22 + rand() * 24, 2, 1.25, 0.34);
  }
  for (let i = 1; i <= 3; i++) {
    const ty = (fh * i) / 4 + (rand() - 0.5) * 24;
    drawFrostBranch(0, ty, (rand() - 0.5) * 0.55, 24 + rand() * 28, 2, 1.25, 0.36);
    drawFrostBranch(fw, ty, Math.PI + (rand() - 0.5) * 0.55, 24 + rand() * 28, 2, 1.25, 0.36);
  }

  // 4. Кристаллическая зернистость инея ближе к краям и углам
  for (let i = 0; i < 650; i++) {
    const u = rand() * 2 - 1;
    const v = rand() * 2 - 1;
    const edgeDist = Math.hypot(u, v);
    if (edgeDist < 0.72) continue;
    const strength = clamp((edgeDist - 0.72) / 0.68, 0, 1);
    if (rand() > strength * strength) continue;
    const px = (u * 0.5 + 0.5) * fw;
    const py = (v * 0.5 + 0.5) * fh;
    const r = 0.6 + rand() * 1.9 * strength;
    g.fillStyle = `rgba(238, 251, 255, ${(0.12 + strength * 0.42).toFixed(3)})`;
    g.beginPath();
    g.arc(px, py, r, 0, Math.PI * 2);
    g.fill();
  }

  // 5. Мягкая очистка центральной зоны, чтобы узор никогда не мешал обзору
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.translate(fw * 0.5, fh * 0.5);
  g.scale(fw * 0.5, fh * 0.5);
  const clearGr = g.createRadialGradient(0, 0, 0.25, 0, 0, 1.02);
  clearGr.addColorStop(0.0, 'rgba(0,0,0,1)');
  clearGr.addColorStop(0.58, 'rgba(0,0,0,0.92)');
  clearGr.addColorStop(0.84, 'rgba(0,0,0,0.22)');
  clearGr.addColorStop(1.0, 'rgba(0,0,0,0)');
  g.fillStyle = clearGr;
  g.fillRect(-1, -1, 2, 2);
  g.restore();

  return frostBorderCv;
}

function ensureEnvFilterCanvas() {
  if (envFilterCv) return envFilterCv;
  envFilterCv = document.createElement('canvas');
  envFilterCv.id = 'envCameraFilterCanvas';
  envFilterCv.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:15;display:none;';
  document.body.appendChild(envFilterCv);
  envFilterCtx = envFilterCv.getContext('2d');
  return envFilterCv;
}

function resetEnvCameraFilters() {
  _envBlend.cold = 0;
  _envBlend.superCold = 0;
  _envBlend.warm = 0;
  _envBlend.burn = 0;
  _envBlend.blood = 0;
  _envBlend.toxic = 0;
  if (envFilterCv) envFilterCv.style.display = 'none';
}

function updateEnvCameraFilters(player, dt) {
  if (S.state !== 'play' || !player || S.playerDead || S.itemStudioOpen) {
    resetEnvCameraFilters();
    return;
  }

  const localC = S.weatherRuntime?.localTempC ?? 15;
  const ws = S.worldSettings?.weatherSettings;
  const sub = normalizeWeatherSubstance(ws?.type);
  const intensity = clamp(Number(ws?.intensity) ?? 0.75, 0.1, 1.0);
  const shelter = S.weatherRuntime?.playerShelter || 'open';
  const weatherShelterMult = shelter === 'enclosed' ? 0.35 : (shelter === 'roofed' ? 0.68 : 1.0);

  // Температурные пороги: от -15°C до +30°C — без фильтра
  const tgtCold = localC < -15 ? clamp((-15 - localC) / 25, 0, 1) : 0;
  const freezeStacks = getEffectStacks(player, 'freeze');
  const tgtSuperCold = Math.max(
    localC <= -40 ? clamp((-40 - localC) / 22, 0, 1) : 0,
    freezeStacks > 0 ? clamp(0.32 + freezeStacks * 0.09, 0, 0.92) : 0
  );
  const tgtWarm = localC > 30 ? clamp((localC - 30) / 20, 0, 1) : 0;
  const burnStacks = getEffectStacks(player, 'burn');
  const tgtBurn = Math.max(
    localC >= 50 ? clamp((localC - 50) / 28, 0, 1) : 0,
    burnStacks > 0 ? clamp(0.25 + burnStacks * 0.08, 0, 0.85) : 0
  );

  // Погодные фильтры (сила зависит от плотности осадков)
  const tgtBlood = sub === 'blood' ? clamp(intensity * weatherShelterMult, 0, 1) : 0;
  const tgtToxic = sub === 'acid' ? clamp(intensity * weatherShelterMult, 0, 1) : 0;

  const k = Math.min(1.0, dt * 3.2);
  _envBlend.cold += (tgtCold - _envBlend.cold) * k;
  _envBlend.superCold += (tgtSuperCold - _envBlend.superCold) * k;
  _envBlend.warm += (tgtWarm - _envBlend.warm) * k;
  _envBlend.burn += (tgtBurn - _envBlend.burn) * k;
  _envBlend.blood += (tgtBlood - _envBlend.blood) * k;
  _envBlend.toxic += (tgtToxic - _envBlend.toxic) * k;

  const maxAny = Math.max(
    _envBlend.cold, _envBlend.superCold, _envBlend.warm,
    _envBlend.burn, _envBlend.blood, _envBlend.toxic
  );

  if (maxAny < 0.005) {
    if (envFilterCv) envFilterCv.style.display = 'none';
    return;
  }

  const cv = ensureEnvFilterCanvas();
  cv.style.display = 'block';
  const w = Math.max(480, Math.floor(window.innerWidth / 2));
  const h = Math.max(270, Math.floor(window.innerHeight / 2));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }

  const ctx = envFilterCtx;
  ctx.clearRect(0, 0, w, h);
  const t = S.time || performance.now() * 0.001;
  const cx = w * 0.5;
  const cy = h * 0.5;

  // Эллиптический слой фильтра + цветная виньетка (центр 0..0.42 чистый, края 1.0, углы 1.414)
  const drawVignetteLayer = (r, g, b, tintA, edgeA, innerR = 0.42) => {
    if (tintA > 0.003) {
      ctx.fillStyle = `rgba(${r},${g},${b},${tintA.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
    if (edgeA > 0.003) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(cx, cy);
      const gr = ctx.createRadialGradient(0, 0, innerR, 0, 0, 1.42);
      gr.addColorStop(0.0, `rgba(${r},${g},${b},0)`);
      gr.addColorStop(0.58, `rgba(${r},${g},${b},${(edgeA * 0.36).toFixed(3)})`);
      gr.addColorStop(0.84, `rgba(${r},${g},${b},${(edgeA * 0.74).toFixed(3)})`);
      gr.addColorStop(1.0, `rgba(${r},${g},${b},${edgeA.toFixed(3)})`);
      ctx.fillStyle = gr;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
  };

  // 1. Синий холодный фильтр (<-15°C)
  if (_envBlend.cold > 0.005) {
    drawVignetteLayer(56, 165, 255, 0.12 * _envBlend.cold, 0.34 * _envBlend.cold);
  }

  // 2. Супер-холодный фильтр (<-40°C): ледяная корка и ветвящиеся морозные узоры по краям экрана
  if (_envBlend.superCold > 0.005) {
    const sc = _envBlend.superCold;
    drawVignetteLayer(165, 232, 255, 0.12 * sc, 0.48 * sc, 0.48);
    const frostTex = ensureFrostBorderTexture();
    const creepScale = 1.18 - 0.18 * sc;
    ctx.save();
    ctx.globalAlpha = clamp(sc * 0.96, 0, 0.96);
    ctx.translate(cx, cy);
    ctx.scale(creepScale, creepScale);
    ctx.drawImage(frostTex, -cx, -cy, w, h);
    ctx.restore();
  }

  // 3. Тёплый фильтр (>30°C)
  if (_envBlend.warm > 0.005) {
    drawVignetteLayer(255, 168, 56, 0.11 * _envBlend.warm, 0.30 * _envBlend.warm);
  }

  // 4. Фильтр горения / жара (>=50°C или горение): пульсирующее огненное марево
  if (_envBlend.burn > 0.005) {
    const pulse = 0.88 + 0.12 * Math.sin(t * 7.5);
    const bt = _envBlend.burn * pulse;
    drawVignetteLayer(255, 68, 18, 0.14 * bt, 0.52 * bt);
  }

  // 5. Кровавый фильтр при кровавых осадках (смешивается с температурным!)
  if (_envBlend.blood > 0.005) {
    drawVignetteLayer(175, 16, 28, 0.14 * _envBlend.blood, 0.44 * _envBlend.blood);
  }

  // 6. Токсичный фильтр при токсичных/кислотных осадках (смешивается с температурным!)
  if (_envBlend.toxic > 0.005) {
    const glow = 0.92 + 0.08 * Math.sin(t * 3.2);
    drawVignetteLayer(42, 205, 86, 0.12 * _envBlend.toxic * glow, 0.38 * _envBlend.toxic * glow);
  }

  // 7. Общая затемняющая виньетка по краям и углам экрана (оттенок смешивается из активных фильтров)
  const wSum =
    _envBlend.cold + _envBlend.superCold * 1.4 + _envBlend.warm +
    _envBlend.burn * 1.4 + _envBlend.blood * 1.3 + _envBlend.toxic * 1.2;
  if (wSum > 0.005) {
    const vr = Math.round((
      8  * _envBlend.cold +
      10 * _envBlend.superCold * 1.4 +
      54 * _envBlend.warm +
      58 * _envBlend.burn * 1.4 +
      46 * _envBlend.blood * 1.3 +
      6  * _envBlend.toxic * 1.2
    ) / wSum);
    const vg = Math.round((
      24 * _envBlend.cold +
      42 * _envBlend.superCold * 1.4 +
      22 * _envBlend.warm +
      10 * _envBlend.burn * 1.4 +
      4  * _envBlend.blood * 1.3 +
      36 * _envBlend.toxic * 1.2
    ) / wSum);
    const vb = Math.round((
      56 * _envBlend.cold +
      76 * _envBlend.superCold * 1.4 +
      6  * _envBlend.warm +
      4  * _envBlend.burn * 1.4 +
      8  * _envBlend.blood * 1.3 +
      14 * _envBlend.toxic * 1.2
    ) / wSum);

    const extremeBoost = Math.max(_envBlend.superCold, _envBlend.burn, _envBlend.blood * 0.85, _envBlend.toxic * 0.75);
    const vigAlpha = clamp(maxAny * 0.46 + extremeBoost * 0.28, 0, 0.74);
    const vigInner = clamp(0.56 - extremeBoost * 0.16, 0.36, 0.56);
    drawVignetteLayer(vr, vg, vb, 0, vigAlpha, vigInner);
  }
}

export function resetLiquidCameraFilter() {
  mediaBlend = 0;
  lastMediumType = null;
  activeMediumType = null;
  lensDrops.length = 0;
  resetEnvCameraFilters();
  if (filterCv) filterCv.style.display = 'none';
  if (scene.fog && S.worldSettings) {
    const airFog = getActiveAirFog();
    scene.fog.color.set(airFog.color);
    scene.fog.density = airFog.density;
  }
}

// Проверяет, находится ли точка КАМЕРЫ строго внутри объема жидкого или газового блока
function getMediumBlockUnderCamera() {
  const cx = camera.position.x;
  const cy = camera.position.y;
  const cz = camera.position.z;

  for (let i = 0; i < S.allBlocks.length; i++) {
    const b = S.allBlocks[i];
    if (!b || b.isDisabled || b._depletedDisabled || b._evaporated) continue;
    const st = b.matterState;
    if (st !== 'liquid' && st !== 'gas') continue;

    // Быстрое отсечение по ограничивающему AABB
    if (
      cx < b.x0 || cx > b.x1 ||
      cy < b.y0 || cy > b.y1 ||
      cz < b.z0 || cz > b.z1
    ) {
      continue;
    }

    // Точная проверка с учётом трёхмерного поворота блока (OBB)
    if (b.isRotated && b.invQuat) {
      _vCamLocal.set(cx - b.m.position.x, cy - b.m.position.y, cz - b.m.position.z);
      _vCamLocal.applyQuaternion(b.invQuat);
      if (
        Math.abs(_vCamLocal.x) <= b.hx &&
        Math.abs(_vCamLocal.y) <= b.hy &&
        Math.abs(_vCamLocal.z) <= b.hz
      ) {
        return b;
      }
    } else {
      return b;
    }
  }
  if (S.worldSettings?.oceanSettings?.enabled) {
    const oceanY = sampleGlobalOceanHeight(cx, cz, S.time || 0);
    if (cy < oceanY) {
      return getGlobalOceanVirtualBlock(cx, cz);
    }
  }
  return null;
}

export function updateLiquidCameraFilter(player, dt = 0.016) {
  if (S.state !== 'play' || !player || S.playerDead) {
    if (mediaBlend > 0 || (envFilterCv && envFilterCv.style.display !== 'none')) resetLiquidCameraFilter();
    return;
  }
  updateEnvCameraFilters(player, dt);

  const cv = ensureFilterCanvas();
  const ctx = filterCtx;

  // Фильтр включается ТОЛЬКО если сама КАМЕРА находится внутри объекта жидкости или газа!
  const camBlock = getMediumBlockUnderCamera();
  const currentType = camBlock ? camBlock.matterState : null;

  if (camBlock) {
    activeMediumType = currentType;
  }

  // Звуковое сопровождение при входе камеры в среду
  if (currentType && currentType !== lastMediumType) {
    if (currentType === 'liquid') {
      sfx.splash();
    } else if (currentType === 'gas') {
      sfx.gas();
    }
  }
  lastMediumType = currentType;

  // Стекающие капли на стекле камеры при выныривании из жидкости
  if (!currentType && lastMediumType === 'liquid') {
    const isLavaOut = currentRgb.r > 170 && currentRgb.b < 100 && currentRgb.r > currentRgb.g * 1.05;
    if (!isLavaOut) {
      spawnLensExitDrops(Math.round(currentRgb.r), Math.round(currentRgb.g), Math.round(currentRgb.b));
    }
  }

  // Проверка разреза поверхности океана (Waterline): камера прямо на границе волны
  let waterlineRatio = -1;
  if (S.worldSettings?.oceanSettings?.enabled && activeMediumType !== 'gas') {
    const oY = sampleGlobalOceanHeight(camera.position.x, camera.position.z, S.time || 0);
    const diffY = oY - camera.position.y;
    if (Math.abs(diffY) < 0.42) {
      waterlineRatio = clamp(0.5 - (diffY / 0.42) * 0.5, 0.06, 0.94);
    }
  }

  // Плавное нарастание / угасание эффекта
  const inMediumNow = Boolean(currentType) || waterlineRatio >= 0;
  const targetBlend = Boolean(currentType) ? 1.0 : (waterlineRatio >= 0 ? 0.85 : 0.0);
  const blendRate = inMediumNow ? 6.5 : 4.2;
  mediaBlend += (targetBlend - mediaBlend) * Math.min(1.0, dt * blendRate);

  if (mediaBlend <= 0.005 && lensDrops.length === 0) {
    cv.style.display = 'none';
    activeMediumType = null;
    if (scene.fog && S.worldSettings) {
      const airFog = getActiveAirFog();
      scene.fog.color.set(airFog.color);
      scene.fog.density = airFog.density;
    }
    return;
  }

  cv.style.display = 'block';

  // Определение цвета среды из блока
  if (camBlock && camBlock.colorHex) {
    targetRgb = hexToRgb(camBlock.colorHex);
  }
  const colorLerpRate = Math.min(1.0, dt * 6.5);
  currentRgb.r += (targetRgb.r - currentRgb.r) * colorLerpRate;
  currentRgb.g += (targetRgb.g - currentRgb.g) * colorLerpRate;
  currentRgb.b += (targetRgb.b - currentRgb.b) * colorLerpRate;

  const r = Math.round(currentRgb.r);
  const g = Math.round(currentRgb.g);
  const b = Math.round(currentRgb.b);

  const isGas = activeMediumType === 'gas';
  const isLava = !isGas && r > 170 && b < 100 && r > g * 1.05;

  const isAcid = !isLava && g > 130 && g > r * 1.25 && g > b * 1.15;
  const isBlood = !isLava && !isAcid && r > 90 && r > g * 1.8 && r > b * 1.7;

  // 1. Трехмерный объемный туман сцены (Scene Fog) под цвет жидкости или газа
  if (scene.fog && S.worldSettings) {
    const airFog = getActiveAirFog();
    _baseFogColTmp.set(airFog.color);
    _medFogColTmp.setRGB(r / 255, g / 255, b / 255);
    scene.fog.color.copy(_baseFogColTmp).lerp(_medFogColTmp, mediaBlend * 0.9);

    const targetFogDens = isGas ? 0.052 : (isLava ? 0.062 : 0.04);
    scene.fog.density =
      airFog.density +
      (targetFogDens - airFog.density) * mediaBlend;
  }

  // 2. Отрисовка экранного фильтра
  const w = Math.max(320, Math.floor(window.innerWidth / 2));
  const h = Math.max(240, Math.floor(window.innerHeight / 2));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }

  ctx.clearRect(0, 0, w, h);
  const t = S.time || performance.now() * 0.001;

  if (isGas) {
    // ==================== РЕЖИМ ГАЗА / ОБЛАКА / ДЫМА ====================
    // А) Рассеянная дымчатая тонировка
    const baseAlpha = 0.22 * mediaBlend;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${baseAlpha})`;
    ctx.fillRect(0, 0, w, h);

    // Б) Мягкая туманная виньетка
    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.22,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.65
    );
    const edgeAlpha = 0.52 * mediaBlend;
    const innerAlpha = 0.06 * mediaBlend;
    grad.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${innerAlpha})`);
    grad.addColorStop(0.65, `rgba(${Math.round(r * 0.9)}, ${Math.round(g * 0.9)}, ${Math.round(b * 0.9)}, ${edgeAlpha * 0.55})`);
    grad.addColorStop(1.0, `rgba(${Math.round(r * 0.7)}, ${Math.round(g * 0.7)}, ${Math.round(b * 0.7)}, ${edgeAlpha})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // В) Дрейфующие горизонтальные слои дымки/пара
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < 3; i++) {
      const yBase = (h * (i + 1)) / 4;
      const waveOffset = t * (0.6 + i * 0.25) + i * 2.2;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 25) {
        const yWave =
          yBase +
          Math.sin(x * 0.012 + waveOffset) * 14 +
          Math.cos(x * 0.02 - t * 0.8) * 8;
        if (x === 0) ctx.moveTo(x, yWave);
        else ctx.lineTo(x, yWave);
      }
      ctx.lineWidth = 22 + i * 8;
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${0.14 * mediaBlend})`;
      ctx.stroke();
    }
    ctx.restore();

    // Г) Стилизованные плывущие круглые облачка / хлопья тумана (Lego/Roblox Cloud Puffs)
    for (let i = 0; i < gasPuffs.length; i++) {
      const p = gasPuffs[i];
      p.x += p.speedX * dt;
      p.y += p.speedY * dt;
      if (p.x > 1.1) {
        p.x = -0.1;
        p.y = Math.random();
      }
      const gx = (p.x + Math.sin(t * p.wobbleSpeed + p.phase) * p.wobbleAmp) * w;
      const gy = p.y * h;
      const gRad = p.size * (0.85 + 0.15 * Math.sin(t * 1.5 + i));
      const gAlpha = p.alpha * mediaBlend;

      ctx.save();
      const pGrad = ctx.createRadialGradient(gx, gy, gRad * 0.1, gx, gy, gRad);
      pGrad.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${gAlpha * 0.85})`);
      pGrad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${gAlpha * 0.45})`);
      pGrad.addColorStop(1.0, `rgba(${r}, ${g}, ${b}, 0.0)`);
      ctx.fillStyle = pGrad;
      ctx.beginPath();
      ctx.arc(gx, gy, gRad, 0, Math.PI * 2);
      ctx.fill();

      // Маленькое стилизованное лего-ядро в центре хлопьев
      ctx.fillStyle = `rgba(255, 255, 255, ${gAlpha * 0.4})`;
      ctx.beginPath();
      ctx.arc(gx, gy, gRad * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

  } else if (mediaBlend > 0.005) {
    // ==================== РЕЖИМ ЖИДКОСТИ (ВОДА / ЛАВА / КИСЛОТА / КРОВЬ) ====================

    ctx.save();
    if (waterlineRatio >= 0) {
      // Волнистый срез воды (Waterline): ниже волны — подводный мир, выше — воздух
      const splitY = h * waterlineRatio;
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(0, splitY);
      for (let x = 0; x <= w; x += 20) {
        const wy = splitY + Math.sin(x * 0.018 + t * 3.8) * 7 + Math.cos(x * 0.035 - t * 2.4) * 3;
        ctx.lineTo(x, wy);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.clip();
    }

    // А) Базовая тонировка
    const baseAlpha = (isLava ? 0.38 : 0.28) * mediaBlend;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${baseAlpha})`;
    ctx.fillRect(0, 0, w, h);

    // Б) Виньетка глубины
    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.2,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.65
    );
    const edgeAlpha = (isLava ? 0.72 : 0.58) * mediaBlend;
    const innerAlpha = (isLava ? 0.12 : 0.08) * mediaBlend;
    grad.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${innerAlpha})`);
    grad.addColorStop(0.65, `rgba(${Math.round(r * 0.85)}, ${Math.round(g * 0.85)}, ${Math.round(b * 0.85)}, ${edgeAlpha * 0.6})`);
    grad.addColorStop(1.0, `rgba(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(b * 0.6)}, ${edgeAlpha})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // В) Стилизованные каустики (Lego Caustic Waves)
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.lineWidth = 3;
    ctx.strokeStyle = isLava
      ? `rgba(255, 230, 140, ${0.22 * mediaBlend})`
      : `rgba(255, 255, 255, ${0.18 * mediaBlend})`;

    for (let i = 0; i < 4; i++) {
      const yBase = (h * (i + 1)) / 5;
      const waveOffset = t * (1.2 + i * 0.3) + i * 1.5;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 20) {
        const yWave =
          yBase +
          Math.sin(x * 0.015 + waveOffset) * 9 +
          Math.cos(x * 0.03 - t * 1.5) * 5;
        if (x === 0) ctx.moveTo(x, yWave);
        else ctx.lineTo(x, yWave);
      }
      ctx.stroke();
    }

    const rippleCount = 3;
    for (let k = 0; k < rippleCount; k++) {
      const rx = (w * (0.25 + k * 0.28) + Math.sin(t * 0.8 + k) * 35);
      const ry = (h * (0.35 + (k % 2) * 0.3) + Math.cos(t * 0.9 + k) * 25);
      const rRadius = 24 + ((t * 18 + k * 35) % 65);
      const rAlpha = (1 - (rRadius - 24) / 65) * 0.16 * mediaBlend;
      ctx.strokeStyle = `rgba(255, 255, 255, ${rAlpha})`;
      ctx.beginPath();
      ctx.arc(rx, ry, rRadius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Г) Всплывающие стилизованные пузырьки
    for (let i = 0; i < bubbles.length; i++) {
      const bObj = bubbles[i];
      bObj.y -= bObj.speed * dt;
      if (bObj.y < -0.05) {
        bObj.y = 1.05;
        bObj.x = Math.random();
      }
      const bx = (bObj.x + Math.sin(t * bObj.wobbleSpeed + bObj.phase) * bObj.wobbleAmp) * w;
      const by = bObj.y * h;
      const bRad = bObj.size * (0.75 + 0.25 * Math.sin(t * 3.0 + i));
      const bAlpha = bObj.alpha * mediaBlend;

      ctx.save();
      if (isLava) {
        ctx.fillStyle = `rgba(255, 200, 70, ${bAlpha * 0.8})`;
        ctx.beginPath();
        ctx.arc(bx, by, bRad * 0.7, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgba(255, 255, 255, ${bAlpha})`;
        ctx.beginPath();
        ctx.arc(bx - bRad * 0.2, by - bRad * 0.2, bRad * 0.25, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = `rgba(255, 255, 255, ${bAlpha * 0.75})`;
        ctx.lineWidth = 1.8;
        ctx.fillStyle = `rgba(255, 255, 255, ${bAlpha * 0.18})`;
        ctx.beginPath();
        ctx.arc(bx, by, bRad, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = `rgba(255, 255, 255, ${bAlpha * 0.9})`;
        ctx.beginPath();
        ctx.arc(bx - bRad * 0.35, by - bRad * 0.35, Math.max(1.2, bRad * 0.25), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Е) Подводные солнечные лучи (God Rays)
    if (!isLava) {
      drawUnderwaterGodRays(ctx, w, h, t, mediaBlend, isAcid, isBlood);
    }

    ctx.restore(); // Снимаем clip Waterline

    // Светлая глянцевая линия мениска вдоль разреза волны (Waterline)
    if (waterlineRatio >= 0) {
      const splitY = h * waterlineRatio;
      ctx.save();
      ctx.beginPath();
      for (let x = 0; x <= w; x += 20) {
        const wy = splitY + Math.sin(x * 0.018 + t * 3.8) * 7 + Math.cos(x * 0.035 - t * 2.4) * 3;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.lineWidth = 5;
      ctx.strokeStyle = `rgba(225, 248, 255, ${(0.72 * mediaBlend).toFixed(3)})`;
      ctx.stroke();
      ctx.restore();
    }
  }

  // Стекающие капли на стекле камеры после выныривания
  if (lensDrops.length > 0) {
    updateAndDrawLensDrops(ctx, w, h, dt);
  }
}
