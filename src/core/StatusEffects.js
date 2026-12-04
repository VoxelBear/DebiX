// src/core/StatusEffects.js
import { S, $, clamp, rnd, showBanner, isPlayerGodModeActive } from './State.js';
import { scene } from './SceneManager.js';
import { emitParticleBurst, spawnCharredDebris } from './ParticleSystem.js';
import { sfx } from './AudioEngine.js';

export const MAX_EFFECT_STACKS = 10;
export const MAX_MINOR_STACKS = 5;
export const MAX_WET_STACKS = 100;
export const MAX_OXYGEN = 100;
export const EFFECT_TYPES = ['poison', 'burn', 'freeze'];
export const MINOR_EFFECT_TYPES = ['nausea', 'warmth', 'chill'];
export const ALL_EFFECT_TYPES = ['poison', 'burn', 'freeze', 'nausea', 'warmth', 'chill'];
export const MAJOR_TO_MINOR = { freeze: 'chill', burn: 'warmth', poison: 'nausea' };
export const MINOR_TO_MAJOR = { chill: 'freeze', warmth: 'burn', nausea: 'poison' };
export const TEMPERATURE_ORDER = ['freezing', 'cold', 'cool', 'normal', 'warm', 'hot', 'hell'];
export const WET_LIQUID_TYPES = ['water', 'blood', 'acid'];

export function normalizeWetLiquidType(t) {
  if (t === 'blood') return 'blood';
  if (t === 'acid' || t === 'toxic' || t === 'poison') return 'acid';
  return 'water';
}

// 7 градаций температуры мира и их влияние на эффекты, источники и пассивную среду
export const WORLD_TEMPERATURE_PROFILES = {
  freezing: {
    id: 'freezing',
    label: '🥶 Очень холодно',
    burnGainMult: 0.45,
    burnDecayMult: 2.3,
    burnDamageMult: 0.6,
    burnSourceMax: 4,
    freezeGainMult: 1.75,
    freezeDecayMult: 0.35,
    freezeSourceMax: 10,
    poisonGainMult: 0.85,
    poisonDecayMult: 1.15,
    poisonDamageMult: 0.9,
    passiveFreezeRate: 0.24, // Пассивное замерзание мира работает ТОЛЬКО при «Очень холодно»
    passiveBurnRate: 0,
    wetDryRate: 0.9,
    baseTempC: -32
  },
  cold: {
    id: 'cold',
    label: '❄️ Холодно',
    burnGainMult: 0.72,
    burnDecayMult: 1.45,
    burnDamageMult: 0.82,
    burnSourceMax: 7,
    freezeGainMult: 1.35,
    freezeDecayMult: 0.65,
    freezeSourceMax: 10,
    poisonGainMult: 0.95,
    poisonDecayMult: 1.05,
    poisonDamageMult: 0.95,
    passiveFreezeRate: 0,    // На «Холодно» мир НЕ замерзает
    passiveBurnRate: 0,
    wetDryRate: 1.6,
    baseTempC: -14
  },
  cool: {
    id: 'cool',
    label: '🌬️ Прохладно',
    burnGainMult: 0.9,
    burnDecayMult: 1.15,
    burnDamageMult: 0.92,
    burnSourceMax: 9,
    freezeGainMult: 1.15,
    freezeDecayMult: 0.85,
    freezeSourceMax: 10,
    poisonGainMult: 1.0,
    poisonDecayMult: 1.0,
    poisonDamageMult: 1.0,
    passiveFreezeRate: 0,
    passiveBurnRate: 0,
    wetDryRate: 2.6,
    baseTempC: 4
  },
  normal: {
    id: 'normal',
    label: '🌤️ Нормально',
    burnGainMult: 1.0,
    burnDecayMult: 1.0,
    burnDamageMult: 1.0,
    burnSourceMax: 10,
    freezeGainMult: 1.0,
    freezeDecayMult: 1.0,
    freezeSourceMax: 10,
    poisonGainMult: 1.0,
    poisonDecayMult: 1.0,
    poisonDamageMult: 1.0,
    passiveFreezeRate: 0,
    passiveBurnRate: 0,
    wetDryRate: 4.0,
    baseTempC: 15
  },
  warm: {
    id: 'warm',
    label: '☀️ Тепло',
    burnGainMult: 1.15,
    burnDecayMult: 0.85,
    burnDamageMult: 1.1,
    burnSourceMax: 10,
    freezeGainMult: 0.82,
    freezeDecayMult: 1.35,
    freezeSourceMax: 8,
    poisonGainMult: 1.05,
    poisonDecayMult: 0.95,
    poisonDamageMult: 1.05,
    passiveFreezeRate: 0,
    passiveBurnRate: 0,
    wetDryRate: 6.5,
    baseTempC: 26
  },
  hot: {
    id: 'hot',
    label: '🔥 Жарко',
    burnGainMult: 1.4,
    burnDecayMult: 0.58,
    burnDamageMult: 1.3,
    burnSourceMax: 10,
    freezeGainMult: 0.45,
    freezeDecayMult: 2.4,
    freezeSourceMax: 4,
    poisonGainMult: 1.12,
    poisonDecayMult: 0.9,
    poisonDamageMult: 1.15,
    passiveFreezeRate: 0,
    passiveBurnRate: 0.04,
    wetDryRate: 11.5,
    baseTempC: 42
  },
  hell: {
    id: 'hell',
    label: '🌋 Ад',
    burnGainMult: 1.85,
    burnDecayMult: 0.25,
    burnDamageMult: 1.65,
    burnSourceMax: 10,
    freezeGainMult: 0.0,
    freezeDecayMult: 12.0,
    freezeSourceMax: 0,
    poisonGainMult: 1.15,
    poisonDecayMult: 0.85,
    poisonDamageMult: 1.2,
    passiveFreezeRate: 0,
    passiveBurnRate: 0.34,
    wetDryRate: 26.0,
    baseTempC: 95
  }
};

// Внешние колбэки для исключения циклических импортов
const _hooks = {
  dealDamage: null,
  updateBlockOBB: null,
  onBlockBurnedOut: null,
  triggerStagger: null,
  evaluateEnclosureAt: null,
  sampleRoofHeightAt: null,
  isSegmentBlockedBySolid: null,
  sampleSurfaceWeatherAt: null
};

export function registerStatusEffectsHooks(hooks = {}) {
  if (typeof hooks.dealDamage === 'function') _hooks.dealDamage = hooks.dealDamage;
  if (typeof hooks.updateBlockOBB === 'function') _hooks.updateBlockOBB = hooks.updateBlockOBB;
  if (typeof hooks.onBlockBurnedOut === 'function') _hooks.onBlockBurnedOut = hooks.onBlockBurnedOut;
  if (typeof hooks.triggerStagger === 'function') _hooks.triggerStagger = hooks.triggerStagger;
  if (typeof hooks.evaluateEnclosureAt === 'function') _hooks.evaluateEnclosureAt = hooks.evaluateEnclosureAt;
  if (typeof hooks.sampleRoofHeightAt === 'function') _hooks.sampleRoofHeightAt = hooks.sampleRoofHeightAt;
  if (typeof hooks.isSegmentBlockedBySolid === 'function') _hooks.isSegmentBlockedBySolid = hooks.isSegmentBlockedBySolid;
  if (typeof hooks.sampleSurfaceWeatherAt === 'function') _hooks.sampleSurfaceWeatherAt = hooks.sampleSurfaceWeatherAt;
}

export function dealExternalStatusDamage(target, dmg, opts = {}) {
  if (!_hooks.dealDamage || !target || dmg <= 0) return;
  _hooks.dealDamage(target, Math.max(1, Math.round(dmg)), null, 0, Object.assign({ skipAutoRagdoll: true }, opts));
}

export function triggerExternalStagger(target, dirX = 0, dirZ = 0, strength = 0.7) {
  if (target && _hooks.triggerStagger) {
    _hooks.triggerStagger(target, dirX, dirZ, strength);
  }
}

export function getBaseWorldTemperatureKey() {
  const key = S.worldSettings?.worldTemperature || 'normal';
  return WORLD_TEMPERATURE_PROFILES[key] ? key : 'normal';
}

export function getEffectiveWorldTemperatureKey() {
  const baseKey = getBaseWorldTemperatureKey();
  const baseIdx = TEMPERATURE_ORDER.indexOf(baseKey);
  const offset = Number(S.weatherRuntime?.tempOffset) || 0;
  let effIdx = clamp(Math.round(baseIdx + offset), 0, TEMPERATURE_ORDER.length - 1);
  // Охлаждение осадками не может опустить не-ледяной мир до «Очень холодно» (freezing)
  if (baseKey !== 'freezing' && effIdx === 0) effIdx = 1;
  return TEMPERATURE_ORDER[effIdx] || 'normal';
}

export function getWorldTemperatureProfile() {
  const key = getEffectiveWorldTemperatureKey();
  return WORLD_TEMPERATURE_PROFILES[key] || WORLD_TEMPERATURE_PROFILES.normal;
}

export function createDefaultStatusEffectsState() {
  return {
    poison: { stacks: 0, timer: 0, tickTimer: 0 },
    burn:   { stacks: 0, timer: 0, tickTimer: 0 },
    freeze: { stacks: 0, timer: 0 },
    nausea: { stacks: 0, progress: 0, timer: 0 },
    warmth: { stacks: 0, progress: 0, timer: 0 },
    chill:  { stacks: 0, progress: 0, timer: 0 },
    cough:  { timer: 0, fitTimer: 0, burstTimer: 0, intensity: 0 },
    wet:    { stacks: 0, timer: 0, liquidType: 'water', tickTimer: 0 }
  };
}

export function ensureStatusEffects(target) {
  if (!target) return null;
  if (!target.statusEffects || typeof target.statusEffects !== 'object') {
    target.statusEffects = createDefaultStatusEffectsState();
  } else {
    for (const k of EFFECT_TYPES) {
      if (!target.statusEffects[k]) {
        target.statusEffects[k] = k === 'freeze'
          ? { stacks: 0, timer: 0 }
          : { stacks: 0, timer: 0, tickTimer: 0 };
      }
    }
    for (const m of MINOR_EFFECT_TYPES) {
      if (!target.statusEffects[m]) {
        target.statusEffects[m] = { stacks: 0, progress: 0, timer: 0 };
      } else if (target.statusEffects[m].progress === undefined) {
        target.statusEffects[m].progress = 0;
      }
    }
    if (!target.statusEffects.wet) {
      target.statusEffects.wet = { stacks: 0, timer: 0, liquidType: 'water', tickTimer: 0 };
    }
    if (!target.statusEffects.cough) {
      target.statusEffects.cough = { timer: 0, fitTimer: 0, burstTimer: 0, intensity: 0 };
    }
  }
  return target.statusEffects;
}

// Фоновая реакция кашля от вулканического пепла (без HUD и без штрафов статов)
export function applyCough(target, duration = 4.2, intensity = 1.0) {
  if (!target || !isLivingTarget(target)) return false;
  if (target.isDisabled || target._depletedDisabled || target._deadCooldown > 0 || target._permanentlyDead) return false;
  if (target.isP && S.playerDead) return false;
  if (isEntityFrozen(target)) return false;

  const se = ensureStatusEffects(target);
  const wasActive = se.cough.timer > 0;
  se.cough.timer = Math.max(se.cough.timer || 0, clamp(Number(duration) || 4.2, 1.0, 15.0));
  se.cough.intensity = clamp(Math.max(se.cough.intensity || 0, Number(intensity) || 1.0), 0.35, 1.5);
  if (!wasActive && se.cough.burstTimer <= 0) {
    se.cough.fitTimer = rnd(0.15, 0.55);
  }
  return true;
}

/* ---------- ГЛОБАЛЬНАЯ И ЛОКАЛЬНАЯ ТЕМПЕРАТУРА В °C (-270 .. 270+) ---------- */

const _COLD_CURVE_ANCHORS = [
  [10, 60], // -10°C -> 60 сек за 1-й стак
  [20, 30], // -20°C -> 30 сек
  [30, 15], // -30°C -> 15 сек
  [40, 5],  // -40°C -> 5 сек
  [50, 1]   // -50°C -> 1 сек
];

const _HEAT_CURVE_ANCHORS = [
  [20, 60], // +20°C -> 60 сек за 1-й стак
  [30, 30], // +30°C -> 30 сек
  [40, 15], // +40°C -> 15 сек
  [50, 5],  // +50°C -> 5 сек
  [60, 1]   // +60°C -> 1 сек
];

function interpFirstStackDurationSec(severity, anchors) {
  if (severity < anchors[0][0]) return Infinity;
  for (let i = 0; i < anchors.length - 1; i++) {
    const x0 = anchors[i][0];
    const t0 = anchors[i][1];
    const x1 = anchors[i + 1][0];
    const t1 = anchors[i + 1][1];
    if (severity <= x1) {
      const f = (severity - x0) / (x1 - x0);
      return t0 * Math.pow(t1 / t0, f);
    }
  }
  const lastX = anchors[anchors.length - 1][0];
  const lastT = anchors[anchors.length - 1][1];
  const extra = clamp((severity - lastX) / 220, 0, 1);
  return lastT * (1 - extra * 0.5);
}

export function getColdFirstStackSec(tempC) {
  if (tempC > -10) return Infinity;
  return interpFirstStackDurationSec(-tempC, _COLD_CURVE_ANCHORS);
}

export function getHeatFirstStackSec(tempC) {
  if (tempC < 20) return Infinity;
  return interpFirstStackDurationSec(tempC, _HEAT_CURVE_ANCHORS);
}

export function formatTempC(tempC) {
  const v = Number(tempC) || 0;
  if (v >= 270) return '270+°C';
  if (v <= -270) return '-270°C';
  let r = Math.round(v * 10) / 10;
  if (Object.is(r, -0)) r = 0;
  return `${r}°C`;
}

export function getWeatherPrecipTempShiftC() {
  const wr = S.weatherRuntime;
  const ws = S.worldSettings?.weatherSettings;
  const sub = wr?.substance || 'none';
  if (sub === 'none') return 0;
  const intensity = clamp(Number(ws?.intensity) ?? 0.75, 0.1, 1.0);
  const phase = wr?.phase || 'none';

  let shift = 0;
  if (sub === 'water') {
    if (phase === 'snow' || phase === 'hail') shift = -11 * intensity;
    else if (phase === 'warm_rain' || phase === 'steam') shift = -2.5 * intensity;
    else if (phase === 'evaporate') shift = 0;
    else shift = -6.5 * intensity;
  } else if (sub === 'blood') {
    if (phase === 'blood_snow' || phase === 'blood_hail') shift = -8.5 * intensity;
    else shift = -4.0 * intensity;
  } else if (sub === 'acid') {
    if (phase === 'acid_mist') shift = 3.5 * intensity;
    else if (phase === 'acid_snow' || phase === 'acid_hail') shift = -8.0 * intensity;
    else shift = -4.5 * intensity;
  } else if (sub === 'lava') {
    if (phase === 'obsidian_hail') shift = -4.0 * intensity;
    else if (phase === 'ash') shift = 11.0 * intensity;
    else shift = 34.0 * intensity;
  }

  if (ws?.affectTemperature !== false) {
    shift += (Number(wr?.tempOffset) || 0) * 12.0;
  }
  return shift;
}

export function computeGlobalTempC() {
  const baseKey = getBaseWorldTemperatureKey();
  const baseProf = WORLD_TEMPERATURE_PROFILES[baseKey] || WORLD_TEMPERATURE_PROFILES.normal;
  const baseC = baseProf.baseTempC ?? 15;
  const precipShift = getWeatherPrecipTempShiftC();
  let res = baseC + precipShift;
  // Защита: охлаждение осадками не опускает не-ледяной мир ниже -22°C
  if (baseKey !== 'freezing' && res < -22) res = -22;
  return Math.max(-270, res);
}

const _vLightProbe = new THREE.Vector3();

function itemHasRealLight(item) {
  if (!item) return null;
  if (
    item.useType === 'torch' &&
    item.lightData &&
    !item.lightData.realLight &&
    !item.lightData.pseudoLight &&
    !item.lightData.enabled
  ) {
    return null;
  }
  if (item.lightData && (item.lightData.realLight || item.lightData.enabled)) {
    return {
      intensity: clamp(Number(item.lightData.intensity) || 1.6, 0.2, 5.0),
      distance: clamp(Number(item.lightData.distance) || 14, 3, 40)
    };
  }
  if (Array.isArray(item.parts)) {
    for (let i = 0; i < item.parts.length; i++) {
      const pt = item.parts[i];
      if (pt && pt.realLight) {
        return {
          intensity: clamp(Number(pt.lightIntensity) || 1.4, 0.2, 5.0),
          distance: clamp(Number(pt.lightDistance) || 12, 3, 40)
        };
      }
    }
  }
  return null;
}

/* ---------- НАСТРАИВАЕМЫЕ ИСТОЧНИКИ ТЕМПЕРАТУРЫ (МАКС. В ЦЕНТРЕ + РАДИУС ДЕЙСТВИЯ) ---------- */

export function getDefaultThermalSpecForTarget(obj) {
  if (!obj) return { enabled: false, tempC: 15, radius: 8, isPureLight: false };
  const kind = getTargetKind(obj);
  const src = obj.effectSource || obj.item?.effectSource || 'none';
  if (src === 'burn') {
    return { enabled: true, tempC: kind === 'block' ? 115 : 80, radius: kind === 'block' ? 12 : 7, isPureLight: false };
  }
  if (src === 'freeze') {
    return { enabled: true, tempC: kind === 'block' ? -50 : -35, radius: kind === 'block' ? 10 : 6, isPureLight: false };
  }
  if (kind === 'block' && obj.matterState === 'liquid') {
    if (obj.liquidTemp === 'hot') return { enabled: true, tempC: 125, radius: 13, isPureLight: false };
    if (obj.liquidTemp === 'cold') return { enabled: true, tempC: -18, radius: 9, isPureLight: false };
  }
  // Только НАСТОЯЩИЙ свет (PointLight / realLight)
  if (
    kind === 'block' &&
    obj.lightData?.mode === 'point' &&
    (!obj.components || (obj.components.geometry?.enabled && obj.components.visual?.enabled))
  ) {
    const lInt = clamp(Number(obj.lightData.intensity) || 1.4, 0.2, 5.0);
    const lDist = clamp(Number(obj.lightData.distance) || 14, 3, 40);
    return { enabled: true, tempC: Math.round(24 + lInt * 10), radius: Math.min(18, Math.round(lDist * 0.85)), isPureLight: true };
  }
  const it = obj.item || (kind === 'item' ? obj : null);
  if (it) {
    const rl = itemHasRealLight(it);
    if (rl) return { enabled: true, tempC: Math.round(25 + rl.intensity * 9), radius: Math.min(12, Math.round(rl.distance * 0.65)), isPureLight: true };
  }
  // Вторичное горение или заморозка на объекте
  const bSt = obj.statusEffects?.burn?.stacks || 0;
  const fSt = obj.statusEffects?.freeze?.stacks || 0;
  if (bSt > 0) return { enabled: true, tempC: Math.round(45 + bSt * 13), radius: clamp(5 + bSt * 0.8, 5, 13), isPureLight: false };
  if (fSt > 0 || obj._frozenFromLiquid) {
    const fe = Math.max(fSt, obj._frozenFromLiquid ? 3 : 0);
    return { enabled: true, tempC: Math.round(-(12 + fe * 6)), radius: clamp(4.5 + fe * 0.6, 4.5, 11), isPureLight: false };
  }
  return { enabled: false, tempC: 15, radius: 8, isPureLight: false };
}

export function resolveThermalSourceSpec(obj) {
  if (!obj) return null;
  const srcObj = obj.item || obj;
  const def = getDefaultThermalSpecForTarget(obj);
  const customOn = Boolean(obj.tempSourceEnabled || srcObj.tempSourceEnabled);
  if (!customOn && !def.enabled) return null;

  const rawT = (obj.tempSourceTempC !== null && obj.tempSourceTempC !== undefined && obj.tempSourceTempC !== '')
    ? obj.tempSourceTempC
    : ((srcObj.tempSourceTempC !== null && srcObj.tempSourceTempC !== undefined && srcObj.tempSourceTempC !== '')
      ? srcObj.tempSourceTempC
      : null);
  const rawR = (obj.tempSourceRadius !== null && obj.tempSourceRadius !== undefined && obj.tempSourceRadius !== '')
    ? obj.tempSourceRadius
    : ((srcObj.tempSourceRadius !== null && srcObj.tempSourceRadius !== undefined && srcObj.tempSourceRadius !== '')
      ? srcObj.tempSourceRadius
      : null);

  return {
    enabled: true,
    tempC: rawT !== null ? clamp(Number(rawT), -270, 270) : def.tempC,
    radius: rawR !== null ? clamp(Number(rawR), 1, 80) : def.radius,
    isPureLight: !customOn && def.isPureLight && rawT === null
  };
}

// Единый кэшируемый список всех активных температурных источников мира (обновляется раз в 0.25с)
const _activeThermalSources = [];
let _thermalSourcesTimer = 0;

export function getActiveThermalSources() {
  return _activeThermalSources;
}

function rebuildActiveThermalSources() {
  _activeThermalSources.length = 0;

  const blocks = S.allBlocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.isDisabled || b._depletedDisabled || !b.m) continue;
    const spec = resolveThermalSourceSpec(b);
    if (!spec) continue;
    const bx = b.m.position.x;
    const by = b.m.position.y;
    const bz = b.m.position.z;
    const hasBounds = b.x0 > -90000;
    _activeThermalSources.push({
      kind: 'block',
      ref: b,
      x: bx,
      y: by,
      z: bz,
      x0: hasBounds ? b.x0 : bx - (b.w || 1) * 0.5,
      x1: hasBounds ? b.x1 : bx + (b.w || 1) * 0.5,
      y0: hasBounds ? b.y0 : by - (b.h || 1) * 0.5,
      y1: hasBounds ? b.y1 : by + (b.h || 1) * 0.5,
      z0: hasBounds ? b.z0 : bz - (b.d || 1) * 0.5,
      z1: hasBounds ? b.z1 : bz + (b.d || 1) * 0.5,
      tempC: spec.tempC,
      radius: spec.radius,
      isPureLight: spec.isPureLight
    });
  }

  for (let i = 0; i < S.worldItems.length; i++) {
    const wi = S.worldItems[i];
    if (!wi || wi.isDisabled) continue;
    const spec = resolveThermalSourceSpec(wi);
    if (!spec) continue;
    _activeThermalSources.push({
      kind: 'world_item',
      ref: wi,
      x: wi.x,
      y: wi.y + 0.5,
      z: wi.z,
      x0: wi.x, x1: wi.x, y0: wi.y + 0.5, y1: wi.y + 0.5, z0: wi.z, z1: wi.z,
      tempC: spec.tempC,
      radius: spec.radius,
      isPureLight: spec.isPureLight
    });
  }

  for (let i = 0; i < S.customNPCs.length; i++) {
    const npc = S.customNPCs[i];
    if (!npc || npc.isDisabled || npc._deadCooldown > 0 || npc._permanentlyDead) continue;
    const spec = resolveThermalSourceSpec(npc);
    if (spec) {
      _activeThermalSources.push({
        kind: 'living',
        ref: npc,
        x: npc.x,
        y: npc.y + 1.2,
        z: npc.z,
        x0: npc.x, x1: npc.x, y0: npc.y + 1.2, y1: npc.y + 1.2, z0: npc.z, z1: npc.z,
        tempC: spec.tempC,
        radius: spec.radius,
        isPureLight: spec.isPureLight
      });
    }
    if (npc.equippedItem) {
      const itSpec = resolveThermalSourceSpec(npc.equippedItem);
      if (itSpec) {
        _activeThermalSources.push({
          kind: 'item',
          ref: npc,
          x: npc.x,
          y: npc.y + 1.35,
          z: npc.z,
          x0: npc.x, x1: npc.x, y0: npc.y + 1.35, y1: npc.y + 1.35, z0: npc.z, z1: npc.z,
          tempC: itSpec.tempC,
          radius: itSpec.radius,
          isPureLight: itSpec.isPureLight
        });
      }
    }
  }

  if (S.player && !S.playerDead) {
    const pSpec = resolveThermalSourceSpec(S.player);
    if (pSpec) {
      _activeThermalSources.push({
        kind: 'living',
        ref: S.player,
        x: S.player.x,
        y: S.player.y + 1.2,
        z: S.player.z,
        x0: S.player.x, x1: S.player.x, y0: S.player.y + 1.2, y1: S.player.y + 1.2, z0: S.player.z, z1: S.player.z,
        tempC: pSpec.tempC,
        radius: pSpec.radius,
        isPureLight: pSpec.isPureLight
      });
    }
    const held = Array.isArray(S.player.inventory) ? S.player.inventory[S.activeSlot] : null;
    const hSpec = held ? resolveThermalSourceSpec(held) : null;
    if (hSpec) {
      _activeThermalSources.push({
        kind: 'item',
        ref: S.player,
        x: S.player.x,
        y: S.player.y + 1.4,
        z: S.player.z,
        x0: S.player.x, x1: S.player.x, y0: S.player.y + 1.4, y1: S.player.y + 1.4, z0: S.player.z, z1: S.player.z,
        tempC: hSpec.tempC,
        radius: hSpec.radius,
        isPureLight: hSpec.isPureLight
      });
    }
  }
}

/**
 * Вычисляет результирующую температуру в точке (px, py, pz) с учётом всех активных источников:
 * в центре источника (d=0) температура стремится к его tempC, на границе radius воздействие сходит к 0.
 */
export function sampleThermalSourcesAt(px, py, pz, baseAmbientC, opts = null) {
  const roomAmp = opts?.roomAmp || 1.0;
  const checkWalls = Boolean(opts?.checkWalls && _hooks.isSegmentBlockedBySolid);
  const excludeRef = opts?.excludeRef || null;

  let maxHeat = 0;
  let sumHeat = 0;
  let maxCool = 0;
  let sumCool = 0;
  let maxLightHeat = 0;

  for (let i = 0; i < _activeThermalSources.length; i++) {
    const src = _activeThermalSources[i];
    if (excludeRef && src.ref === excludeRef) continue;
    const rad = src.radius;
    const cx = clamp(px, src.x0, src.x1);
    const cy = clamp(py, src.y0, src.y1);
    const cz = clamp(pz, src.z0, src.z1);
    const dx = cx - px;
    const dy = cy - py;
    const dz = cz - pz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq >= rad * rad) continue;

    const d = Math.sqrt(dSq);
    if (checkWalls && d > 1.8) {
      if (_hooks.isSegmentBlockedBySolid(px, py, pz, cx, cy, cz, src.kind === 'block' ? src.ref : null)) {
        continue;
      }
    }

    // В центре falloff = 1.0 (макс. значение), на краю радиуса falloff -> 0.0
    const rawFalloff = Math.pow(1 - d / rad, 1.45);
    const effFalloff = Math.min(1.0, rawFalloff * roomAmp);
    const delta = src.tempC - baseAmbientC;

    if (delta > 0) {
      const contrib = delta * effFalloff;
      if (src.isPureLight) {
        if (contrib > maxLightHeat) maxLightHeat = contrib;
      } else {
        sumHeat += contrib;
        if (contrib > maxHeat) maxHeat = contrib;
      }
    } else if (delta < 0) {
      const contrib = -delta * effFalloff;
      sumCool += contrib;
      if (contrib > maxCool) maxCool = contrib;
    }
  }

  const combinedHeat = maxHeat + (sumHeat - maxHeat) * 0.3 + Math.min(24, maxLightHeat);
  const combinedCool = maxCool + (sumCool - maxCool) * 0.3;
  return Math.max(-270, baseAmbientC + combinedHeat - combinedCool);
}

// Температура жидкости, в которую погружена сущность
export function getLiquidBlockTempC(liqBlock, globalTempC = 15) {
  if (!liqBlock) return globalTempC;
  if (liqBlock.tempSourceTempC !== null && liqBlock.tempSourceTempC !== undefined && liqBlock.tempSourceTempC !== '') {
    return clamp(Number(liqBlock.tempSourceTempC), -270, 270);
  }
  const lt = liqBlock.liquidTemp || 'neutral';
  if (lt === 'hot' || liqBlock.effectSource === 'burn') return 120;
  if (lt === 'cold' || liqBlock.effectSource === 'freeze') return -22;
  // Обычная вода всегда прохладнее воздуха (ускоряет охлаждение и замерзание)
  return clamp(globalTempC - 14, -18, 12);
}

let _playerShelterCache = { exposedToSky: true, roofed: false, enclosed: false, enclosureFactor: 0, shelterType: 'open' };
let _playerShelterTimer = 0;
let _playerLocalTempTimer = 0;
let _playerTargetLocalTempC = 15;

// Точный расчёт локальной температуры в радиусе игрока (крыша, комнаты, стены, настроенные источники, вода)
function computeAccurateLocalTempCForPlayer(player, globalTempC) {
  const px = player.x || 0;
  const py = player.y || 0;
  const pz = player.z || 0;
  const eyeY = py + 1.25;

  const sh = _playerShelterCache;
  const encl = sh.enclosureFactor || 0;

  let ambient = globalTempC;
  if (sh.roofed) {
    const pShift = getWeatherPrecipTempShiftC();
    ambient -= pShift * clamp(0.55 + encl * 0.42, 0.55, 0.96);
    const insulateFactor = sh.enclosed ? (0.38 + encl * 0.24) : 0.12;
    ambient += (16 - ambient) * insulateFactor;
  }

  const roomAmp = sh.enclosed ? (1.0 + encl * 0.35) : 1.0;
  let localC = sampleThermalSourcesAt(px, eyeY, pz, ambient, {
    roomAmp,
    checkWalls: true,
    excludeRef: null
  });

  // Поверхностные осадки под ногами (лавовые лужи / сугробы / лёд)
  if (_hooks.sampleSurfaceWeatherAt) {
    const surf = _hooks.sampleSurfaceWeatherAt(px, py, pz);
    if (surf) {
      if (surf.hasLavaPuddle) localC = Math.max(localC, localC + 36);
      else if (surf.onFrozenPuddle) localC -= 9;
      else if (surf.snowDepth > 0.06 && surf.solidType === 'snow') localC -= 5.5;
    }
  }

  // Погружение в жидкость доминирует над воздухом (высокая теплопроводность воды/лавы)
  if (player.inLiquid && player.currentLiquidBlock) {
    const liqC = getLiquidBlockTempC(player.currentLiquidBlock, globalTempC);
    localC = localC * 0.18 + liqC * 0.82;
  }

  return Math.max(-270, localC);
}

// Облегчённый расчёт локальной температуры для NPC (без рейкаста стен)
function computeSimpleLocalTempCForNpc(npc, globalTempC) {
  let ambient = globalTempC;
  const nx = npc.x || 0;
  const ny = npc.y || 0;
  const nz = npc.z || 0;

  if (_hooks.sampleRoofHeightAt) {
    const roofY = _hooks.sampleRoofHeightAt(nx, nz);
    if (roofY > ny + 1.5) {
      ambient -= getWeatherPrecipTempShiftC() * 0.6;
      ambient += (16 - ambient) * 0.18;
    }
  }

  let loc = sampleThermalSourcesAt(nx, ny + 1.2, nz, ambient, {
    roomAmp: 1.0,
    checkWalls: false,
    excludeRef: npc
  });

  if (npc.inLiquid && npc.currentLiquidBlock) {
    const liqC = getLiquidBlockTempC(npc.currentLiquidBlock, globalTempC);
    loc = loc * 0.22 + liqC * 0.78;
  }
  return Math.max(-270, loc);
}

export function getMinorEffectStacks(target, type) {
  if (!target || !MINOR_EFFECT_TYPES.includes(type)) return 0;
  return clamp(Math.floor(target.statusEffects?.[type]?.stacks || 0), 0, MAX_MINOR_STACKS);
}

/* ---------- БАФЫ И ДЕБАФЫ МЛАДШИХ И СТАРШИХ ЭФФЕКТОВ ---------- */

export function getWetness(target) {
  return clamp(Number(target?.statusEffects?.wet?.stacks) || 0, 0, MAX_WET_STACKS);
}

export function getWetnessLiquidType(target) {
  return normalizeWetLiquidType(target?.statusEffects?.wet?.liquidType);
}

export function isEntityWet(target) {
  return getWetness(target) >= 5;
}

export function isEntitySoaked(target) {
  return getWetness(target) > 50;
}

// Штраф «Промокшего» — утяжеление и повышенный расход стамины
export function getWetWeightMultiplier(target) {
  const w = getWetness(target);
  if (w > 50) return 1.14;
  if (w >= 15) return 1.04;
  return 1.0;
}

export function getWetStaminaDrainMultiplier(target) {
  return isEntitySoaked(target) ? 1.22 : 1.0;
}

export function applyWetness(target, amount = 8, liquidType = 'water', opts = {}) {
  if (!target || amount <= 0 || !isLivingTarget(target)) return false;
  if (target.isDisabled || target._depletedDisabled || target._deadCooldown > 0 || target._permanentlyDead) return false;
  if (target.isP && S.playerDead) return false;

  const se = ensureStatusEffects(target);
  const safeType = normalizeWetLiquidType(liquidType);

  if (target.effectSource === 'burn') {
    if (Math.random() < 0.25) spawnSteamBurst(target);
    return false;
  }

  let add = amount;
  if (se.burn.stacks > 0) {
    se.burn.timer -= add * 0.28;
    if (se.burn.timer <= 0) {
      se.burn.stacks = Math.max(0, se.burn.stacks - 1);
      se.burn.timer = se.burn.stacks > 0 ? getStackDuration('burn', se.burn.stacks) : 0;
      spawnSteamBurst(target);
    }
    add *= 0.55;
  }

  const prevType = normalizeWetLiquidType(se.wet.liquidType);
  if (safeType === 'water') {
    if (opts.rinse || amount >= 9 || se.wet.stacks < 6) {
      se.wet.liquidType = 'water';
    }
  } else {
    const prio = { water: 0, blood: 1, acid: 2 };
    if (se.wet.stacks < 6 || (prio[safeType] ?? 1) >= (prio[prevType] ?? 0)) {
      se.wet.liquidType = safeType;
    }
  }

  se.wet.stacks = clamp((se.wet.stacks || 0) + add, 0, MAX_WET_STACKS);
  se.wet.timer = Math.max(se.wet.timer || 0, 1.4);
  return true;
}

export function getTargetKind(target) {
  if (!target) return 'unknown';
  if (target.isP || target.isCustomNPC || target.isRemotePlayer || target.rig) return 'living';
  if (target.m && target.id && String(target.id).startsWith('blk_')) return 'block';
  if (target.group && target.item) return 'world_item';
  if (target.useType !== undefined || target.holdMode !== undefined) return 'item';
  return 'unknown';
}

export function isLivingTarget(target) {
  return getTargetKind(target) === 'living';
}

export function isTargetFlammable(target) {
  if (!target) return false;
  if (isLivingTarget(target)) return true;
  if (target.effectSource === 'burn') return true;
  if (getTargetKind(target) === 'world_item') {
    return Boolean(target.isFlammable || target.item?.isFlammable || target.item?.effectSource === 'burn');
  }
  return Boolean(target.isFlammable);
}

export function doesTargetTakeFireDamage(target) {
  if (!target) return false;
  if (target.effectSource === 'burn') return false; // Источник огня не получает урон от собственного горения
  if (isLivingTarget(target)) return true;
  if (getTargetKind(target) === 'world_item') {
    return Boolean(target.takesFireDamage || target.item?.takesFireDamage);
  }
  return Boolean(target.takesFireDamage);
}

export function getEffectStacks(target, type) {
  if (!target) return 0;
  const src = target.effectSource || (target.item?.effectSource);
  let srcStacks = 0;
  if (src === type) {
    const prof = getWorldTemperatureProfile();
    srcStacks = type === 'burn' ? prof.burnSourceMax : (type === 'freeze' ? prof.freezeSourceMax : MAX_EFFECT_STACKS);
  }
  const st = target.statusEffects?.[type]?.stacks || 0;
  const itemSt = target.item?.statusEffects?.[type]?.stacks || 0;
  return Math.max(srcStacks, st, itemSt);
}

export function isEntityFrozen(ent) {
  if (!ent) return false;
  return getEffectStacks(ent, 'freeze') > 0;
}

export function isItemFrozen(item) {
  if (!item) return false;
  return getEffectStacks(item, 'freeze') > 0;
}

export function isBlockSlippery(box) {
  if (!box) return false;
  return getEffectStacks(box, 'freeze') > 0 || Boolean(box._frozenFromLiquid);
}

/* ---------- БАФЫ И ДЕБАФЫ МЛАДШИХ И СТАРШИХ ЭФФЕКТОВ ---------- */

export function getStatusMoveSpeedMultiplier(target) {
  if (!target) return 1.0;
  let m = 1.0;
  if (isEntitySoaked(target)) m *= 0.92;
  const chill = getMinorEffectStacks(target, 'chill');
  const warmth = getMinorEffectStacks(target, 'warmth');
  const nausea = getMinorEffectStacks(target, 'nausea');
  if (chill > 0) m *= (1.0 - chill * 0.025);
  if (warmth > 0) m *= (1.0 - warmth * 0.02);
  if (nausea > 0) m *= (1.0 - nausea * 0.03);
  return clamp(m, 0.55, 1.0);
}

export function getStatusJumpMultiplier(target) {
  if (!target) return 1.0;
  let m = 1.0;
  const chill = getMinorEffectStacks(target, 'chill');
  const nausea = getMinorEffectStacks(target, 'nausea');
  if (chill > 0) m *= (1.0 - chill * 0.018);
  if (nausea > 0) m *= (1.0 - nausea * 0.025);
  return clamp(m, 0.65, 1.0);
}

export function getStatusStaminaDrainMultiplier(target) {
  if (!target) return 1.0;
  let m = isEntitySoaked(target) ? 1.22 : 1.0;
  const warmth = getMinorEffectStacks(target, 'warmth');
  const nausea = getMinorEffectStacks(target, 'nausea');
  if (warmth > 0) m *= (1.0 + warmth * 0.045);
  if (nausea > 0) m *= (1.0 + nausea * 0.04);
  return m;
}

export function getStatusDamageDealtMultiplier(target) {
  if (!target) return 1.0;
  const nausea = getMinorEffectStacks(target, 'nausea');
  return nausea > 0 ? clamp(1.0 - nausea * 0.03, 0.75, 1.0) : 1.0;
}

export function getStatusIncomingDamageMultiplier(target, damageSource = null) {
  if (!target) return 1.0;
  let m = 1.0;
  const chill = getMinorEffectStacks(target, 'chill');
  const freeze = getEffectStacks(target, 'freeze');
  const warmth = getMinorEffectStacks(target, 'warmth');
  const burn = getEffectStacks(target, 'burn');
  const nausea = getMinorEffectStacks(target, 'nausea');

  if (damageSource === 'burn' || damageSource === 'fire' || damageSource === 'heat') {
    // Холод/заморозка дают защиту от огненного; тепло/горение — уязвимость
    if (chill > 0) m *= (1.0 - chill * 0.05);
    if (freeze > 0) m *= (1.0 - Math.min(0.4, freeze * 0.04));
    if (warmth > 0) m *= (1.0 + warmth * 0.05);
    if (burn > 0) m *= (1.0 + Math.min(0.3, burn * 0.03));
  } else if (damageSource === 'freeze' || damageSource === 'cold') {
    // Тепло/горение дают защиту от холодного; холод/заморозка — уязвимость
    if (warmth > 0) m *= (1.0 - warmth * 0.05);
    if (burn > 0) m *= (1.0 - Math.min(0.4, burn * 0.04));
    if (chill > 0) m *= (1.0 + chill * 0.05);
    if (freeze > 0) m *= (1.0 + Math.min(0.3, freeze * 0.03));
  }
  if (nausea > 0) {
    // Тошнота даёт небольшой общий дебаф ко всему
    m *= (1.0 + nausea * 0.025);
  }
  return clamp(m, 0.35, 1.75);
}

export function clearTargetStatusEffects(target) {
  if (!target) return;
  const se = ensureStatusEffects(target);
  se.poison.stacks = 0; se.poison.timer = 0; se.poison.tickTimer = 0;
  se.burn.stacks = 0;   se.burn.timer = 0;   se.burn.tickTimer = 0;
  se.freeze.stacks = 0; se.freeze.timer = 0;
  se.nausea.stacks = 0; se.nausea.progress = 0; se.nausea.timer = 0;
  se.warmth.stacks = 0; se.warmth.progress = 0; se.warmth.timer = 0;
  se.chill.stacks = 0;  se.chill.progress = 0;  se.chill.timer = 0;
  se.cough.timer = 0;   se.cough.fitTimer = 0;  se.cough.burstTimer = 0; se.cough.intensity = 0;
  se.wet.stacks = 0;    se.wet.timer = 0;       se.wet.liquidType = 'water'; se.wet.tickTimer = 0;
  target.oxygen = MAX_OXYGEN;
  target._drownTickTimer = 0;
  target._drownBubCd = 0;
  target._seRapidQueue = null;
  target._charred = false;
  target._charredSmokeTimer = 0;
  target._iceHitCount = 0;
  target._iceHitShake = 0;
  if (target._frozenFromLiquid) {
    thawLiquidBlock(target);
  }
  restoreStatusTint(target);
}

function getTargetWorldCenter(target, outVec) {
  const kind = getTargetKind(target);
  if (kind === 'living') {
    return outVec.set(target.x || 0, (target.y || 0) + (target.colliderHeight || 2.5) * 0.5, target.z || 0);
  }
  if (kind === 'block' && target.m) {
    return outVec.copy(target.m.position);
  }
  if (kind === 'world_item') {
    return outVec.set(target.x || 0, (target.y || 0) + 0.5, target.z || 0);
  }
  return outVec.set(0, -9999, 0);
}

const _vFxPos = new THREE.Vector3();

export function spawnSteamBurst(target) {
  getTargetWorldCenter(target, _vFxPos);
  if (_vFxPos.y < -5000) return;
  emitParticleBurst(_vFxPos.x, _vFxPos.y, _vFxPos.z, 7, {
    preset: 'smoke',
    color: '#e2f1ff',
    sizeStart: 0.42,
    sizeEnd: 0.95,
    speed: 2.4,
    spread: 0.9,
    gravity: 2.5,
    lifetime: 0.75
  });
  if (target?.isP) sfx.steam?.(0.85);
}

function getStackDuration(type, stacks) {
  // Чем больше стаков, тем дольше эффект держится до потери 1 стака
  if (type === 'poison') return 4.2 + stacks * 0.85;
  if (type === 'burn')   return 3.2 + stacks * 0.65;
  if (type === 'freeze') return 3.6 + stacks * 0.75;
  if (type === 'nausea') return 6.0 + stacks * 1.4;
  if (type === 'warmth') return 6.5 + stacks * 1.5;
  if (type === 'chill')  return 6.5 + stacks * 1.5;
  return 4.0;
}

function clearNauseaOnOtherEffect(target, se) {
  if (!se?.nausea) return;
  if (se.nausea.stacks > 0 || se.nausea.progress > 0) {
    se.nausea.stacks = 0;
    se.nausea.progress = 0;
    se.nausea.timer = 0;
  }
  if (target?._seRapidQueue && (target._seRapidQueue.majorType === 'poison')) {
    target._seRapidQueue = null;
  }
}

// Выполняет ровно 1 шаг нарастания по цепочке: младший (1..5) -> старший (1..maxCap)
function applySingleEscalationStep(target, majorType, maxCap, allowMajor, prof, wetAmt) {
  const se = ensureStatusEffects(target);
  const minorType = MAJOR_TO_MINOR[majorType];
  const minorEff = se[minorType];
  const majorEff = se[majorType];
  const kind = getTargetKind(target);

  const wetDurBoost = (majorType === 'freeze' && wetAmt >= 5) ? (wetAmt > 50 ? 1.65 : 1.3) : 1.0;
  const mult = majorType === 'burn' ? prof.burnGainMult : (majorType === 'freeze' ? prof.freezeGainMult : prof.poisonGainMult);

  if (minorEff.stacks < MAX_MINOR_STACKS) {
    minorEff.stacks = clamp(minorEff.stacks + 1, 0, MAX_MINOR_STACKS);
    minorEff.progress = 0;
    minorEff.timer = Math.max(minorEff.timer, getStackDuration(minorType, minorEff.stacks) * clamp(mult, 0.4, 1.8));
    return;
  }

  if (!allowMajor) {
    minorEff.timer = Math.max(minorEff.timer, getStackDuration(minorType, minorEff.stacks));
    return;
  }

  const prevStacks = majorEff.stacks;
  majorEff.stacks = clamp(majorEff.stacks + 1, 0, maxCap);
  majorEff.timer = Math.max(majorEff.timer, getStackDuration(majorType, majorEff.stacks) * clamp(mult, 0.35, 2.0) * wetDurBoost);
  minorEff.timer = Math.max(minorEff.timer, getStackDuration(minorType, MAX_MINOR_STACKS));

  if (kind === 'block' && target.matterState === 'liquid' && majorType === 'freeze') {
    const lTemp = target.liquidTemp || 'neutral';
    const freezeThreshold = lTemp === 'cold' ? 1 : 2;
    if (majorEff.stacks >= freezeThreshold) {
      freezeLiquidBlock(target);
    }
  }

  if (majorType === 'freeze' && majorEff.stacks > 0 && target.isP) {
    target.isFlying = false;
    S.isChargingThrow = false;
    S.throwChargeT = 0;
    if (prevStacks === 0) {
      sfx.freeze?.(0.95);
      showBanner('❄️ Вы заморожены! Движение заблокировано, пока лёд не растает.', '#56f0ff');
    }
  }
}

/**
 * Накладывает статусный эффект (как младший chill/warmth/nausea, так и старший freeze/burn/poison):
 * - старший эффект всегда проходит 5 стаков младшего (сильный удар 5+ быстро каскадирует через все 5 стадий),
 * - получение любого эффекта кроме отравления/тошноты мгновенно снимает тошноту,
 * - взаимная нейтрализация burn/warmth <-> freeze/chill.
 */
export function applyStatusEffect(target, type, amount = 1, opts = {}) {
  if (!target || !ALL_EFFECT_TYPES.includes(type) || amount <= 0) return false;
  if (target.isDisabled || target._depletedDisabled || target._deadCooldown > 0 || target._permanentlyDead) return false;
  if (target.isP && S.playerDead) return false;
  if (isPlayerGodModeActive(target)) return false;

  const isMinorReq = MINOR_EFFECT_TYPES.includes(type);
  const majorType = isMinorReq ? MINOR_TO_MAJOR[type] : type;
  const minorType = isMinorReq ? type : MAJOR_TO_MINOR[type];

  if (majorType === 'burn' && target._burnedOut && target.effectSource !== 'burn') return false;

  const kind = getTargetKind(target);
  const prof = getWorldTemperatureProfile();
  const se = ensureStatusEffects(target);

  // Мгновенное снятие тошноты при получении любого другого эффекта (холод/заморозка/тепло/горение)
  if (majorType !== 'poison') {
    clearNauseaOnOtherEffect(target, se);
  }

  // Проверка допустимости по температуре (огонь всегда способен растапливать лёд/иней!)
  const hasAnyCold = se.freeze.stacks > 0 || se.chill.stacks > 0 || Boolean(target._frozenFromLiquid);
  const hasAnyHeat = se.burn.stacks > 0 || se.warmth.stacks > 0;
  if (majorType === 'freeze' && prof.freezeGainMult <= 0.001 && !hasAnyHeat) return false;
  if (majorType === 'burn' && prof.burnGainMult <= 0.001 && !hasAnyCold) return false;

  // Негорючие блоки/предметы: огонь не поджигает, но растапливает лёд и снимает холод
  if (majorType === 'burn' && !isTargetFlammable(target)) {
    if (hasAnyCold) {
      let melt = Math.max(1, Math.round(amount));
      const cancelFrz = Math.min(se.freeze.stacks, melt);
      se.freeze.stacks = Math.max(0, se.freeze.stacks - cancelFrz);
      melt -= cancelFrz;
      if (melt > 0 && se.chill.stacks > 0) {
        se.chill.stacks = Math.max(0, se.chill.stacks - melt);
        se.chill.progress = 0;
      }
      target._heatThawGrace = 2.6;
      spawnSteamBurst(target);
      if (se.freeze.stacks <= 0 && target._frozenFromLiquid) {
        thawLiquidBlock(target);
      }
      syncWorldItemEffectsMirror(target);
      return true;
    }
    return false;
  }

  // Жидкости обрабатываются по своим температурным правилам
  if (kind === 'block' && target.matterState === 'liquid') {
    const lTemp = target.liquidTemp || 'neutral';
    if (majorType === 'burn' && target.effectSource !== 'burn') return false;
    if (majorType === 'freeze' && lTemp === 'hot') return false;
    if (majorType === 'poison' && lTemp !== 'neutral' && target.effectSource !== 'poison') return false;
  }

  let add = Math.max(1, Math.round(amount));

  // Сбрасываем противоположную быструю очередь, если прилетел контр-эффект
  if (target._seRapidQueue) {
    const qType = target._seRapidQueue.majorType;
    if ((majorType === 'burn' && qType === 'freeze') || (majorType === 'freeze' && qType === 'burn')) {
      target._seRapidQueue = null;
    }
  }

  // Взаимная нейтрализация: Горение/Тепло <-> Заморозка/Холод
  if (majorType === 'burn' && hasAnyCold) {
    if (se.freeze.stacks > 0) {
      const cancel = Math.min(se.freeze.stacks, add);
      se.freeze.stacks -= cancel;
      add -= cancel;
      target._heatThawGrace = 2.6;
      spawnSteamBurst(target);
      if (se.freeze.stacks <= 0) {
        se.freeze.timer = 0;
        if (target._frozenFromLiquid) thawLiquidBlock(target);
      } else {
        se.freeze.timer = Math.min(se.freeze.timer, getStackDuration('freeze', se.freeze.stacks));
      }
    }
    if (add > 0 && se.chill.stacks > 0) {
      const cancelCh = Math.min(se.chill.stacks, add);
      se.chill.stacks -= cancelCh;
      se.chill.progress = 0;
      add -= cancelCh;
      if (se.chill.stacks <= 0) se.chill.timer = 0;
    }
    if (add <= 0) {
      syncWorldItemEffectsMirror(target);
      return true;
    }
  } else if (majorType === 'freeze' && hasAnyHeat) {
    if (se.burn.stacks > 0) {
      const cancel = Math.min(se.burn.stacks, add);
      se.burn.stacks -= cancel;
      add -= cancel;
      spawnSteamBurst(target);
      if (se.burn.stacks <= 0) se.burn.timer = 0;
    }
    if (add > 0 && se.warmth.stacks > 0) {
      const cancelW = Math.min(se.warmth.stacks, add);
      se.warmth.stacks -= cancelW;
      se.warmth.progress = 0;
      add -= cancelW;
      if (se.warmth.stacks <= 0) se.warmth.timer = 0;
    }
    if (add <= 0) {
      syncWorldItemEffectsMirror(target);
      return true;
    }
  }

  // Мокрый/промокший персонаж: защита от горения и уязвимость к холоду/заморозке
  const wetAmt = kind === 'living' ? (se.wet?.stacks || 0) : 0;
  if (majorType === 'burn' && wetAmt >= 5 && target.effectSource !== 'burn') {
    const soaked = wetAmt > 50;
    if (soaked || Math.random() < 0.35) {
      add = Math.max(0, add - 1);
      se.wet.stacks = Math.max(0, se.wet.stacks - (soaked ? 18 : 12));
      spawnSteamBurst(target);
      if (add <= 0) return true;
    }
  } else if (majorType === 'freeze' && wetAmt > 50 && !opts.noWetBonus) {
    add += 1;
  }

  const maxCap = opts.maxStacks ? Math.min(MAX_EFFECT_STACKS, opts.maxStacks) : MAX_EFFECT_STACKS;
  const allowMajor = !isMinorReq;
  const minorEff = se[minorType];
  const needMinor = Math.max(0, MAX_MINOR_STACKS - minorEff.stacks);

  // Для неживых блоков (например, замерзание воды) и при opts.instant — применяем шаги без задержки
  if (opts.instant || kind !== 'living') {
    const totalSteps = allowMajor ? add : Math.min(add, needMinor);
    for (let s = 0; s < totalSteps; s++) {
      applySingleEscalationStep(target, majorType, maxCap, allowMajor, prof, wetAmt);
    }
    syncWorldItemEffectsMirror(target);
    return true;
  }

  // Для живых (игрок / NPC):
  // Если сильный удар (> остатка младших стаков) — быстро каскадируем через все 5 стадий младшего эффекта до старшего!
  if (allowMajor && needMinor > 0 && add > needMinor) {
    applySingleEscalationStep(target, majorType, maxCap, true, prof, wetAmt);
    const rem = add - 1;
    if (rem > 0) {
      if (target._seRapidQueue && target._seRapidQueue.majorType === majorType) {
        target._seRapidQueue.remaining = Math.min(15, target._seRapidQueue.remaining + rem);
        target._seRapidQueue.maxCap = Math.max(target._seRapidQueue.maxCap, maxCap);
      } else {
        target._seRapidQueue = { majorType, remaining: Math.min(15, rem), maxCap, stepTimer: 0.055 };
      }
    }
  } else {
    const steps = allowMajor ? add : Math.min(add, needMinor);
    if (steps <= 0) {
      minorEff.timer = Math.max(minorEff.timer, getStackDuration(minorType, minorEff.stacks));
    } else {
      for (let s = 0; s < steps; s++) {
        applySingleEscalationStep(target, majorType, maxCap, allowMajor, prof, wetAmt);
      }
    }
  }

  syncWorldItemEffectsMirror(target);
  return true;
}

function syncWorldItemEffectsMirror(target) {
  if (!target) return;
  if (getTargetKind(target) === 'world_item' && target.item) {
    target.item.statusEffects = JSON.parse(JSON.stringify(ensureStatusEffects(target)));
  }
}

/* ---------- ЗАМОРОЗКА И ОТТАИВАНИЕ ЖИДКОСТЕЙ ---------- */

export function freezeLiquidBlock(box) {
  if (!box || box.matterState !== 'liquid' || box._frozenFromLiquid) return;
  box._frozenFromLiquid = true;
  box._boilProgress = 0;
  box._origColorHex = box.colorHex;
  const firstMat = Array.isArray(box.m?.material) ? box.m.material[0] : box.m?.material;
  box._origOpacity = firstMat?.opacity ?? 0.72;
  box._origTransparent = firstMat?.transparent ?? true;
  box.matterState = 'solid';

  if (box.m && box.m.material) {
    const mats = Array.isArray(box.m.material) ? box.m.material : [box.m.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m) continue;
      if (m.color) m.color.set('#b9ecff');
      if (m.roughness !== undefined) m.roughness = 0.14;
      m.transparent = true;
      m.opacity = 0.88;
    }
  }
  if (_hooks.updateBlockOBB) _hooks.updateBlockOBB(box);
  spawnSteamBurst(box);
}

export function thawLiquidBlock(box) {
  if (!box || !box._frozenFromLiquid) return;
  box._frozenFromLiquid = false;
  box.matterState = 'liquid';
  if (box.m && box.m.material) {
    const mats = Array.isArray(box.m.material) ? box.m.material : [box.m.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m) continue;
      if (m.color) m.color.set(box._origColorHex || '#38bdf8');
      m.transparent = true;
      m.opacity = box._origOpacity ?? 0.72;
    }
  }
  if (_hooks.updateBlockOBB) _hooks.updateBlockOBB(box);
}

/* ---------- ПЕРЕДАЧА ЭФФЕКТОВ ПРИ КОНТАКТЕ ---------- */

/**
 * Передаёт эффекты от source к target (и опционально в обратную сторону при bidirectional=true).
 * @param {object} source
 * @param {object} target
 * @param {number} dt - 0 для мгновенного удара (ближний бой, пинок, снаряд), >0 для непрерывного контакта.
 * @param {boolean} bidirectional
 * @param {number} chanceMult
 */
export function transferEffectsOnContact(source, target, dt = 0, bidirectional = false, chanceMult = 1.0) {
  if (!source || !target || source === target) return;
  const prof = getWorldTemperatureProfile();

  const transferOneWay = (from, to) => {
    const toSe = ensureStatusEffects(to);
    for (let i = 0; i < EFFECT_TYPES.length; i++) {
      const type = EFFECT_TYPES[i];
      const stacks = getEffectStacks(from, type);
      if (stacks <= 0) continue;

      const isPermSource = (from.effectSource === type) || (from.item?.effectSource === type);
      // При непрерывном контакте вторичный носитель не может накручивать стаки выше себя (защита от пинг-понга)
      if (dt > 0 && !isPermSource) {
        if (type === 'freeze' && (to._heatThawGrace || 0) > 0) continue;
        const maxTransfer = stacks - 1;
        const targetCur = toSe[type]?.stacks || 0;
        if (maxTransfer <= 0 || targetCur >= maxTransfer) continue;
      }

      // При контакте с горящим объектом/сущностью живые получают и урон, и шанс загореться
      const tempMult = type === 'burn' ? prof.burnGainMult : (type === 'freeze' ? prof.freezeGainMult : prof.poisonGainMult);
      if (tempMult <= 0.001) continue;

      // Шанс передачи пропорционален стакам эффекта (1 стак ~22%, 10 стаков ~96%)
      const baseProb = clamp((0.14 + stacks * 0.082) * chanceMult * tempMult, 0.04, 0.96);
      const triggerProb = dt > 0
        ? (1 - Math.pow(1 - baseProb, dt * 1.65))
        : baseProb;

      // Прямой контактный ожог живых при касании горящего объекта/персонажа (до снятия тошноты)
      if (type === 'burn' && isLivingTarget(to) && to.effectSource !== 'burn' && _hooks.dealDamage) {
        if (dt > 0) {
          if ((to._burnContactCd || 0) <= 0) {
            to._burnContactCd = 0.6;
            const cDmg = Math.round((2 + stacks * 1.1) * prof.burnDamageMult);
            _hooks.dealDamage(to, cDmg, null, 0, { skipAutoRagdoll: true, damageSource: 'burn' });
          }
        } else {
          const cDmg = Math.round((2 + stacks * 1.2) * prof.burnDamageMult);
          _hooks.dealDamage(to, cDmg, null, 0, { skipAutoRagdoll: true, damageSource: 'burn' });
        }
      }

      if (Math.random() < triggerProb) {
        // Мощный постоянный источник (лава / огонь x8+) даёт сильный импульс через стадии
        const grantStacks = isPermSource ? (stacks >= 8 ? 3 : (stacks >= 5 ? 2 : 1)) : 1;
        const cap = isPermSource ? MAX_EFFECT_STACKS : Math.max(1, stacks - (dt > 0 ? 1 : 0));
        applyStatusEffect(to, type, grantStacks, { maxStacks: cap });
      }
    }
  };

  transferOneWay(source, target);
  if (bidirectional) {
    transferOneWay(target, source);
  }
}

/**
 * Специальное взаимодействие любой цели (игрок, NPC, блок, предмет) с блоком жидкости.
 */
export function interactTargetWithLiquid(target, liquidBlock, dt = 0.016) {
  if (!target || !liquidBlock || target === liquidBlock) return;
  if (liquidBlock._frozenFromLiquid) {
    // Замёрзшая жидкость ведёт себя как твёрдый лёд
    transferEffectsOnContact(liquidBlock, target, dt, true, 1.0);
    return;
  }
  if (liquidBlock.matterState !== 'liquid') return;

  const lTemp = liquidBlock.liquidTemp || 'neutral';
  const tSe = ensureStatusEffects(target);

  // 1. Горячая жидкость мгновенно снимает заморозку и холод, быстро сушит и разгоняет перегрев
  if (lTemp === 'hot') {
    if (tSe.freeze.stacks > 0 || tSe.chill.stacks > 0) {
      tSe.freeze.stacks = 0;
      tSe.freeze.timer = 0;
      tSe.chill.stacks = 0;
      tSe.chill.progress = 0;
      tSe.chill.timer = 0;
      spawnSteamBurst(target);
      syncWorldItemEffectsMirror(target);
    }
    if (tSe.wet.stacks > 0) {
      tSe.wet.stacks = Math.max(0, tSe.wet.stacks - 58 * dt);
      if (Math.random() < dt * 2.5) spawnSteamBurst(target);
    }
  }

  // 2. Обычная и холодная вода мгновенно тушат горение, сбивают тепло и сильно ускоряют охлаждение
  if (lTemp === 'neutral' || lTemp === 'cold') {
    if ((tSe.burn.stacks > 0 || tSe.warmth.stacks > 0) && target.effectSource !== 'burn') {
      if (tSe.burn.stacks > 0) spawnSteamBurst(target);
      tSe.burn.stacks = 0;
      tSe.burn.timer = 0;
      tSe.warmth.stacks = 0;
      tSe.warmth.progress = 0;
      tSe.warmth.timer = 0;
      syncWorldItemEffectsMirror(target);
    }
    if (isLivingTarget(target) && liquidBlock.effectSource !== 'burn') {
      const isAcidic = liquidBlock.effectSource === 'poison' || (liquidBlock.statusEffects?.poison?.stacks || 0) > 0;
      const liqType = isAcidic ? 'acid' : 'water';
      applyWetness(target, 65 * dt, liqType, { rinse: liqType === 'water' });
    }
  }

  // 3. Заморозка замораживает нейтральную и холодную жидкость в лёд
  const targetFreeze = getEffectStacks(target, 'freeze');
  if (targetFreeze > 0 && (lTemp === 'neutral' || lTemp === 'cold')) {
    const rate = lTemp === 'cold' ? 1.8 : 0.95;
    const prob = 1 - Math.pow(1 - clamp(0.18 + targetFreeze * 0.08, 0.1, 0.95), dt * rate);
    if (Math.random() < prob) {
      applyStatusEffect(liquidBlock, 'freeze', targetFreeze >= 5 ? 2 : 1);
    }
  }

  // 4. Яд отравляет нейтральную жидкость
  const targetPoison = getEffectStacks(target, 'poison');
  if (targetPoison > 0 && lTemp === 'neutral') {
    const prob = 1 - Math.pow(1 - clamp(0.15 + targetPoison * 0.08, 0.1, 0.92), dt * 1.1);
    if (Math.random() < prob) {
      applyStatusEffect(liquidBlock, 'poison', 1);
    }
  }

  // 5. Сама жидкость передаёт свои эффекты (отравленная вода, ледяная вода, лава-источник) цели
  transferEffectsOnContact(liquidBlock, target, dt, false, 1.15);
}

/* ---------- ПУЛ 3D ЛЕДЯНЫХ ОБОЛОЧЕК (ZERO-ALLOCATION В ИГРОВОМ ЦИКЛЕ) ---------- */

let _iceOverlayGroup = null;
let _iceGeo = null;
let _iceMat = null;
const _iceCrackMats = new Array(6).fill(null);
const _iceCubePool = [];
let _icePoolCursor = 0;

// Пул 3D-осколков льда и замороженных фрагментов тела при смерти во льду
let _iceShardGroup = null;
let _iceShardOctGeo = null;
let _iceShardBoxGeo = null;
const _iceShards = [];
const MAX_ICE_SHARDS = 64;

function createIceCrackTextureSet(stage) {
  const sz = 512;
  const colC = document.createElement('canvas');
  colC.width = sz;
  colC.height = sz;
  const ctx = colC.getContext('2d');

  const hC = document.createElement('canvas');
  hC.width = sz;
  hC.height = sz;
  const hCtx = hC.getContext('2d');

  const rC = document.createElement('canvas');
  rC.width = sz;
  rC.height = sz;
  const rCtx = rC.getContext('2d');

  // 1. Базовый прозрачный кристаллический лёд (в центре чище, к краям чуть плотнее)
  const baseGrad = ctx.createRadialGradient(sz * 0.48, sz * 0.46, sz * 0.06, sz * 0.5, sz * 0.5, sz * 0.74);
  baseGrad.addColorStop(0, 'rgba(218, 246, 255, 0.24)');
  baseGrad.addColorStop(0.62, 'rgba(154, 224, 248, 0.34)');
  baseGrad.addColorStop(1, 'rgba(116, 198, 232, 0.52)');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, sz, sz);

  // Базовая карта высот (лёгкая естественная неровность оплавленного льда) и глянца
  hCtx.fillStyle = 'rgb(196,196,196)';
  hCtx.fillRect(0, 0, sz, sz);
  rCtx.fillStyle = 'rgb(20,20,20)';
  rCtx.fillRect(0, 0, sz, sz);

  let seed = 73856093;
  const nextRnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // Мягкие ледяные волны рельефа на поверхности
  for (let i = 0; i < 14; i++) {
    const rx = nextRnd() * sz;
    const ry = nextRnd() * sz;
    const rr = 55 + nextRnd() * 110;
    const gH = hCtx.createRadialGradient(rx, ry, 2, rx, ry, rr);
    const hi = nextRnd() < 0.5;
    gH.addColorStop(0, hi ? 'rgba(222,222,222,0.22)' : 'rgba(170,170,170,0.22)');
    gH.addColorStop(1, 'rgba(196,196,196,0)');
    hCtx.fillStyle = gH;
    hCtx.fillRect(rx - rr, ry - rr, rr * 2, rr * 2);
  }

  // Мелкие застывшие пузырьки воздуха внутри льда
  const bubbleCount = 26 + stage * 14;
  for (let i = 0; i < bubbleCount; i++) {
    const bx = 14 + nextRnd() * (sz - 28);
    const by = 14 + nextRnd() * (sz - 28);
    const br = 0.7 + nextRnd() * 1.9;
    ctx.fillStyle = 'rgba(8, 52, 82, 0.55)';
    ctx.beginPath();
    ctx.arc(bx + 0.6, by + 0.7, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.beginPath();
    ctx.arc(bx, by, br * 0.82, 0, Math.PI * 2);
    ctx.fill();
  }

  // Хелпер: построение острой гранёной ломаной трещины (длинные прямые отрезки с резкими кристальными изломами)
  const buildPolyline = (sx, sy, angle, segs, stepMin, stepMax, bendMax) => {
    const pts = [{ x: sx, y: sy }];
    let cx = sx;
    let cy = sy;
    let a = angle;
    for (let s = 0; s < segs; s++) {
      const sign = nextRnd() < 0.5 ? -1 : 1;
      a += sign * (0.08 + Math.pow(nextRnd(), 1.6) * bendMax);
      const len = stepMin + nextRnd() * (stepMax - stepMin);
      cx += Math.cos(a) * len;
      cy += Math.sin(a) * len;
      pts.push({ x: cx, y: cy });
    }
    return pts;
  };

  // Рисует клиновидную трещину: сужается к игольчатому концу + наклонная шторка глубины + резкий тёмный разлом + белый блик
  const drawSharpFracture = (pts, baseW, curtainDepth, sideDir, isHairline) => {
    if (pts.length < 2) return;
    const n = pts.length;

    // 1. Наклонная «шторка» внутреннего скола (эффект толщины льда, уходящей вглубь под углом)
    if (curtainDepth > 1.5) {
      for (let i = 0; i < n - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * sideDir;
        const ny = (dx / len) * sideDir;

        const t0 = 1 - i / (n - 1);
        const t1 = 1 - (i + 1) / (n - 1);
        const d0 = curtainDepth * (0.35 + 0.65 * t0);
        const d1 = curtainDepth * (0.20 + 0.80 * t1);

        const q0x = p0.x + nx * d0;
        const q0y = p0.y + ny * d0;
        const q1x = p1.x + nx * d1;
        const q1y = p1.y + ny * d1;

        const midX = (p0.x + p1.x) * 0.5;
        const midY = (p0.y + p1.y) * 0.5;
        const avgD = (d0 + d1) * 0.5;
        const g = ctx.createLinearGradient(midX, midY, midX + nx * avgD, midY + ny * avgD);
        g.addColorStop(0, `rgba(240, 252, 255, ${isHairline ? 0.42 : 0.76})`);
        g.addColorStop(0.28, `rgba(128, 214, 246, ${isHairline ? 0.24 : 0.52})`);
        g.addColorStop(0.72, `rgba(22, 118, 168, ${isHairline ? 0.10 : 0.28})`);
        g.addColorStop(1, 'rgba(10, 72, 116, 0.0)');

        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(q1x, q1y);
        ctx.lineTo(q0x, q0y);
        ctx.closePath();
        ctx.fill();

        // Наклон граней в карте высот: разные стороны трещины слегка повёрнуты друг к другу
        const gH = hCtx.createLinearGradient(midX, midY, midX + nx * avgD, midY + ny * avgD);
        gH.addColorStop(0, 'rgba(245,245,245,0.82)');
        gH.addColorStop(0.45, 'rgba(214,214,214,0.40)');
        gH.addColorStop(1, 'rgba(196,196,196,0)');
        hCtx.fillStyle = gH;
        hCtx.beginPath();
        hCtx.moveTo(p0.x, p0.y);
        hCtx.lineTo(p1.x, p1.y);
        hCtx.lineTo(q1x, q1y);
        hCtx.lineTo(q0x, q0y);
        hCtx.closePath();
        hCtx.fill();

        // Лёгкая матовость на стенке скола
        const gR = rCtx.createLinearGradient(midX, midY, midX + nx * avgD, midY + ny * avgD);
        gR.addColorStop(0, 'rgba(165,165,165,0.75)');
        gR.addColorStop(1, 'rgba(20,20,20,0)');
        rCtx.fillStyle = gR;
        rCtx.beginPath();
        rCtx.moveTo(p0.x, p0.y);
        rCtx.lineTo(p1.x, p1.y);
        rCtx.lineTo(q1x, q1y);
        rCtx.lineTo(q0x, q0y);
        rCtx.closePath();
        rCtx.fill();
      }
    }

    // 2. Собираем контур острого клина трещины (от baseW у основания до 0.25px на кончике)
    const leftPts = [];
    const rightPts = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      let tx = pNext.x - pPrev.x;
      let ty = pNext.y - pPrev.y;
      const tLen = Math.hypot(tx, ty) || 1;
      tx /= tLen;
      ty /= tLen;
      const nx = -ty;
      const ny = tx;

      const frac = i / (n - 1);
      const halfW = Math.max(0.22, baseW * 0.5 * Math.pow(1 - frac, 0.85));
      leftPts.push({ x: p.x + nx * halfW, y: p.y + ny * halfW });
      rightPts.push({ x: p.x - nx * halfW, y: p.y - ny * halfW });
    }

    const traceWedge = targetCtx => {
      targetCtx.beginPath();
      targetCtx.moveTo(leftPts[0].x, leftPts[0].y);
      for (let i = 1; i < n; i++) targetCtx.lineTo(leftPts[i].x, leftPts[i].y);
      for (let i = n - 1; i >= 0; i--) targetCtx.lineTo(rightPts[i].x, rightPts[i].y);
      targetCtx.closePath();
    };

    // Глубокий тёмный разлом в центре трещины
    traceWedge(ctx);
    ctx.fillStyle = isHairline ? 'rgba(6, 36, 62, 0.78)' : 'rgba(2, 22, 42, 0.94)';
    ctx.fill();

    // Глубокая острая V-канавка в карте высот (даёт острый блик от нормалей)
    traceWedge(hCtx);
    hCtx.fillStyle = isHairline ? 'rgb(88,88,88)' : 'rgb(14,14,14)';
    hCtx.fill();

    traceWedge(rCtx);
    rCtx.fillStyle = 'rgb(195,195,195)';
    rCtx.fill();

    // 3. Бритвенно-тонкий белый кристальный блик по освещённой кромке скола
    ctx.beginPath();
    const lipArr = sideDir > 0 ? leftPts : rightPts;
    ctx.moveTo(lipArr[0].x, lipArr[0].y);
    for (let i = 1; i < n; i++) ctx.lineTo(lipArr[i].x, lipArr[i].y);
    ctx.strokeStyle = isHairline ? 'rgba(255, 255, 255, 0.78)' : 'rgba(255, 255, 255, 0.96)';
    ctx.lineWidth = isHairline ? 0.75 : 1.25;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 4;
    ctx.stroke();

    // Острый треугольный микроскол в точке излома на крупных трещинах
    if (!isHairline && n > 2) {
      for (let i = 1; i < n - 1; i++) {
        if (nextRnd() > 0.55) continue;
        const p = pts[i];
        const chipR = 3.5 + nextRnd() * (4.5 + stage * 1.4);
        const a1 = nextRnd() * Math.PI * 2;
        const a2 = a1 + 0.5 + nextRnd() * 0.9;
        ctx.fillStyle = 'rgba(232, 250, 255, 0.72)';
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + Math.cos(a1) * chipR, p.y + Math.sin(a1) * chipR);
        ctx.lineTo(p.x + Math.cos(a2) * chipR * 0.75, p.y + Math.sin(a2) * chipR * 0.75);
        ctx.closePath();
        ctx.fill();
      }
    }
  };

  // Прогрессивное нарастание разломов по стадиям 1..5 (каждая следующая дополняет предыдущую)
  const primaryCounts = [0, 3, 6, 11, 17, 25];
  const totalPrimary = primaryCounts[clamp(stage, 0, 5)] || 0;

  for (let i = 0; i < totalPrimary; i++) {
    const fromEdge = i % 2 === 0 || i < 2;
    let sx, sy, ang;
    if (fromEdge) {
      const side = Math.floor(nextRnd() * 4);
      if (side === 0) { sx = 0; sy = 36 + nextRnd() * (sz - 72); ang = (nextRnd() - 0.5) * 0.9; }
      else if (side === 1) { sx = sz; sy = 36 + nextRnd() * (sz - 72); ang = Math.PI + (nextRnd() - 0.5) * 0.9; }
      else if (side === 2) { sx = 36 + nextRnd() * (sz - 72); sy = 0; ang = Math.PI * 0.5 + (nextRnd() - 0.5) * 0.9; }
      else { sx = 36 + nextRnd() * (sz - 72); sy = sz; ang = -Math.PI * 0.5 + (nextRnd() - 0.5) * 0.9; }
    } else {
      sx = 70 + nextRnd() * (sz - 140);
      sy = 70 + nextRnd() * (sz - 140);
      ang = nextRnd() * Math.PI * 2;
    }

    const segs = 4 + Math.floor(nextRnd() * 4);
    const stepMin = 42;
    const stepMax = 96 + stage * 8;
    const pts = buildPolyline(sx, sy, ang, segs, stepMin, stepMax, 0.62);
    const baseW = 1.6 + nextRnd() * (1.4 + stage * 0.55);
    const curtainD = 12 + nextRnd() * (14 + stage * 5.5);
    const sideDir = nextRnd() < 0.5 ? 1 : -1;

    drawSharpFracture(pts, baseW, curtainD, sideDir, false);

    // Острые вторичные осколочные ветви под кристальными углами
    const subCount = stage >= 3 ? 2 : 1;
    for (let b = 0; b < subCount; b++) {
      if (pts.length < 3) break;
      const idx = 1 + Math.floor(nextRnd() * (pts.length - 2));
      const p0 = pts[idx];
      const prev = pts[idx - 1];
      const segAng = Math.atan2(p0.y - prev.y, p0.x - prev.x);
      const branchAng = segAng + (nextRnd() < 0.5 ? 1 : -1) * (0.45 + nextRnd() * 0.85);
      const subPts = buildPolyline(p0.x, p0.y, branchAng, 2 + Math.floor(nextRnd() * 3), 24, 62, 0.55);
      drawSharpFracture(subPts, baseW * 0.55, curtainD * 0.55, -sideDir, false);

      // Тончайшие волосяные трещины-паутинки (как на стекле/льду)
      if (stage >= 2 && subPts.length >= 2) {
        const hp = subPts[1];
        const hAng = branchAng + (nextRnd() < 0.5 ? 1 : -1) * (0.5 + nextRnd() * 0.9);
        const hairPts = buildPolyline(hp.x, hp.y, hAng, 2 + Math.floor(nextRnd() * 3), 16, 42, 0.72);
        drawSharpFracture(hairPts, 0.95, 5 + stage * 1.4, sideDir, true);
      }
    }
  }

  // На стадиях 4–5 добавляем центральную сетку глубоких встречных разломов
  if (stage >= 4) {
    const extraHair = stage === 5 ? 16 : 8;
    for (let i = 0; i < extraHair; i++) {
      const sx = 40 + nextRnd() * (sz - 80);
      const sy = 40 + nextRnd() * (sz - 80);
      const ang = nextRnd() * Math.PI * 2;
      const pts = buildPolyline(sx, sy, ang, 3 + Math.floor(nextRnd() * 3), 20, 56, 0.65);
      drawSharpFracture(pts, 1.05, 8 + stage * 1.5, nextRnd() < 0.5 ? 1 : -1, true);
    }
  }

  // Генерация tangent-space NormalMap из карты высот (Sobel 3×3)
  const hData = hCtx.getImageData(0, 0, sz, sz).data;
  const nC = document.createElement('canvas');
  nC.width = sz;
  nC.height = sz;
  const nCtx = nC.getContext('2d');
  const nImg = nCtx.createImageData(sz, sz);
  const nOut = nImg.data;
  const strength = 3.2;

  const sampleH = (x, y) => {
    const cx = x < 0 ? 0 : (x >= sz ? sz - 1 : x);
    const cy = y < 0 ? 0 : (y >= sz ? sz - 1 : y);
    return hData[(cy * sz + cx) * 4] / 255;
  };

  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const tl = sampleH(x - 1, y - 1);
      const t  = sampleH(x,     y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l  = sampleH(x - 1, y);
      const r  = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b  = sampleH(x,     y + 1);
      const br = sampleH(x + 1, y + 1);

      const dX = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dY = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const invL = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invL;
      ny *= invL;
      nz *= invL;

      const idx = (y * sz + x) * 4;
      nOut[idx]     = Math.round((nx * 0.5 + 0.5) * 255);
      nOut[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nOut[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nOut[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(colC);
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(nC);
  normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rC);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

// Шейдер глубокого льда: 2-слойный параллакс внутренних разломов + преломление и блик по граням куба
function applyDeepIceShader(mat, stage) {
  const crackDepth = stage > 0 ? (0.042 + stage * 0.011) : 0.0;
  mat.extensions = Object.assign({}, mat.extensions, { derivatives: true });
  mat.customProgramCacheKey = () => 'debix_deep_ice_v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uIceCrackDepth = { value: crackDepth };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uIceCrackDepth;`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec4 iceSurf = texture2D( map, vUv );
          vec3 iceN = normalize( vNormal );
          vec3 iceV = normalize( vViewPosition );
          float iceNdotV = clamp( abs( dot( iceN, iceV ) ), 0.0, 1.0 );
          float iceFresnel = pow( 1.0 - iceNdotV, 2.5 );

          vec3 iceColor = iceSurf.rgb;
          float iceAlpha = iceSurf.a;

          if ( uIceCrackDepth > 0.001 ) {
            vec3 q0 = dFdx( -vViewPosition );
            vec3 q1 = dFdy( -vViewPosition );
            vec2 st0 = dFdx( vUv );
            vec2 st1 = dFdy( vUv );
            float det = st0.x * st1.y - st0.y * st1.x;
            vec3 tVec = st1.y * q0 - st0.y * q1;
            vec3 bVec = -st1.x * q0 + st0.x * q1;
            float invMax = inversesqrt( max( dot( tVec, tVec ), dot( bVec, bVec ) ) + 1e-6 );
            float detSign = det >= 0.0 ? 1.0 : -1.0;
            vec2 pDir = vec2( dot( iceV, tVec * invMax ), dot( iceV, bVec * invMax ) ) * detSign;
            float safeDepth = uIceCrackDepth / max( iceNdotV, 0.42 );
            vec2 pShift = clamp( pDir * safeDepth, vec2( -0.095 ), vec2( 0.095 ) );

            vec4 deep1 = texture2D( map, clamp( vUv - pShift * 0.55, vec2( 0.004 ), vec2( 0.996 ) ) );
            vec4 deep2 = texture2D( map, clamp( vUv - pShift * 1.18, vec2( 0.004 ), vec2( 0.996 ) ) );

            float d1Mask = smoothstep( 0.38, 0.84, deep1.a );
            float d2Mask = smoothstep( 0.42, 0.88, deep2.a );
            float sMask  = smoothstep( 0.48, 0.86, iceSurf.a );

            // Глубокий синий разлом внутри толщи + голубая преломлённая плоскость скола
            vec3 deepCol2 = mix( vec3( 0.03, 0.28, 0.48 ), vec3( 0.44, 0.82, 0.98 ), deep2.r );
            vec3 deepCol1 = mix( vec3( 0.14, 0.56, 0.80 ), vec3( 0.88, 0.98, 1.0 ), deep1.r );

            iceColor = mix( iceColor, deepCol2, d2Mask * 0.52 * ( 1.0 - sMask * 0.72 ) );
            iceColor = mix( iceColor, deepCol1, d1Mask * 0.65 * ( 1.0 - sMask * 0.52 ) );
            iceAlpha = clamp( iceAlpha + d1Mask * 0.26 + d2Mask * 0.16, 0.0, 0.97 );
          }

          // Стеклянное преломление граней куба: тёмная ледяная толща у краёв + острый белый блик по рёбрам
          vec2 edgeDist = min( vUv, 1.0 - vUv );
          float borderBand = 1.0 - smoothstep( 0.014, 0.135, min( edgeDist.x, edgeDist.y ) );
          float crispRim   = 1.0 - smoothstep( 0.002, 0.022, min( edgeDist.x, edgeDist.y ) );
          iceColor = mix( iceColor, vec3( 0.05, 0.22, 0.36 ), borderBand * 0.46 * ( 1.0 - crispRim ) );
          iceColor += vec3( 0.82, 0.95, 1.0 ) * ( iceFresnel * 0.52 + crispRim * 0.50 );
          iceAlpha = clamp( iceAlpha + iceFresnel * 0.32 + borderBand * 0.24, 0.18, 0.97 );

          vec4 texelColor = mapTexelToLinear( vec4( clamp( iceColor, 0.0, 1.35 ), iceAlpha ) );
          diffuseColor *= texelColor;
        #endif`
      );
  };
  return mat;
}

function createIceMaterialForStage(stage = 0) {
  const s = clamp(Math.round(stage), 0, 5);
  const { map, normalMap, roughnessMap } = createIceCrackTextureSet(s);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xe6fbff,
    map,
    normalMap,
    normalScale: new THREE.Vector2(s === 0 ? 0.45 : (1.1 + s * 0.18), s === 0 ? 0.45 : (1.1 + s * 0.18)),
    roughnessMap,
    roughness: 0.78,
    metalness: 0.14,
    emissive: 0x0c4a6e,
    emissiveIntensity: 0.22 + s * 0.03,
    transparent: true,
    opacity: 1.0,
    depthWrite: false
  });
  return applyDeepIceShader(mat, s);
}

function getIceCrackMaterial(stage = 0) {
  ensureIceOverlayPool();
  const s = clamp(Math.round(stage), 0, 5);
  if (!_iceCrackMats[s]) {
    _iceCrackMats[s] = createIceMaterialForStage(s);
  }
  return _iceCrackMats[s];
}

function ensureIceOverlayPool() {
  if (!_iceOverlayGroup) {
    _iceOverlayGroup = new THREE.Group();
    _iceOverlayGroup.name = 'StatusEffectsIceOverlays';
    _iceOverlayGroup.userData.noCollider = true;
    scene.add(_iceOverlayGroup);
  }
  if (!_iceGeo) {
    _iceGeo = new THREE.BoxGeometry(1, 1, 1);
  }
  if (!_iceMat) {
    _iceMat = createIceMaterialForStage(0);
    _iceCrackMats[0] = _iceMat;
  }
}

function acquireIceCubeMesh() {
  ensureIceOverlayPool();
  if (_icePoolCursor < _iceCubePool.length) {
    const m = _iceCubePool[_icePoolCursor++];
    m.visible = true;
    return m;
  }
  const m = new THREE.Mesh(_iceGeo, _iceMat);
  m.userData.noCollider = true;
  m.castShadow = false;
  m.receiveShadow = false;
  m.renderOrder = 4;
  _iceOverlayGroup.add(m);
  _iceCubePool.push(m);
  _icePoolCursor++;
  return m;
}

// Визуальный и звуковой отклик при ударе по замороженному игроку/боту
export function notifyFrozenTargetHit(target, damage = 0) {
  if (!target) return;
  target._iceHitCount = (target._iceHitCount || 0) + 1;
  target._iceHitShake = 0.22;

  getTargetWorldCenter(target, _vFxPos);
  if (_vFxPos.y > -5000) {
    const count = clamp(6 + Math.round((damage || 10) / 8), 6, 16);
    emitParticleBurst(_vFxPos.x, _vFxPos.y, _vFxPos.z, count, {
      preset: 'spark',
      color: '#d8f8ff',
      sizeStart: 0.24,
      sizeEnd: 0.05,
      speed: 4.8,
      spread: 1.25,
      gravity: -14.0,
      rotSpeed: 4.5,
      lifetime: 0.55
    });
    emitParticleBurst(_vFxPos.x, _vFxPos.y, _vFxPos.z, 3, {
      preset: 'frost_cloud',
      color: '#bae6fd',
      sizeStart: 0.36,
      sizeEnd: 0.82,
      speed: 1.6,
      spread: 1.1,
      gravity: -0.9,
      lifetime: 0.65
    });
  }
  sfx.freeze?.(0.75);
}

function ensureIceShardsPool() {
  if (!_iceShardGroup || _iceShardGroup.parent !== scene) {
    _iceShardGroup = new THREE.Group();
    _iceShardGroup.name = 'FrozenShatterShards';
    _iceShardGroup.userData.noCollider = true;
    scene.add(_iceShardGroup);
    _iceShards.length = 0;
  }
  if (!_iceShardOctGeo) _iceShardOctGeo = new THREE.OctahedronGeometry(0.28, 0);
  if (!_iceShardBoxGeo) _iceShardBoxGeo = new THREE.BoxGeometry(0.38, 0.38, 0.38);
}

function acquireIceShard(isBodyPiece, colorHex) {
  ensureIceShardsPool();
  ensureIceOverlayPool();
  let slot = _iceShards.find(s => !s.active);
  if (!slot && _iceShards.length < MAX_ICE_SHARDS) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xbef5ff,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.25,
      roughness: 0.14,
      metalness: 0.1,
      transparent: true,
      opacity: 0.85
    });
    const mesh = new THREE.Mesh(_iceShardOctGeo, mat);
    mesh.userData.noCollider = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.visible = false;
    _iceShardGroup.add(mesh);
    slot = {
      mesh, mat, active: false,
      vx: 0, vy: 0, vz: 0,
      vrx: 0, vry: 0, vrz: 0,
      sx: 1, sy: 1, sz: 1,
      floorY: 0.1, age: 0, maxAge: 2.2
    };
    _iceShards.push(slot);
  }
  if (!slot) {
    // Переиспользуем самый старый осколок
    slot = _iceShards.reduce((a, b) => (a.age > b.age ? a : b));
  }

  slot.mesh.geometry = isBodyPiece ? _iceShardBoxGeo : _iceShardOctGeo;
  if (isBodyPiece) {
    _seColBase.set(colorHex ?? 0x9be7ff).lerp(_SE_FREEZE_COL, 0.48);
    slot.mat.color.copy(_seColBase);
    slot.mat.opacity = 0.94;
    slot.mat.emissiveIntensity = 0.22;
  } else {
    slot.mat.color.setHex(Math.random() < 0.45 ? 0xe0f7ff : 0x7dd3fc);
    slot.mat.opacity = 0.72;
    slot.mat.emissiveIntensity = 0.35;
  }
  slot.mesh.visible = true;
  slot.active = true;
  return slot;
}

// Эффект разбивания замороженного игрока/бота вместе с ледяным кубом при смерти
export function spawnFrozenShatter(target) {
  if (!target) return;
  const scX = Math.abs(target.rig?.g?.scale?.x || 1);
  const scY = Math.abs(target.rig?.g?.scale?.y || 1);
  const scZ = Math.abs(target.rig?.g?.scale?.z || 1);
  const cx = target.x || 0;
  const cy = (target.y || 0) + 1.35 * scY;
  const cz = target.z || 0;
  const floorY = (target.y || 0) + 0.14;

  sfx.freeze?.(1.25);
  sfx.explosion?.(0.42);
  sfx.oof?.();

  // Облако морозного пара и ледяных искр
  emitParticleBurst(cx, cy, cz, 24, {
    preset: 'snow',
    color: '#e0f7ff',
    sizeStart: 0.34,
    sizeEnd: 0.08,
    speed: 6.5,
    spread: 1.5,
    gravity: -11.5,
    rotSpeed: 5.0,
    lifetime: 1.05
  });
  emitParticleBurst(cx, cy, cz, 12, {
    preset: 'frost_cloud',
    color: '#bae6fd',
    sizeStart: 0.65,
    sizeEnd: 1.65,
    speed: 2.8,
    spread: 1.4,
    gravity: -0.8,
    rotSpeed: 1.0,
    lifetime: 1.15
  });

  // 1. Замороженные осколки частей тела R6 (разлетаются вместе со льдом)
  const pr = target.preset || {};
  const bodyColors = [
    pr.head ?? 0xf5cd30,
    pr.torso ?? 0x00a2ff,
    pr.torso ?? 0x00a2ff,
    pr.armL ?? pr.head ?? 0xf5cd30,
    pr.armR ?? pr.head ?? 0xf5cd30,
    pr.legL ?? 0x2ecc71,
    pr.legR ?? 0x2ecc71,
    pr.head ?? 0xf5cd30,
    pr.torso ?? 0x00a2ff,
    pr.legL ?? 0x2ecc71
  ];
  for (let i = 0; i < bodyColors.length; i++) {
    const sh = acquireIceShard(true, bodyColors[i]);
    const ang = (i / bodyColors.length) * Math.PI * 2 + rnd(-0.35, 0.35);
    const spd = rnd(3.5, 8.8);
    sh.mesh.position.set(
      cx + rnd(-0.55, 0.55) * scX,
      (target.y || 0) + rnd(0.35, 2.35) * scY,
      cz + rnd(-0.45, 0.45) * scZ
    );
    sh.mesh.rotation.set(rnd(0, 6), rnd(0, 6), rnd(0, 6));
    sh.sx = rnd(0.65, 1.35) * scX;
    sh.sy = rnd(0.55, 1.25) * scY;
    sh.sz = rnd(0.55, 1.15) * scZ;
    sh.mesh.scale.set(sh.sx, sh.sy, sh.sz);
    sh.vx = Math.cos(ang) * spd;
    sh.vy = rnd(3.2, 8.5);
    sh.vz = Math.sin(ang) * spd;
    sh.vrx = rnd(-9, 9);
    sh.vry = rnd(-9, 9);
    sh.vrz = rnd(-9, 9);
    sh.floorY = floorY;
    sh.age = 0;
    sh.maxAge = rnd(2.2, 3.0);
  }

  // 2. Острогранные прозрачные осколки самого ледяного куба
  for (let i = 0; i < 18; i++) {
    const sh = acquireIceShard(false, 0xbae6fd);
    const ang = rnd(0, Math.PI * 2);
    const spd = rnd(4.2, 11.2);
    sh.mesh.position.set(
      cx + rnd(-0.85, 0.85) * scX,
      (target.y || 0) + rnd(0.2, 2.7) * scY,
      cz + rnd(-0.75, 0.75) * scZ
    );
    sh.mesh.rotation.set(rnd(0, 6), rnd(0, 6), rnd(0, 6));
    sh.sx = rnd(0.45, 1.45) * scX;
    sh.sy = rnd(0.35, 1.15) * scY;
    sh.sz = rnd(0.35, 1.25) * scZ;
    sh.mesh.scale.set(sh.sx, sh.sy, sh.sz);
    sh.vx = Math.cos(ang) * spd;
    sh.vy = rnd(2.8, 9.5);
    sh.vz = Math.sin(ang) * spd;
    sh.vrx = rnd(-12, 12);
    sh.vry = rnd(-12, 12);
    sh.vrz = rnd(-12, 12);
    sh.floorY = floorY;
    sh.age = 0;
    sh.maxAge = rnd(1.8, 2.7);
  }
}

function updateFrozenShardsRuntime(dt) {
  if (_iceShards.length === 0) return;
  const grav = S.worldSettings?.gravity ?? 22;
  for (let i = 0; i < _iceShards.length; i++) {
    const sh = _iceShards[i];
    if (!sh.active) continue;
    sh.age += dt;
    if (sh.age >= sh.maxAge) {
      sh.active = false;
      sh.mesh.visible = false;
      continue;
    }

    sh.vy -= grav * dt;
    sh.mesh.position.x += sh.vx * dt;
    sh.mesh.position.y += sh.vy * dt;
    sh.mesh.position.z += sh.vz * dt;

    if (sh.mesh.position.y <= sh.floorY) {
      sh.mesh.position.y = sh.floorY;
      if (Math.abs(sh.vy) > 1.8) {
        sh.vy = -sh.vy * 0.34;
        sh.vx *= 0.65;
        sh.vz *= 0.65;
        sh.vrx *= 0.6;
        sh.vry *= 0.6;
        sh.vrz *= 0.6;
      } else {
        sh.vy = 0;
        const fric = Math.exp(-9 * dt);
        sh.vx *= fric;
        sh.vz *= fric;
        sh.vrx *= fric;
        sh.vry *= fric;
        sh.vrz *= fric;
      }
    }

    sh.mesh.rotation.x += sh.vrx * dt;
    sh.mesh.rotation.y += sh.vry * dt;
    sh.mesh.rotation.z += sh.vrz * dt;

    const rem = sh.maxAge - sh.age;
    if (rem < 0.55) {
      const f = clamp(rem / 0.55, 0.01, 1);
      sh.mesh.scale.set(sh.sx * f, sh.sy * f, sh.sz * f);
    }
  }
}

export function clearAllStatusEffectVisuals() {
  for (let i = 0; i < _iceCubePool.length; i++) {
    _iceCubePool[i].visible = false;
  }
  _icePoolCursor = 0;
  for (let i = 0; i < _iceShards.length; i++) {
    _iceShards[i].active = false;
    _iceShards[i].mesh.visible = false;
  }
}

const _vIceOff = new THREE.Vector3();

function renderIceShellForTarget(target, freezeStacks) {
  if (freezeStacks <= 0) return;
  const kind = getTargetKind(target);
  const cube = acquireIceCubeMesh();

  if (kind === 'living') {
    const g = target.rig?.g;
    const scX = Math.abs(g?.scale?.x || 1);
    const scY = Math.abs(g?.scale?.y || 1);
    const scZ = Math.abs(g?.scale?.z || 1);

    // Полный охват R6-рига (руки ±0.95 -> ширина >= 2.26, голова 2.66 + шляпа/корона, вытянутые руки с оружием)
    const hasTallHat = Boolean(target.rig?.hatGroup?.visible || target.rig?.crown?.visible);
    const hasRaisedArms = Boolean(
      target.holdPose ||
      target.carriedItem ||
      target.carriedPhysicsBlock ||
      target.aiModules?.navigation?.gait === 'monster'
    );
    const baseH = Math.max(2.96, (target.colliderHeight || 2.5) + 0.48) + (hasTallHat ? 0.34 : 0);
    const baseW = Math.max(2.26, (target.colliderRadius || 0.42) * 5.2);
    const baseD = Math.max(hasRaisedArms ? 2.25 : 1.72, (target.colliderRadius || 0.42) * 4.1);

    const h = baseH * scY;
    const w = baseW * scX;
    const d = baseD * scZ;

    // Стадия трещин на льду (0..5): чем меньше % здоровья, тем сильнее растрескан лёд
    const maxHp = Math.max(1, Number(target.maxHp) || 100);
    const curHp = clamp(target.hp ?? maxHp, 0, maxHp);
    const lostFrac = 1 - curHp / maxHp;
    let crackStage = 0;
    if (lostFrac > 0.005 || (target._iceHitCount || 0) > 0) {
      crackStage = clamp(Math.ceil(lostFrac * 5), (target._iceHitCount || 0) > 0 ? 1 : 0, 5);
    }
    cube.material = getIceCrackMaterial(crackStage);

    if (g) {
      _vIceOff.set(0, (baseH * 0.5 - 0.06) * scY, (hasRaisedArms ? 0.2 : 0.04) * scZ);
      _vIceOff.applyQuaternion(g.quaternion);
      cube.position.copy(g.position).add(_vIceOff);
      cube.quaternion.copy(g.quaternion);
    } else {
      cube.position.set(target.x, target.y + h * 0.5, target.z);
      cube.quaternion.identity();
    }
    // Микро-дрожь льда в момент удара
    if ((target._iceHitShake || 0) > 0) {
      const amp = target._iceHitShake * 0.24;
      cube.position.x += (Math.random() - 0.5) * amp;
      cube.position.z += (Math.random() - 0.5) * amp;
    }
    cube.scale.set(w, h, d);
  } else if (kind === 'block' && target.m) {
    cube.material = _iceMat;
    cube.position.copy(target.m.position);
    cube.quaternion.copy(target.m.quaternion);
    cube.scale.set((target.w || 1) + 0.16, (target.h || 1) + 0.16, (target.d || 1) + 0.16);
  } else if (kind === 'world_item' && target.group) {
    cube.material = _iceMat;
    const sz = target.item?.holdMode === 'carried' ? 1.45 : 0.95;
    cube.position.copy(target.group.position);
    cube.quaternion.copy(target.group.quaternion);
    cube.scale.set(sz * (target.scaleX || 1), sz * (target.scaleY || 1), sz * (target.scaleZ || 1));
  } else {
    cube.visible = false;
  }
}

/* ---------- ПОЛУПРОЗРАЧНЫЙ ЦВЕТНОЙ ТИНТ (ГОРЕНИЕ / ОТРАВЛЕНИЕ / ЗАМОРОЗКА) И ОБУГЛИВАНИЕ ---------- */

const _seColBase = new THREE.Color();
const _seColTint = new THREE.Color();
const _seColEmissive = new THREE.Color();
const _seColOrigEm = new THREE.Color();
const _SE_BURN_COL = new THREE.Color(0xff2200);
const _SE_BURN_EM = new THREE.Color(0xff2a00);
const _SE_POISON_COL = new THREE.Color(0x16e042);
const _SE_POISON_EM = new THREE.Color(0x22c55e);
const _SE_FREEZE_COL = new THREE.Color(0x38bdf8);
const _SE_FREEZE_EM = new THREE.Color(0x0ea5e9);
const _SE_CHAR_COL = new THREE.Color(0x151517);
const _SE_CHAR_EM = new THREE.Color(0x2e0b00);

function collectTargetTintMaterials(target, outMats) {
  outMats.length = 0;
  const kind = getTargetKind(target);
  const pushMat = mat => {
    if (!mat || mat.colorWrite === false) return;
    if (Array.isArray(mat)) {
      for (let i = 0; i < mat.length; i++) {
        if (mat[i] && mat[i].colorWrite !== false) outMats.push(mat[i]);
      }
    } else {
      outMats.push(mat);
    }
  };

  if (kind === 'living' && target.rig?.g) {
    const rig = target.rig;
    const skipNodes = new Set();
    if (rig.heldItemMesh) skipNodes.add(rig.heldItemMesh);
    if (rig.carriedItemMesh) skipNodes.add(rig.carriedItemMesh);
    if (rig.handGripMarker) skipNodes.add(rig.handGripMarker);
    if (rig.carryGripMarker) skipNodes.add(rig.carryGripMarker);
    if (Array.isArray(rig.petEntries)) {
      for (let i = 0; i < rig.petEntries.length; i++) {
        if (rig.petEntries[i]?.group) skipNodes.add(rig.petEntries[i].group);
      }
    }
    const visit = obj => {
      if (!obj || skipNodes.has(obj)) return;
      if (
        obj.isMesh &&
        obj.material &&
        !obj.userData?.isCharPickMesh &&
        !obj.userData?.isHaloSprite &&
        !obj.userData?.isGripMarker &&
        !obj.userData?.isMuzzleMarker
      ) {
        pushMat(obj.material);
      }
      const ch = obj.children;
      for (let i = 0; i < ch.length; i++) visit(ch[i]);
    };
    visit(rig.g);
  } else if (kind === 'block' && target.m) {
    if (target._frozenFromLiquid) return;
    const visitBlk = obj => {
      if (!obj) return;
      if (obj.isMesh && obj.material && !obj.userData?.isHaloSprite && !obj.userData?.isMediaUiMesh) {
        pushMat(obj.material);
      }
      const ch = obj.children;
      for (let i = 0; i < ch.length; i++) visitBlk(ch[i]);
    };
    visitBlk(target.m);
  } else if (kind === 'world_item' && target.group) {
    target.group.traverse(obj => {
      if (!obj.isMesh || !obj.material || obj.userData?.isHaloSprite || obj.userData?.isGripMarker || obj.userData?.isMuzzleMarker) return;
      if (obj.material.colorWrite === false) return;
      // Предметы используют общий кэш материалов — клонируем материал один раз перед тонированием
      if (!obj.userData._hasClonedStatusMat && !Array.isArray(obj.material)) {
        obj.material = obj.material.clone();
        obj.userData._hasClonedStatusMat = true;
      }
      pushMat(obj.material);
    });
  }
}

const _seTmpMats = [];

export function restoreStatusTint(target) {
  if (!target || !target._seTintApplied) return;
  collectTargetTintMaterials(target, _seTmpMats);
  for (let i = 0; i < _seTmpMats.length; i++) {
    const m = _seTmpMats[i];
    if (!m.userData || !m.userData._seOrigSaved) continue;
    if (m.color) m.color.setHex(m.userData._seOrigColor);
    if (m.emissive) {
      m.emissive.setHex(m.userData._seOrigEmissive);
      if (m.emissiveIntensity !== undefined) m.emissiveIntensity = m.userData._seOrigEmissiveInt;
    }
    if (m.roughness !== undefined && m.userData._seOrigRoughness !== undefined) {
      m.roughness = m.userData._seOrigRoughness;
    }
    m.userData._seOrigSaved = false;
  }
  target._seTintApplied = false;
  target._seLastTintSig = '';
}

function updateTargetStatusTint(target, bStacks, pStacks, fStacks, wStacks = 0, nStacks = 0, cStacks = 0) {
  const isCharred = Boolean(target._charred);
  const anyMinor = wStacks > 0 || nStacks > 0 || cStacks > 0;
  if (!isCharred && bStacks <= 0 && pStacks <= 0 && fStacks <= 0 && !anyMinor) {
    if (target._seTintApplied) restoreStatusTint(target);
    return;
  }
  if (getTargetKind(target) === 'block' && target._frozenFromLiquid) return;

  // Квантованный ключ, чтобы не пересчитывать материалы без изменений (для огня мягкое мерцание ~16 Гц)
  const flickerStep = bStacks > 0 ? Math.floor((S.time || 0) * 16) : 0;
  const charStep = isCharred ? Math.floor(clamp((target._charredSmokeTimer || 0) * 2, 0, 16)) : 0;
  const sig = `${isCharred ? 1 : 0}:${charStep}|${bStacks}|${pStacks}|${fStacks}|${wStacks}|${nStacks}|${cStacks}|${flickerStep}`;
  if (target._seTintApplied && target._seLastTintSig === sig) return;
  target._seLastTintSig = sig;

  collectTargetTintMaterials(target, _seTmpMats);
  if (_seTmpMats.length === 0) return;

  target._seTintApplied = true;

  if (isCharred) {
    const emberFrac = clamp(((target._charredSmokeTimer || 0) - 4.5) / 4.0, 0, 1);
    for (let i = 0; i < _seTmpMats.length; i++) {
      const m = _seTmpMats[i];
      if (!m.userData) m.userData = {};
      if (!m.userData._seOrigSaved) {
        m.userData._seOrigSaved = true;
        m.userData._seOrigColor = m.color ? m.color.getHex() : 0xffffff;
        m.userData._seOrigEmissive = m.emissive ? m.emissive.getHex() : 0x000000;
        m.userData._seOrigEmissiveInt = m.emissiveIntensity !== undefined ? m.emissiveIntensity : 1;
        m.userData._seOrigRoughness = m.roughness;
      }
      if (m.color) m.color.copy(_SE_CHAR_COL);
      if (m.emissive) {
        m.emissive.copy(_SE_CHAR_EM).multiplyScalar(emberFrac);
        if (m.emissiveIntensity !== undefined) m.emissiveIntensity = Math.max(0.6, emberFrac);
      }
      if (m.roughness !== undefined) m.roughness = 0.94;
    }
    return;
  }

  // Сила наложения: старшие эффекты — насыщенные, младшие (chill/warmth/nausea) — деликатный предупреждающий оттенок
  const norm = st => clamp(st / MAX_EFFECT_STACKS, 0, 1);
  const burnFlicker = bStacks > 0 ? (0.94 + 0.06 * Math.sin((S.time || 0) * 16 + (target.x || 0))) : 1;
  const wB = bStacks > 0
    ? clamp((0.24 + 0.62 * Math.pow(norm(bStacks), 0.82)) * burnFlicker, 0, 0.88)
    : (wStacks > 0 ? clamp(0.05 + (wStacks / MAX_MINOR_STACKS) * 0.16, 0, 0.22) : 0);
  const wP = pStacks > 0
    ? clamp(0.24 + 0.60 * Math.pow(norm(pStacks), 0.85), 0, 0.84)
    : (nStacks > 0 ? clamp(0.07 + (nStacks / MAX_MINOR_STACKS) * 0.19, 0, 0.26) : 0);
  const wF = fStacks > 0
    ? clamp(0.26 + 0.58 * Math.pow(norm(fStacks), 0.85), 0, 0.84)
    : (cStacks > 0 ? clamp(0.08 + (cStacks / MAX_MINOR_STACKS) * 0.22, 0, 0.30) : 0);
  const wSum = wB + wP + wF;
  if (wSum <= 0.001) return;

  const overlayAlpha = clamp(Math.max(wB, wP, wF), 0, 0.86);
  _seColTint.setRGB(
    (_SE_BURN_COL.r * wB + _SE_POISON_COL.r * wP + _SE_FREEZE_COL.r * wF) / wSum,
    (_SE_BURN_COL.g * wB + _SE_POISON_COL.g * wP + _SE_FREEZE_COL.g * wF) / wSum,
    (_SE_BURN_COL.b * wB + _SE_POISON_COL.b * wP + _SE_FREEZE_COL.b * wF) / wSum
  );
  _seColEmissive.setRGB(
    (_SE_BURN_EM.r * wB * 0.72 + _SE_POISON_EM.r * wP * 0.52 + _SE_FREEZE_EM.r * wF * 0.50) / wSum,
    (_SE_BURN_EM.g * wB * 0.72 + _SE_POISON_EM.g * wP * 0.52 + _SE_FREEZE_EM.g * wF * 0.50) / wSum,
    (_SE_BURN_EM.b * wB * 0.72 + _SE_POISON_EM.b * wP * 0.52 + _SE_FREEZE_EM.b * wF * 0.50) / wSum
  );
  const emStrength = overlayAlpha * (wB >= wP && wB >= wF ? 0.92 : 0.68);

  for (let i = 0; i < _seTmpMats.length; i++) {
    const m = _seTmpMats[i];
    if (!m.userData) m.userData = {};
    if (!m.userData._seOrigSaved) {
      m.userData._seOrigSaved = true;
      m.userData._seOrigColor = m.color ? m.color.getHex() : 0xffffff;
      m.userData._seOrigEmissive = m.emissive ? m.emissive.getHex() : 0x000000;
      m.userData._seOrigEmissiveInt = m.emissiveIntensity !== undefined ? m.emissiveIntensity : 1;
      m.userData._seOrigRoughness = m.roughness;
    }
    if (m.color) {
      _seColBase.setHex(m.userData._seOrigColor);
      m.color.copy(_seColBase).lerp(_seColTint, overlayAlpha);
    }
    if (m.emissive) {
      _seColOrigEm.setHex(m.userData._seOrigEmissive);
      m.emissive.copy(_seColOrigEm).lerp(_seColEmissive, emStrength);
      if (m.emissiveIntensity !== undefined) {
        m.emissiveIntensity = Math.max(m.userData._seOrigEmissiveInt || 0, 0.45 + overlayAlpha * 0.85);
      }
    }
  }
}

/* ---------- ЧАСТИЦЫ ЭФФЕКТОВ И СВЕТ ГОРЕНИЯ ---------- */

function emitStatusParticlesForTarget(target, dt) {
  const pStacks = getEffectStacks(target, 'poison');
  const bStacks = getEffectStacks(target, 'burn');
  const fStacks = getEffectStacks(target, 'freeze');
  const cStacks = getMinorEffectStacks(target, 'chill');
  const wStacks = getMinorEffectStacks(target, 'warmth');
  const nStacks = getMinorEffectStacks(target, 'nausea');
  const wetAmt = isLivingTarget(target) ? getWetness(target) : 0;
  const charSmoke = Boolean(target._charred && (target._charredSmokeTimer || 0) > 0);
  if (pStacks <= 0 && bStacks <= 0 && fStacks <= 0 && cStacks <= 0 && wStacks <= 0 && nStacks <= 0 && wetAmt < 8 && !charSmoke) return;

  getTargetWorldCenter(target, _vFxPos);
  if (_vFxPos.y < -5000) return;

  const kind = getTargetKind(target);
  const scX = kind === 'living' ? Math.abs(target.rig?.g?.scale?.x || 1) : 1;
  const scY = kind === 'living' ? Math.abs(target.rig?.g?.scale?.y || 1) : 1;
  const scZ = kind === 'living' ? Math.abs(target.rig?.g?.scale?.z || 1) : 1;

  const hx = kind === 'block'
    ? clamp((target.w || 1) * 0.44, 0.35, 3.0)
    : (kind === 'living' ? 0.56 * scX : 0.32);
  const hz = kind === 'block'
    ? clamp((target.d || 1) * 0.44, 0.35, 3.0)
    : (kind === 'living' ? 0.46 * scZ : 0.32);
  const hHalf = kind === 'block'
    ? clamp((target.h || 1) * 0.46, 0.35, 2.8)
    : (kind === 'living' ? 1.12 * scY : 0.3);
  const areaBoost = kind === 'block' ? clamp(Math.sqrt(Math.max(1, (target.w || 1) * (target.d || 1))) * 0.45, 1.0, 2.4) : 1.0;

  // 1. ГОРЕНИЕ: яркое плотное пламя + поднимающийся тёмный дым
  if (bStacks > 0) {
    const fireRate = (6.8 + bStacks * 2.3) * areaBoost;
    const fireProb = dt * fireRate;
    const fireCount = Math.floor(fireProb) + (Math.random() < (fireProb % 1) ? 1 : 0);
    for (let k = 0; k < Math.min(3, fireCount); k++) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx, hx),
        _vFxPos.y + rnd(-hHalf * 0.55, hHalf * 0.55),
        _vFxPos.z + rnd(-hz, hz),
        1,
        {
          preset: 'fire',
          color: Math.random() < 0.65 ? '#ffffff' : '#ffd59e',
          sizeStart: 0.44 + bStacks * 0.045,
          sizeEnd: 0.12,
          speed: 2.1 + bStacks * 0.14,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.38,
          gravity: 4.2,
          rotSpeed: 1.4,
          lifetime: 0.48 + bStacks * 0.018,
          flicker: 0.22
        }
      );
    }

    // Дым от горящего объекта/персонажа
    if (Math.random() < dt * (3.6 + bStacks * 0.95) * areaBoost) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx * 0.85, hx * 0.85),
        _vFxPos.y + rnd(hHalf * 0.15, hHalf * 0.85),
        _vFxPos.z + rnd(-hz * 0.85, hz * 0.85),
        1,
        {
          preset: 'smoke',
          color: Math.random() < 0.55 ? '#262a33' : '#434a59',
          sizeStart: 0.36 + bStacks * 0.025,
          sizeEnd: 1.05 + bStacks * 0.06,
          speed: 1.55,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.42,
          gravity: 2.1,
          rotSpeed: 1.2,
          lifetime: 1.05
        }
      );
    }
  }

  // 1.5. ОБУГЛЕННЫЙ ОБЪЕКТ: густой остаточный дым и редкие тлеющие искры
  if (charSmoke && bStacks <= 0) {
    const fade = clamp((target._charredSmokeTimer || 0) / 3.0, 0.25, 1.0);
    if (Math.random() < dt * 5.2 * areaBoost * fade) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx, hx),
        _vFxPos.y + rnd(0, hHalf * 0.9),
        _vFxPos.z + rnd(-hz, hz),
        1,
        {
          preset: 'smoke',
          color: Math.random() < 0.5 ? '#1f232b' : '#374151',
          sizeStart: 0.38,
          sizeEnd: 1.18,
          speed: 1.15,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.4,
          gravity: 1.6,
          rotSpeed: 1.0,
          lifetime: 1.3
        }
      );
    }
    if ((target._charredSmokeTimer || 0) > 5.0 && Math.random() < dt * 2.0 * areaBoost) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx, hx),
        _vFxPos.y + rnd(-hHalf * 0.2, hHalf * 0.7),
        _vFxPos.z + rnd(-hz, hz),
        1,
        {
          preset: 'spark',
          color: '#ff6a00',
          sizeStart: 0.18,
          sizeEnd: 0.03,
          speed: 1.8,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.65,
          gravity: 2.0,
          lifetime: 0.5,
          flicker: 0.3
        }
      );
    }
  }

  // 2. ОТРАВЛЕНИЕ: зелёные пузыри яда + лёгкая токсичная дымка
  if (pStacks > 0) {
    const bubRate = (4.6 + pStacks * 1.45) * areaBoost;
    if (Math.random() < dt * bubRate) {
      const pCol = Math.random() < 0.42 ? '#a3e635' : (Math.random() < 0.5 ? '#4ade80' : '#22c55e');
      const sz = 0.22 + pStacks * 0.022 + rnd(0, 0.1);
      emitParticleBurst(
        _vFxPos.x + rnd(-hx, hx),
        _vFxPos.y + rnd(-hHalf * 0.55, hHalf * 0.65),
        _vFxPos.z + rnd(-hz, hz),
        1,
        {
          preset: 'bubble',
          color: pCol,
          sizeStart: sz,
          sizeEnd: sz * 1.38,
          speed: 1.15,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.52,
          gravity: 1.15,
          rotSpeed: 0.9,
          lifetime: 0.85 + rnd(0, 0.3)
        }
      );
    }
    if (Math.random() < dt * (1.4 + pStacks * 0.45) * areaBoost) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx * 0.8, hx * 0.8),
        _vFxPos.y + rnd(-hHalf * 0.2, hHalf * 0.6),
        _vFxPos.z + rnd(-hz * 0.8, hz * 0.8),
        1,
        {
          preset: 'smoke',
          color: '#16a34a',
          sizeStart: 0.3,
          sizeEnd: 0.72,
          speed: 0.75,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.55,
          gravity: 0.8,
          rotSpeed: 0.8,
          lifetime: 0.9
        }
      );
    }
  }

  // 3. ЗАМОРОЗКА: снежинки + стелющиеся облака холодного пара («как из морозилки»)
  if (fStacks > 0) {
    if (Math.random() < dt * (3.8 + fStacks * 0.95) * areaBoost) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx * 1.15, hx * 1.15),
        _vFxPos.y + rnd(-hHalf * 0.2, hHalf * 0.95),
        _vFxPos.z + rnd(-hz * 1.15, hz * 1.15),
        1,
        {
          preset: 'snow',
          color: Math.random() < 0.55 ? '#ffffff' : '#bae6fd',
          sizeStart: 0.24 + fStacks * 0.014,
          sizeEnd: 0.14,
          speed: 0.75,
          dirX: 0,
          dirY: -0.35,
          dirZ: 0,
          spread: 1.1,
          gravity: -0.85,
          rotSpeed: 2.2,
          lifetime: 1.15
        }
      );
    }
    // Тяжёлые белёсо-голубые клубы холодного пара, опускающиеся вниз
    if (Math.random() < dt * (3.6 + fStacks * 0.85) * areaBoost) {
      emitParticleBurst(
        _vFxPos.x + rnd(-hx * 1.1, hx * 1.1),
        _vFxPos.y + rnd(-hHalf * 0.35, hHalf * 0.75),
        _vFxPos.z + rnd(-hz * 1.1, hz * 1.1),
        1,
        {
          preset: 'frost_cloud',
          color: Math.random() < 0.5 ? '#e0f7ff' : '#bae6fd',
          sizeStart: 0.48 + fStacks * 0.032,
          sizeEnd: 1.18 + fStacks * 0.05,
          speed: 0.82,
          dirX: 0,
          dirY: -0.35,
          dirZ: 0,
          spread: 1.35,
          gravity: -1.15,
          rotSpeed: 0.55,
          lifetime: 1.25
        }
      );
    }
  }

  // 4. МОКРОТА: капли воды / крови / кислоты
  if (wetAmt >= 8 && fStacks <= 0) {
    const dripRate = wetAmt > 50 ? 6.5 : 2.6;
    if (Math.random() < dt * dripRate) {
      const lType = getWetnessLiquidType(target);
      const dripCol = lType === 'blood' ? '#dc2626' : (lType === 'acid' ? '#4ade80' : '#7dd3fc');
      emitParticleBurst(
        _vFxPos.x + rnd(-0.42, 0.42),
        _vFxPos.y + rnd(-0.35, 0.55),
        _vFxPos.z + rnd(-0.42, 0.42),
        1,
        {
          preset: 'circle',
          color: dripCol,
          sizeStart: wetAmt > 50 ? 0.14 : 0.1,
          sizeEnd: 0.04,
          speed: 0.35,
          spread: 0.2,
          gravity: -10.5,
          lifetime: 0.48
        }
      );
      if (target.isP && Math.random() < 0.08) sfx.wetDrip?.(0.65);
    }
  }

  // 5. МЛАДШИЕ ЭФФЕКТЫ (живые сущности): иней при Холодно, испарина/пот при Тепло, слабые пузырьки при Тошноте
  if (kind === 'living') {
    if (cStacks > 0 && fStacks <= 0) {
      if (Math.random() < dt * (0.9 + cStacks * 0.55)) {
        emitParticleBurst(
          _vFxPos.x + rnd(-hx, hx),
          _vFxPos.y + rnd(-hHalf * 0.2, hHalf * 0.8),
          _vFxPos.z + rnd(-hz, hz),
          1,
          {
            preset: Math.random() < 0.55 ? 'snow' : 'frost_cloud',
            color: '#e0f2fe',
            sizeStart: 0.14 + cStacks * 0.015,
            sizeEnd: 0.08,
            speed: 0.45,
            dirX: 0,
            dirY: -0.25,
            dirZ: 0,
            spread: 0.8,
            gravity: -0.6,
            rotSpeed: 1.5,
            lifetime: 0.85
          }
        );
      }
    }
    if (wStacks > 0 && bStacks <= 0) {
      // Капли пота / испарины
      if (Math.random() < dt * (1.2 + wStacks * 0.75)) {
        emitParticleBurst(
          _vFxPos.x + rnd(-0.36, 0.36),
          _vFxPos.y + rnd(0.2, hHalf * 0.85),
          _vFxPos.z + rnd(-0.36, 0.36),
          1,
          {
            preset: 'circle',
            color: '#e0f7ff',
            sizeStart: 0.09 + wStacks * 0.008,
            sizeEnd: 0.03,
            speed: 0.45,
            spread: 0.35,
            gravity: -9.5,
            lifetime: 0.42
          }
        );
      }
    }
    if (nStacks > 0 && pStacks <= 0) {
      // Редкие небольшие зелёные пузырьки тошноты
      if (Math.random() < dt * (0.9 + nStacks * 0.45)) {
        emitParticleBurst(
          _vFxPos.x + rnd(-0.4, 0.4),
          _vFxPos.y + rnd(0.15, hHalf * 0.75),
          _vFxPos.z + rnd(-0.4, 0.4),
          1,
          {
            preset: 'bubble',
            color: '#86efac',
            sizeStart: 0.13 + nStacks * 0.012,
            sizeEnd: 0.2,
            speed: 0.75,
            dirX: 0,
            dirY: 1,
            dirZ: 0,
            spread: 0.45,
            gravity: 0.85,
            lifetime: 0.7
          }
        );
      }
    }
  }
}

/**
 * Вызывается из WorldRegistry.updateWorldLights — добавляет динамический свет от горящих объектов в общий пул PointLight.
 */
export function collectBurningLightCandidates(pushCandidateFn) {
  if (typeof pushCandidateFn !== 'function') return;

  const checkTarget = t => {
    const bStacks = getEffectStacks(t, 'burn');
    if (bStacks <= 0) return;
    getTargetWorldCenter(t, _vFxPos);
    if (_vFxPos.y < -5000) return;
    const flicker = 0.86 + 0.14 * Math.sin((S.time || 0) * 19 + _vFxPos.x * 3.1);
    const intensity = clamp(0.85 + bStacks * 0.22, 0.85, 3.2);
    const dist = clamp(6.5 + bStacks * 1.15, 6.5, 18.0);
    pushCandidateFn(_vFxPos, '#ff7b29', intensity, dist, flicker);
  };

  if (S.player && !S.playerDead) checkTarget(S.player);
  for (let i = 0; i < S.customNPCs.length; i++) {
    const n = S.customNPCs[i];
    if (n && !n.isDisabled && !(n._deadCooldown > 0) && !n._permanentlyDead) checkTarget(n);
  }
  for (let i = 0; i < S.allBlocks.length; i++) {
    const b = S.allBlocks[i];
    if (b && !b.isDisabled && !b._depletedDisabled) checkTarget(b);
  }
  for (let i = 0; i < S.worldItems.length; i++) {
    const wi = S.worldItems[i];
    if (wi && !wi.isDisabled) checkTarget(wi);
  }
}

/* ---------- ГЛАВНЫЙ КАДРОВЫЙ ТИК СТАТУСНЫХ ЭФФЕКТОВ ---------- */

function tickTargetStatusEffects(target, dt, prof) {
  if (!target) return;
  const kind = getTargetKind(target);
  const se = ensureStatusEffects(target);
  if (target._burnContactCd > 0) target._burnContactCd = Math.max(0, target._burnContactCd - dt);
  if (target._heatThawGrace > 0) target._heatThawGrace = Math.max(0, target._heatThawGrace - dt);
  if (target._iceHitShake > 0) target._iceHitShake = Math.max(0, target._iceHitShake - dt);
  if ((se.freeze?.stacks || 0) <= 0 && target._iceHitCount) target._iceHitCount = 0;

  // В Режиме Бога у игрока нет расхода кислорода и негативных статусов
  if (isPlayerGodModeActive(target)) {
    target.oxygen = MAX_OXYGEN;
    target._headUnderwater = false;
    return;
  }
  // 1. Поддержание перманентного источника эффекта с учётом температуры мира
  const srcType = target.effectSource || target.item?.effectSource || 'none';
  if (target._frozenFromLiquid && se.freeze.stacks <= 0 && srcType !== 'freeze') {
    thawLiquidBlock(target);
  }

  if (srcType !== 'none' && EFFECT_TYPES.includes(srcType)) {
    const srcMax = srcType === 'burn'
      ? prof.burnSourceMax
      : (srcType === 'freeze' ? prof.freezeSourceMax : MAX_EFFECT_STACKS);
    if (srcMax > 0) {
      se[srcType].stacks = srcMax;
      se[srcType].timer = 999;
    } else {
      // Например, ледяной источник полностью нивелирован в «Ад»
      se[srcType].stacks = 0;
      se[srcType].timer = 0;
    }
  }

  // 1.5. Сушка статуса «Мокрый / Промокший» и остаточный яд при кислотном загрязнении
  if (kind === 'living' && se.wet && se.wet.stacks > 0) {
    if (se.wet.timer > 0) {
      se.wet.timer = Math.max(0, se.wet.timer - dt);
    } else {
      const dryRate = (prof.wetDryRate || 4.0) + (se.burn.stacks > 0 ? 14.0 : 0);
      se.wet.stacks = Math.max(0, se.wet.stacks - dryRate * dt);
      if (se.wet.stacks <= 0.1) {
        se.wet.stacks = 0;
        se.wet.liquidType = 'water';
        se.wet.tickTimer = 0;
      }
    }

    if (se.wet.stacks >= 8 && normalizeWetLiquidType(se.wet.liquidType) === 'acid') {
      se.wet.tickTimer = (se.wet.tickTimer || 0) - dt;
      if (se.wet.tickTimer <= 0) {
        const soaked = se.wet.stacks > 50;
        se.wet.tickTimer = 1.5;
        if (Math.random() < (soaked ? 0.55 : 0.28)) {
          applyStatusEffect(target, 'poison', 1, { maxStacks: 6 });
        }
      }
    }
  }

  // 1.8. Дренаж быстрой очереди каскадного перелива сильных ударов (младший 1..5 -> старший)
  if (target._seRapidQueue && target._seRapidQueue.remaining > 0) {
    target._seRapidQueue.stepTimer -= dt;
    while (target._seRapidQueue && target._seRapidQueue.remaining > 0 && target._seRapidQueue.stepTimer <= 0) {
      target._seRapidQueue.stepTimer += 0.055;
      target._seRapidQueue.remaining--;
      const wetAmtNow = kind === 'living' ? (se.wet?.stacks || 0) : 0;
      applySingleEscalationStep(target, target._seRapidQueue.majorType, target._seRapidQueue.maxCap, true, prof, wetAmtNow);
      if (target._seRapidQueue.remaining <= 0) {
        target._seRapidQueue = null;
      }
    }
  }

  // 1.9. Фоновые приступы кашля от вулканического пепла (анимация + облачко пепла изо рта)
  if (kind === 'living' && se.cough && se.cough.timer > 0) {
    se.cough.timer = Math.max(0, se.cough.timer - dt);
    if (se.cough.burstTimer > 0) {
      se.cough.burstTimer = Math.max(0, se.cough.burstTimer - dt);
    } else if (!isEntityFrozen(target) && !target.ragdoll?.active) {
      se.cough.fitTimer = (se.cough.fitTimer || 0) - dt;
      if (se.cough.fitTimer <= 0) {
        se.cough.burstTimer = 0.52;
        se.cough.fitTimer = rnd(1.9, 3.3) / clamp(se.cough.intensity || 1, 0.5, 1.5);

        const scY = Math.abs(target.rig?.g?.scale?.y || 1);
        const rot = target.rot || 0;
        const mx = (target.x || 0) + Math.sin(rot) * 0.45 * scY;
        const my = (target.y || 0) + 2.15 * scY;
        const mz = (target.z || 0) + Math.cos(rot) * 0.45 * scY;

        emitParticleBurst(mx, my, mz, 3, {
          preset: 'smoke',
          color: '#71717a',
          sizeStart: 0.22,
          sizeEnd: 0.62,
          speed: 1.4,
          dirX: Math.sin(rot),
          dirY: -0.15,
          dirZ: Math.cos(rot),
          spread: 0.45,
          gravity: 0.6,
          rotSpeed: 1.5,
          lifetime: 0.65
        });

        if (target.isP) {
          sfx.cough?.(0.8);
        }
      }
    }
    if (se.cough.timer <= 0) {
      se.cough.intensity = 0;
      se.cough.burstTimer = 0;
      se.cough.fitTimer = 0;
    }
  }

  // 1.10. Кислород и утопление (игрок и NPC при погружении головы под поверхность жидкости)
  if (kind === 'living') {
    if (target.oxygen === undefined || Number.isNaN(target.oxygen)) target.oxygen = MAX_OXYGEN;
    const scY = Math.abs(target.rig?.g?.scale?.y || 1);
    const ph = (target.colliderHeight || 2.5) * scY;
    const mouthY = (target.y || 0) + (target.ragdoll?.active ? 0.55 : ph * 0.84);
    const liqBlk = target.inLiquid ? target.currentLiquidBlock : null;
    const headSubmerged = Boolean(
      liqBlk &&
      !liqBlk._frozenFromLiquid &&
      mouthY < (liqBlk.y1 - 0.04)
    );
    target._headUnderwater = headSubmerged;

    if (headSubmerged) {
      const drainMult = (isEntityFrozen(target) ? 1.35 : 1.0) * (target.isSprinting ? 1.25 : 1.0);
      target.oxygen = Math.max(0, target.oxygen - 8.8 * drainMult * dt);

      // Всплывающие пузырьки воздуха изо рта под водой
      target._drownBubCd = (target._drownBubCd || 0) - dt;
      if (target._drownBubCd <= 0) {
        target._drownBubCd = target.oxygen <= 25 ? rnd(0.14, 0.28) : rnd(0.35, 0.72);
        emitParticleBurst(
          (target.x || 0) + rnd(-0.18, 0.18),
          mouthY + 0.08,
          (target.z || 0) + rnd(-0.18, 0.18),
          target.oxygen <= 0 ? 3 : 1,
          {
            preset: 'bubble',
            color: '#e0f7ff',
            sizeStart: 0.12,
            sizeEnd: 0.24,
            speed: 1.35,
            dirX: 0,
            dirY: 1,
            dirZ: 0,
            spread: 0.35,
            gravity: 2.2,
            lifetime: 0.75
          }
        );
      }

      // Урон от утопления, когда воздух закончился
      if (target.oxygen <= 0.05) {
        target._drownTickTimer = (target._drownTickTimer || 0) - dt;
        if (target._drownTickTimer <= 0) {
          target._drownTickTimer = 0.85;
          if (target.isP) sfx.poisonBubble?.(0.8);
          const drownDmg = Math.max(8, Math.round((target.maxHp || 100) * 0.14));
          if (_hooks.dealDamage) {
            _hooks.dealDamage(target, drownDmg, null, 0, { skipAutoRagdoll: true, damageSource: 'drown' });
          }
        }
      }
    } else {
      target._drownTickTimer = 0.25;
      if (target.oxygen < MAX_OXYGEN) {
        target.oxygen = Math.min(MAX_OXYGEN, target.oxygen + 34 * dt);
      }
    }
  }

  // 2. Непрерывная температурная система в °C (локальная температура для живых, глобальная для окружения)
  const localTempC = kind === 'living'
    ? (target.isP ? (S.weatherRuntime?.localTempC ?? 15) : (target._localTempC ?? S.weatherRuntime?.globalTempC ?? 15))
    : (S.weatherRuntime?.globalTempC ?? 15);

  if (kind === 'living') {
    const wetAmt = se.wet?.stacks || 0;

    const inLiqBlock = target.inLiquid ? target.currentLiquidBlock : null;
    const inLiqTemp = inLiqBlock ? (inLiqBlock.liquidTemp || 'neutral') : null;
    // Вода отводит тепло значительно быстрее воздуха: обычная вода усиливает охлаждение, холодная — ещё сильнее
    const effectiveColdC = (inLiqBlock && (inLiqTemp === 'neutral' || inLiqTemp === 'cold'))
      ? Math.min(localTempC, localTempC - (inLiqTemp === 'cold' ? 14 : 11))
      : localTempC;
    const inWaterColdMult = inLiqBlock
      ? (inLiqTemp === 'cold' ? 2.6 : (inLiqTemp === 'neutral' ? 1.85 : 0.0))
      : 1.0;

    // 2A. Холод (от -10°C и ниже: 1-й стак за baseSec, каждый следующий x2; после 5 -> Заморозка)
    const coldBaseSec = (srcType !== 'burn' && inWaterColdMult > 0) ? getColdFirstStackSec(effectiveColdC) : Infinity;
    if (Number.isFinite(coldBaseSec)) {
      const wetColdBoost = (wetAmt > 50 ? 1.55 : (wetAmt >= 5 ? 1.25 : 1.0)) * inWaterColdMult;
      const warmResist = se.warmth.stacks > 0 ? Math.max(0.45, 1 - se.warmth.stacks * 0.1) : 1.0;
      const curColdLevel = se.chill.stacks < MAX_MINOR_STACKS ? se.chill.stacks : (MAX_MINOR_STACKS + se.freeze.stacks);
      const stepSec = coldBaseSec * Math.pow(2, Math.min(curColdLevel, 6));
      if (se.freeze.stacks < 5) {
        se.chill.progress = (se.chill.progress || 0) + (dt * wetColdBoost * warmResist) / Math.max(0.25, stepSec);
        if (se.chill.progress >= 1.0) {
          se.chill.progress -= 1.0;
          if (se.chill.stacks < MAX_MINOR_STACKS) {
            applyStatusEffect(target, 'chill', 1, { noWetBonus: true });
          } else {
            applyStatusEffect(target, 'freeze', 1, { maxStacks: 5, noWetBonus: true });
          }
        }
      }
      if (se.chill.stacks > 0) se.chill.timer = Math.max(se.chill.timer, 2.0);
      if (se.freeze.stacks > 0 && localTempC <= -20) se.freeze.timer = Math.max(se.freeze.timer, 2.0);
    } else if (se.chill.progress > 0) {
      const warmClear = localTempC > 10 ? 0.25 : 0.08;
      se.chill.progress = Math.max(0, se.chill.progress - warmClear * dt);
    }

    const inLiqHeatMult = inLiqBlock
      ? (inLiqTemp === 'hot' ? 2.6 : 0.0) // В обычной/холодной воде нельзя перегреться
      : 1.0;

    // 2B. Тепло (от +20°C и выше: 1-й стак за baseSec, каждый следующий x2; после 5 -> Горение)
    const heatBaseSec = (srcType !== 'freeze' && inLiqHeatMult > 0) ? getHeatFirstStackSec(localTempC) : Infinity;
    if (Number.isFinite(heatBaseSec)) {
      const wetHeatDamp = (inLiqTemp === 'hot' ? 1.0 : (wetAmt > 50 ? 0.55 : (wetAmt >= 5 ? 0.78 : 1.0))) * inLiqHeatMult;
      const chillResist = se.chill.stacks > 0 ? Math.max(0.45, 1 - se.chill.stacks * 0.1) : 1.0;
      const curHeatLevel = se.warmth.stacks < MAX_MINOR_STACKS ? se.warmth.stacks : (MAX_MINOR_STACKS + se.burn.stacks);
      const stepSec = heatBaseSec * Math.pow(2, Math.min(curHeatLevel, 6));
      if (se.burn.stacks < 6) {
        se.warmth.progress = (se.warmth.progress || 0) + (dt * wetHeatDamp * chillResist) / Math.max(0.25, stepSec);
        if (se.warmth.progress >= 1.0) {
          se.warmth.progress -= 1.0;
          if (se.warmth.stacks < MAX_MINOR_STACKS) {
            applyStatusEffect(target, 'warmth', 1);
          } else {
            applyStatusEffect(target, 'burn', 1, { maxStacks: 6 });
          }
        }
      }
      if (se.warmth.stacks > 0) se.warmth.timer = Math.max(se.warmth.timer, 2.0);
      if (se.burn.stacks > 0 && localTempC >= 55) se.burn.timer = Math.max(se.burn.timer, 2.0);
    } else if (se.warmth.progress > 0) {
      const coolClear = localTempC < 10 ? 0.25 : 0.08;
      se.warmth.progress = Math.max(0, se.warmth.progress - coolClear * dt);
    }
  } else {
    // Для неживых блоков/водоёмов: сохраняем пассивное замерзание воды при экстремальном холоде и возгорание в «Ад»
    if (prof.passiveFreezeRate > 0 && srcType !== 'burn') {
      if (kind === 'block' && target.matterState === 'liquid' && (target.liquidTemp || 'neutral') !== 'hot') {
        if (Math.random() < prof.passiveFreezeRate * dt) {
          applyStatusEffect(target, 'freeze', 1, { maxStacks: 4, noWetBonus: true, instant: true });
        }
      }
    }
    if (prof.passiveBurnRate > 0 && srcType !== 'freeze' && !target._burnedOut) {
      if (isTargetFlammable(target) && kind !== 'unknown' && Math.random() < prof.passiveBurnRate * dt) {
        applyStatusEffect(target, 'burn', 1, { maxStacks: 6, instant: true });
      }
    }
  }

  // 3. Таймеры затухания старших стаков (не действуют на свой собственный эффект у источника)
  for (let i = 0; i < EFFECT_TYPES.length; i++) {
    const type = EFFECT_TYPES[i];
    const eff = se[type];
    if (eff.stacks <= 0) continue;
    if (srcType === type) continue;

    let decayMult = type === 'burn'
      ? prof.burnDecayMult
      : (type === 'freeze' ? prof.freezeDecayMult : prof.poisonDecayMult);
    if (kind === 'living') {
      if (type === 'freeze' && localTempC > 10) decayMult *= clamp(1 + (localTempC - 10) * 0.04, 1, 4.0);
      if (type === 'burn' && localTempC < 0) decayMult *= clamp(1 + (-localTempC) * 0.03, 1, 3.0);
    }

    eff.timer -= dt * decayMult;
    if (eff.timer <= 0) {
      eff.stacks = Math.max(0, eff.stacks - 1);
      if (eff.stacks > 0) {
        eff.timer = getStackDuration(type, eff.stacks);
      } else {
        eff.timer = 0;
        if (type === 'freeze' && target._frozenFromLiquid) {
          thawLiquidBlock(target);
        }
      }
    }
  }

  // 3.5. Затухание младших стаков (пока активен старший эффект — младший держится на 5)
  for (let i = 0; i < MINOR_EFFECT_TYPES.length; i++) {
    const mType = MINOR_EFFECT_TYPES[i];
    const majType = MINOR_TO_MAJOR[mType];
    const mEff = se[mType];
    if (se[majType].stacks > 0) {
      mEff.stacks = MAX_MINOR_STACKS;
      mEff.timer = Math.max(mEff.timer, 3.0);
      continue;
    }
    if (mEff.stacks <= 0) continue;
    if (mType === 'chill' && kind === 'living' && localTempC <= -10) continue;
    if (mType === 'warmth' && kind === 'living' && localTempC >= 20) continue;

    let mDecay = 1.0;
    if (mType === 'chill') mDecay = localTempC > 15 ? clamp(1.2 + (localTempC - 15) * 0.06, 1.2, 5.0) : 0.9;
    else if (mType === 'warmth') mDecay = localTempC < 12 ? clamp(1.2 + (12 - localTempC) * 0.06, 1.2, 5.0) : 0.9;
    else mDecay = prof.poisonDecayMult;

    mEff.timer -= dt * mDecay;
    if (mEff.timer <= 0) {
      mEff.stacks = Math.max(0, mEff.stacks - 1);
      mEff.progress = 0;
      mEff.timer = mEff.stacks > 0 ? getStackDuration(mType, mEff.stacks) : 0;
    }
  }

  // 4. Периодический урон от Отравления (только живым)
  if (se.poison.stacks > 0 && kind === 'living' && srcType !== 'poison') {
    se.poison.tickTimer = (se.poison.tickTimer || 0) - dt;
    if (se.poison.tickTimer <= 0) {
      se.poison.tickTimer = 1.1;
      if (target.isP) sfx.poisonBubble?.(0.75);
      const dmg = Math.max(1, Math.round((2 + se.poison.stacks * 1.55) * prof.poisonDamageMult));
      if (_hooks.dealDamage) {
        _hooks.dealDamage(target, dmg, null, 0, { skipAutoRagdoll: true });
      }
    }
  }

  // 5. Периодический урон от Горения (живым всегда; блокам/предметам — только при takesFireDamage)
  if (se.burn.stacks > 0 && doesTargetTakeFireDamage(target)) {
    se.burn.tickTimer = (se.burn.tickTimer || 0) - dt;
    if (se.burn.tickTimer <= 0) {
      se.burn.tickTimer = 0.78;
      if (target.isP) sfx.burnCrack?.(0.75);
      const wetFireProt = (kind === 'living' && se.wet?.stacks >= 5)
        ? (se.wet.stacks > 50 ? 0.6 : 0.78)
        : 1.0;
      const dmg = Math.max(1, Math.round((3 + se.burn.stacks * 2.15) * prof.burnDamageMult * wetFireProt));
      if (kind === 'living') {
        if (_hooks.dealDamage) {
          _hooks.dealDamage(target, dmg, null, 0, { skipAutoRagdoll: true, damageSource: 'burn' });
        }
      } else if (kind === 'block') {
        if (target.fireHp === undefined) target.fireHp = target.maxFireHp || 100;
        target.fireHp = Math.max(0, target.fireHp - dmg);
        if (target.fireHp <= 0) {
          // Сгоревший блок становится чёрным обугленным, дымится и разбрасывает тлеющие угольки
          target._burnedOut = true;
          target._charred = true;
          target._charredSmokeTimer = 8.5;
          se.burn.stacks = 0;
          se.burn.timer = 0;
          se.burn.tickTimer = 0;
          getTargetWorldCenter(target, _vFxPos);
          if (_vFxPos.y > -5000) {
            spawnCharredDebris(_vFxPos.x, _vFxPos.y, _vFxPos.z, target.w || 1, target.h || 1, target.d || 1, 5);
            emitParticleBurst(_vFxPos.x, _vFxPos.y + (target.h || 1) * 0.25, _vFxPos.z, 12, {
              preset: 'smoke',
              color: '#1f232b',
              sizeStart: 0.5,
              sizeEnd: 1.4,
              speed: 2.2,
              spread: 1.0,
              gravity: 1.8,
              lifetime: 1.25
            });
          }
          if (_hooks.onBlockBurnedOut) _hooks.onBlockBurnedOut(target);
        }
      } else if (kind === 'world_item' && target.item) {
        if (!target.item.infiniteDurability) {
          target.item.durability = Math.max(0, (target.item.durability ?? target.item.maxDurability ?? 100) - dmg);
          if (target.item.durability <= 0) {
            target._burnedOutItem = true;
            spawnCharredDebris(target.x || 0, (target.y || 0) + 0.45, target.z || 0, 0.75, 0.75, 0.75, 4);
          }
        }
      }
    }
  }

  // Таймер остаточного дымления обугленного объекта
  if (target._charred && target._charredSmokeTimer > 0) {
    target._charredSmokeTimer = Math.max(0, target._charredSmokeTimer - dt);
  }

  // 6. Зеркалирование состояния для предметов в мире
  if (kind === 'world_item') {
    syncWorldItemEffectsMirror(target);
  }

  // 7. Визуальная ледяная оболочка и частицы
  const fStacks = getEffectStacks(target, 'freeze');
  if (fStacks > 0 && !(kind === 'block' && target._frozenFromLiquid)) {
    renderIceShellForTarget(target, fStacks);
  }
  updateTargetStatusTint(target, se.burn.stacks, se.poison.stacks, se.freeze.stacks, se.warmth.stacks, se.nausea.stacks, se.chill.stacks);
  emitStatusParticlesForTarget(target, dt);
}

// Обновление эффектов на предметах, лежащих в инвентаре / руках сущности
function tickInventoryItemsEffects(ent, dt, prof) {
  if (!ent) return;
  const list = [];
  if (Array.isArray(ent.inventory)) {
    for (let i = 0; i < ent.inventory.length; i++) {
      if (ent.inventory[i]) list.push(ent.inventory[i]);
    }
  }
  if (ent.carriedItem) list.push(ent.carriedItem);
  if (ent.equippedItem) list.push(ent.equippedItem);

  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    const se = ensureStatusEffects(it);
    const src = it.effectSource || 'none';
    if (src !== 'none' && EFFECT_TYPES.includes(src)) {
      const srcMax = src === 'burn' ? prof.burnSourceMax : (src === 'freeze' ? prof.freezeSourceMax : MAX_EFFECT_STACKS);
      se[src].stacks = srcMax;
      se[src].timer = srcMax > 0 ? 999 : 0;
    }
    for (let k = 0; k < EFFECT_TYPES.length; k++) {
      const t = EFFECT_TYPES[k];
      if (se[t].stacks <= 0 || src === t) continue;
      const dMult = t === 'burn' ? prof.burnDecayMult : (t === 'freeze' ? prof.freezeDecayMult : prof.poisonDecayMult);
      se[t].timer -= dt * dMult;
      if (se[t].timer <= 0) {
        se[t].stacks = Math.max(0, se[t].stacks - 1);
        se[t].timer = se[t].stacks > 0 ? getStackDuration(t, se[t].stacks) : 0;
      }
    }
  }
}

export function updateStatusEffectsRuntime(dt) {
  _icePoolCursor = 0;
  const prof = getWorldTemperatureProfile();

  // 0. Обновляем список активных источников температуры раз в 0.25с
  _thermalSourcesTimer -= dt;
  if (_thermalSourcesTimer <= 0) {
    _thermalSourcesTimer = 0.25;
    rebuildActiveThermalSources();
  }

  // 0.5. Глобальная температура мира (°C) и точная локальная температура игрока 
  const targetGlobalC = computeGlobalTempC();
  if (S.weatherRuntime) {
    const prevGlobal = S.weatherRuntime.globalTempC ?? targetGlobalC;
    S.weatherRuntime.globalTempC = prevGlobal + (targetGlobalC - prevGlobal) * Math.min(1, dt * 1.4);
  }
  const curGlobalC = S.weatherRuntime?.globalTempC ?? targetGlobalC;

  // 1. Игрок (точный расчёт укрытия и локальной температуры в радиусе)
  if (S.player && !S.playerDead) {
    _playerShelterTimer -= dt;
    if (_playerShelterTimer <= 0) {
      _playerShelterTimer = 0.25;
      if (_hooks.evaluateEnclosureAt) {
        _playerShelterCache = _hooks.evaluateEnclosureAt(S.player.x, S.player.y, S.player.z);
      }
      if (S.weatherRuntime) {
        S.weatherRuntime.playerShelter = _playerShelterCache.shelterType;
        S.weatherRuntime.playerEnclosure = _playerShelterCache.enclosureFactor;
      }
    }
    _playerLocalTempTimer -= dt;
    if (_playerLocalTempTimer <= 0) {
      _playerLocalTempTimer = 0.2;
      _playerTargetLocalTempC = computeAccurateLocalTempCForPlayer(S.player, curGlobalC);
    }
    if (S.weatherRuntime) {
      const prevLoc = S.weatherRuntime.localTempC ?? _playerTargetLocalTempC;
      S.weatherRuntime.localTempC = prevLoc + (_playerTargetLocalTempC - prevLoc) * Math.min(1, dt * 2.2);
    }
    tickTargetStatusEffects(S.player, dt, prof);
    tickInventoryItemsEffects(S.player, dt, prof);
  }

  // 2. NPC (упрощённая локальная температура раз в 0.55с для производительности)
  for (let i = 0; i < S.customNPCs.length; i++) {
    const npc = S.customNPCs[i];
    if (!npc || npc.isDisabled || npc._deadCooldown > 0 || npc._permanentlyDead) continue;
    npc._localTempTimer = (npc._localTempTimer || 0) - dt;
    if (npc._localTempTimer <= 0) {
      npc._localTempTimer = 0.55 + (i % 4) * 0.08;
      npc._localTempC = computeSimpleLocalTempCForNpc(npc, curGlobalC);
    }
    tickTargetStatusEffects(npc, dt, prof);
    tickInventoryItemsEffects(npc, dt, prof);
  }

  // 3. Блоки сцены
  for (let i = 0; i < S.allBlocks.length; i++) {
    const b = S.allBlocks[i];
    if (!b || b.isDisabled || b._depletedDisabled) continue;
    const hasAny =
      Boolean(b._frozenFromLiquid) ||
      Boolean(b._seTintApplied) ||
      Boolean(b._charred) ||
      (b.effectSource && b.effectSource !== 'none') ||
      (b.statusEffects && (b.statusEffects.poison?.stacks > 0 || b.statusEffects.burn?.stacks > 0 || b.statusEffects.freeze?.stacks > 0)) ||
      (prof.passiveFreezeRate > 0 && b.matterState === 'liquid') ||
      (prof.passiveBurnRate > 0 && b.isFlammable && !b._burnedOut);
    if (!hasAny) continue;
    tickTargetStatusEffects(b, dt, prof);
  }

  // 4. Предметы в мире
  for (let i = S.worldItems.length - 1; i >= 0; i--) {
    const wi = S.worldItems[i];
    if (!wi || wi.isDisabled) continue;
    tickTargetStatusEffects(wi, dt, prof);
    if (wi._burnedOutItem) {
      if (wi.group) scene.remove(wi.group);
      if (wi.tag) scene.remove(wi.tag);
      S.worldItems.splice(i, 1);
    }
  }

  // 5. Ледяные оболочки с трещинами для удалённых игроков в мультиплеере
  const remotes = Object.values(S.remotePlayers || {});
  for (let i = 0; i < remotes.length; i++) {
    const rem = remotes[i];
    if (!rem || !rem.rig?.g?.visible) continue;
    if (rem._iceHitShake > 0) rem._iceHitShake = Math.max(0, rem._iceHitShake - dt);
    if ((rem.freezeStacks || 0) > 0) {
      renderIceShellForTarget(rem, rem.freezeStacks);
    } else if (rem._iceHitCount) {
      rem._iceHitCount = 0;
    }
  }

  // 6. Физика 3D-осколков льда и разбитых замороженных тел
  updateFrozenShardsRuntime(dt);

  // Скрываем неиспользованные ледяные кубы из пула
  for (let i = _icePoolCursor; i < _iceCubePool.length; i++) {
    _iceCubePool[i].visible = false;
  }
  updatePlayerStatusHUD();
}

export function resetAllStatusEffectsRuntime() {
  if (S.weatherRuntime) {
    S.weatherRuntime.tempOffset = 0;
    S.weatherRuntime.duration = 0;
    S.weatherRuntime.effectiveTemp = getBaseWorldTemperatureKey();
  }
  clearAllStatusEffectVisuals();
  if (S.player) clearTargetStatusEffects(S.player);
  for (let i = 0; i < S.customNPCs.length; i++) {
    if (S.customNPCs[i]) clearTargetStatusEffects(S.customNPCs[i]);
  }
  for (let i = 0; i < S.allBlocks.length; i++) {
    const b = S.allBlocks[i];
    if (!b) continue;
    clearTargetStatusEffects(b);
    if (b._burnedOut) {
      b._burnedOut = false;
      b._charred = false;
      b._charredSmokeTimer = 0;
      b.fireHp = b.maxFireHp || 100;
      restoreStatusTint(b);
    }
  }
  for (let i = 0; i < S.worldItems.length; i++) {
    if (S.worldItems[i]) clearTargetStatusEffects(S.worldItems[i]);
  }
}

let _lastStatusHudSig = '';

export function updatePlayerStatusHUD() {
  const wrap = $('statusEffectsHUD');
  if (!wrap) return;

  if (S.state !== 'play' || !S.player || S.playerDead) {
    if (!wrap.hidden) wrap.hidden = true;
    _lastStatusHudSig = '';
    return;
  }

  const p = S.player;
  const pSt = getEffectStacks(p, 'poison');
  const bSt = getEffectStacks(p, 'burn');
  const fSt = getEffectStacks(p, 'freeze');
  const nSt = getMinorEffectStacks(p, 'nausea');
  const wSt = getMinorEffectStacks(p, 'warmth');
  const cSt = getMinorEffectStacks(p, 'chill');
  const wetAmt = Math.round(getWetness(p));
  const wetTier = wetAmt > 50 ? 2 : (wetAmt >= 5 ? 1 : 0);
  const wetType = getWetnessLiquidType(p);
  const oxPct = Math.round(clamp(p.oxygen ?? MAX_OXYGEN, 0, MAX_OXYGEN));
  const showOx = oxPct < 99;
  const globalC = S.weatherRuntime?.globalTempC ?? 15;
  const localC = S.weatherRuntime?.localTempC ?? globalC;
  const shelter = S.weatherRuntime?.playerShelter || 'open';
  const phase = S.weatherRuntime?.phase || 'none';
  const phaseLabel = S.weatherRuntime?.phaseLabel || '';

  const gStr = formatTempC(globalC);
  const lStr = formatTempC(localC);
  const godOn = isPlayerGodModeActive(p);
  const sig = `${godOn ? 1 : 0}|${pSt}|${bSt}|${fSt}|${nSt}|${wSt}|${cSt}|${showOx ? Math.floor(oxPct / 2) : 100}|${wetTier}:${Math.floor(wetAmt / 10)}:${wetType}|${gStr}|${lStr}|${shelter}|${phase}`;
  if (sig === _lastStatusHudSig) return;
  _lastStatusHudSig = sig;

  const pills = [];
  if (godOn) {
    pills.push(`<div class="se-pill" style="border-color:#ffd700;color:#ffe066;background:rgba(255,215,0,0.18)">👑 <b>РЕЖИМ БОГА [F9]</b></div>`);
  }
  if (pSt > 0) {
    pills.push(`<div class="se-pill se-poison">☠️ Отравление <b>x${pSt}</b></div>`);
  } else if (nSt > 0) {
    pills.push(`<div class="se-pill se-nausea">🤢 Тошнота <b>x${nSt}/5</b></div>`);
  }
  if (bSt > 0) {
    pills.push(`<div class="se-pill se-burn">🔥 Горение <b>x${bSt}</b></div>`);
  } else if (wSt > 0) {
    pills.push(`<div class="se-pill se-warmth">🥵 Тепло <b>x${wSt}/5</b></div>`);
  }
  if (fSt > 0) {
    pills.push(`<div class="se-pill se-freeze">❄️ Заморозка <b>x${fSt}</b></div>`);
  } else if (cSt > 0) {
    pills.push(`<div class="se-pill se-chill">🥶 Холодно <b>x${cSt}/5</b></div>`);
  }
  if (showOx) {
    const lowCls = oxPct <= 25 ? ' se-oxygen-low' : '';
    pills.push(`<div class="se-pill se-oxygen${lowCls}">🫧 Воздух <b>${oxPct}%</b></div>`);
  }
  if (wetTier > 0) {
    const liqTag = wetType === 'blood' ? '🩸'
      : wetType === 'acid' ? '🧪'
      : (wetTier === 2 ? '💦' : '💧');
    const wetWord = wetTier === 2 ? 'Промокший' : 'Мокрый';
    const extraCls = wetType === 'blood' ? ' se-wet-blood' : (wetType === 'acid' ? ' se-wet-acid' : '');
    pills.push(`<div class="se-pill se-wet${extraCls}">${liqTag} ${wetWord} <b>${wetAmt}%</b></div>`);
  }

  // Две шкалы температуры в °C: глобальная (мир) и локальная (вокруг игрока + укрытие)
  const gCls = globalC <= -10 ? ' se-temp-cold' : (globalC >= 20 ? ' se-temp-hot' : '');
  const lCls = localC <= -10 ? ' se-temp-cold' : (localC >= 20 ? ' se-temp-hot' : '');
  const shIco = shelter === 'enclosed' ? '🏠' : (shelter === 'roofed' ? '☂️' : '📍');
  pills.push(`<div class="se-pill se-temp${gCls}">🌍 Мир <b>${gStr}</b></div>`);
  pills.push(`<div class="se-pill se-temp se-temp-local${lCls}">${shIco} Здесь <b>${lStr}</b></div>`);

  if (phase !== 'none' && phaseLabel) {
    pills.push(`<div class="se-pill se-temp">${phaseLabel}</div>`);
  }

  if (pills.length === 0) {
    wrap.hidden = true;
    wrap.innerHTML = '';
  } else {
    wrap.hidden = false;
    wrap.innerHTML = pills.join('');
  }
}