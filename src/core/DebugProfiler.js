// src/core/DebugProfiler.js
import { S, $, clamp } from './State.js';
import { renderer, scene, sun } from './SceneManager.js';

const _DP_HISTORY_LEN = 180;
const _DP_UI_INTERVAL_MS = 220;
const _DP_SPIKE_THRESHOLD_MS = 33.4;
const _DP_MAX_SPIKES = 12;

const _DP_SECTION_META = {
  render:         { label: 'WebGL Render',     color: '#38bdf8' },
  playerPhys:     { label: 'Физика игрока',    color: '#22c55e' },
  dynamicBlocks:  { label: 'Динам. блоки',     color: '#f59e0b' },
  npcs:           { label: 'ИИ NPC и A*',      color: '#f97316' },
  scripts:        { label: 'DebiX Script',     color: '#a855f7' },
  surfaceWeather: { label: 'Лужи и Снег',      color: '#06b6d4' },
  water:          { label: 'Вода и Океан',     color: '#0ea5e9' },
  weather:        { label: 'Погода и Облака',  color: '#60a5fa' },
  statusEffects:  { label: 'Статусы',          color: '#10b981' },
  media:          { label: 'Медиа / Экраны',   color: '#ec4899' },
  particles:      { label: 'Частицы',          color: '#fbbf24' },
  lights:         { label: 'Свет / PointPool', color: '#fde047' },
  projectiles:    { label: 'Снаряды и Лут',    color: '#ef4444' },
  blocksLogic:    { label: 'Логика блоков',    color: '#14b8a6' },
  constraints:    { label: 'Верёвки / Сварка', color: '#fb923c' },
  camera:         { label: 'Камера и Фильтр',  color: '#94a3b8' },
  pets:           { label: 'Питомцы',          color: '#c084fc' },
  multiplayer:    { label: 'Мультиплеер',      color: '#6366f1' },
  audio:          { label: 'Звук (WebAudio)',  color: '#84cc16' },
  foliage:        { label: 'Растительность / Ворс', color: '#4ade80' }
};

let _dpEnabled = false;
let _dpCompact = false;
let _dpPaused = false;
let _dpActiveTab = 'overview'; // 'overview' | 'bottlenecks' | 'spikes'

let _dpRootEl = null;
let _dpCanvas = null;
let _dpCtx = null;
let _dpMiniCanvas = null;
let _dpMiniCtx = null;

// Кольцевые буферы без аллокаций в игровом цикле
const _dpHistFrameMs = new Float32Array(_DP_HISTORY_LEN);
const _dpHistCpuMs = new Float32Array(_DP_HISTORY_LEN);
const _dpHistRenderMs = new Float32Array(_DP_HISTORY_LEN);
const _dpSortTmp = new Float32Array(_DP_HISTORY_LEN);
let _dpHistIdx = 0;
let _dpHistCount = 0;

let _dpPrevFrameNow = 0;
let _dpFrameStartNow = 0;
let _dpLastUiUpdateAt = 0;
let _dpFpsEma = 60;
let _dpFrameMsEma = 16.6;
let _dpCpuMsEma = 2.0;
let _dpRenderMsEma = 2.0;
let _dpOnePercentLow = 60;
let _dpMaxFrameMsWindow = 16.6;

// Суммы времени подсистем за текущий кадр и сглаженные EMA
const _dpFrameSec = Object.create(null);
const _dpEmaSec = Object.create(null);
const _dpPeakSec = Object.create(null);

// Профилировщик пользовательских скриптов DebiX Script
const _dpScriptStats = new Map(); // key -> { label, hook, emaMs, maxMs, calls, lastFrameMs }

// WebGL / Свет / Детектор утечек GPU-памяти
const _dpRenderInfo = {
  calls: 0,
  triangles: 0,
  points: 0,
  lines: 0,
  geometries: 0,
  textures: 0,
  programs: 0
};
const _dpLightStats = { active: 0, candidates: 0, max: 12 };
const _dpMemLeakTrack = {
  lastSampleAt: 0,
  prevGeo: 0,
  prevTex: 0,
  geoGrowStreak: 0,
  texGrowStreak: 0
};

// Захваченные фризы и результат глубокого скана сцены
const _dpSpikes = [];
let _dpLastDeepScan = null;
let _dpOrigPixelRatio = null;
let _dpIgnoreSpikeFrames = 0;

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { _dpIgnoreSpikeFrames = 4; });
}
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => { _dpIgnoreSpikeFrames = 4; });
  window.addEventListener('blur', () => { _dpIgnoreSpikeFrames = 4; });
}

function _dpEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function isDebugProfilerActive() {
  return _dpEnabled;
}

export function debugBegin(sectionKey) {
  if (!_dpEnabled) return 0;
  return performance.now();
}

export function debugEnd(sectionKey, t0) {
  if (!_dpEnabled || !t0) return;
  const elapsed = performance.now() - t0;
  _dpFrameSec[sectionKey] = (_dpFrameSec[sectionKey] || 0) + elapsed;
}

export function debugSetLightStats(active, candidates, max = 12) {
  _dpLightStats.active = active || 0;
  _dpLightStats.candidates = candidates || 0;
  _dpLightStats.max = max || 12;
}

export function debugRecordRenderStats() {
  if (!_dpEnabled || !renderer || !renderer.info) return;
  const ri = renderer.info;
  _dpRenderInfo.calls = ri.render?.calls || 0;
  _dpRenderInfo.triangles = ri.render?.triangles || 0;
  _dpRenderInfo.points = ri.render?.points || 0;
  _dpRenderInfo.lines = ri.render?.lines || 0;
  _dpRenderInfo.geometries = ri.memory?.geometries || 0;
  _dpRenderInfo.textures = ri.memory?.textures || 0;
  _dpRenderInfo.programs = Array.isArray(ri.programs) ? ri.programs.length : 0;
}

export function debugRecordScriptSample(ownerLabel, scriptName, hookName, ms) {
  if (!_dpEnabled) return;
  const key = `${ownerLabel || 'Obj'}::${scriptName || 'Script'}::${hookName || 'tick'}`;
  let entry = _dpScriptStats.get(key);
  if (!entry) {
    if (_dpScriptStats.size >= 64) {
      const firstKey = _dpScriptStats.keys().next().value;
      if (firstKey) _dpScriptStats.delete(firstKey);
    }
    entry = {
      owner: String(ownerLabel || 'Объект').slice(0, 22),
      name: String(scriptName || 'Скрипт').slice(0, 22),
      hook: String(hookName || 'tick'),
      emaMs: ms,
      maxMs: ms,
      lastFrameMs: ms,
      calls: 1,
      lastSeenAt: performance.now()
    };
    _dpScriptStats.set(key, entry);
  } else {
    entry.emaMs = entry.emaMs * 0.85 + ms * 0.15;
    if (ms > entry.maxMs) entry.maxMs = ms;
    entry.lastFrameMs = ms;
    entry.calls++;
    entry.lastSeenAt = performance.now();
  }
}

export function debugBeginFrame(now) {
  if (!_dpEnabled) return;
  _dpFrameStartNow = performance.now();
  if (_dpPrevFrameNow === 0) {
    _dpPrevFrameNow = now || _dpFrameStartNow;
  }
  for (const k in _dpFrameSec) {
    _dpFrameSec[k] = 0;
  }
}

export function debugEndFrame(now) {
  if (!_dpEnabled) return;
  const endNow = performance.now();
  const stamp = now || endNow;
  const frameMs = clamp(stamp - _dpPrevFrameNow, 0.1, 1000);
  _dpPrevFrameNow = stamp;

  const cpuMs = Math.max(0, endNow - _dpFrameStartNow);
  const renderMs = _dpFrameSec.render || 0;

    if (!_dpPaused) {
      if (_dpIgnoreSpikeFrames > 0) _dpIgnoreSpikeFrames--;
      const isWindowPause =
        _dpIgnoreSpikeFrames > 0 ||
        (typeof document !== 'undefined' && document.hidden) ||
        (frameMs > 120 && cpuMs < Math.max(25, frameMs * 0.25));

      if (!isWindowPause) {
        const instFps = 1000 / Math.max(1, frameMs);
        _dpFpsEma = _dpFpsEma * 0.88 + instFps * 0.12;
        _dpFrameMsEma = _dpFrameMsEma * 0.88 + frameMs * 0.12;
        _dpCpuMsEma = _dpCpuMsEma * 0.86 + cpuMs * 0.14;
        _dpRenderMsEma = _dpRenderMsEma * 0.86 + renderMs * 0.14;

        _dpHistFrameMs[_dpHistIdx] = frameMs;
        _dpHistCpuMs[_dpHistIdx] = cpuMs;
        _dpHistRenderMs[_dpHistIdx] = renderMs;
        _dpHistIdx = (_dpHistIdx + 1) % _DP_HISTORY_LEN;
        if (_dpHistCount < _DP_HISTORY_LEN) _dpHistCount++;
      }

      for (const k in _dpFrameSec) {
        const v = _dpFrameSec[k] || 0;
        _dpEmaSec[k] = (_dpEmaSec[k] || 0) * 0.86 + v * 0.14;
        if (v > (_dpPeakSec[k] || 0)) _dpPeakSec[k] = v;
      }

      // Автозахват фриза (>33.4 мс), игнорируя паузы переключения вкладок/окон
      if (!isWindowPause && frameMs >= _DP_SPIKE_THRESHOLD_MS && _dpHistCount > 10) {
      const topParts = Object.entries(_dpFrameSec)
        .filter(([, v]) => v > 0.35)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, v]) => ({
          key: k,
          label: _DP_SECTION_META[k]?.label || k,
          ms: v
        }));

      const tStr = new Date().toLocaleTimeString('ru-RU', { hour12: false });
      _dpSpikes.unshift({
        time: tStr,
        frameMs,
        cpuMs,
        fps: Math.round(1000 / frameMs),
        mode: S.state,
        topParts
      });
      if (_dpSpikes.length > _DP_MAX_SPIKES) _dpSpikes.pop();
    }

    _dpDrawGraph();
  }

  if (endNow - _dpLastUiUpdateAt >= _DP_UI_INTERVAL_MS) {
    _dpLastUiUpdateAt = endNow;
    _dpRecomputePercentiles();
    _dpTrackGpuMemoryLeaks(endNow);
    _dpRenderUI();
  }
}

function _dpRecomputePercentiles() {
  if (_dpHistCount < 5) return;
  let maxV = 0;
  for (let i = 0; i < _dpHistCount; i++) {
    const v = _dpHistFrameMs[i];
    _dpSortTmp[i] = v;
    if (v > maxV) maxV = v;
  }
  const view = _dpSortTmp.subarray(0, _dpHistCount);
  view.sort();
  // 99-й перцентиль времени кадра -> 1% Low FPS
  const idx99 = Math.min(_dpHistCount - 1, Math.floor(_dpHistCount * 0.99));
  const p99Ms = Math.max(1, view[idx99]);
  _dpOnePercentLow = 1000 / p99Ms;
  _dpMaxFrameMsWindow = maxV;
}

function _dpTrackGpuMemoryLeaks(nowMs) {
  if (nowMs - _dpMemLeakTrack.lastSampleAt < 2500) return;
  _dpMemLeakTrack.lastSampleAt = nowMs;
  const g = _dpRenderInfo.geometries;
  const t = _dpRenderInfo.textures;

  if (_dpMemLeakTrack.prevGeo > 0 && g > _dpMemLeakTrack.prevGeo) {
    _dpMemLeakTrack.geoGrowStreak++;
  } else {
    _dpMemLeakTrack.geoGrowStreak = Math.max(0, _dpMemLeakTrack.geoGrowStreak - 1);
  }
  if (_dpMemLeakTrack.prevTex > 0 && t > _dpMemLeakTrack.prevTex) {
    _dpMemLeakTrack.texGrowStreak++;
  } else {
    _dpMemLeakTrack.texGrowStreak = Math.max(0, _dpMemLeakTrack.texGrowStreak - 1);
  }
  _dpMemLeakTrack.prevGeo = g;
  _dpMemLeakTrack.prevTex = t;
}

/* ---------- СБОР СТАТИСТИКИ СЦЕНЫ И АНАЛИЗАТОР СЛАБЫХ МЕСТ ---------- */

function _dpCollectSceneCounts() {
  let activeBlocks = 0;
  let dynamicBlocks = 0;
  let liquidBlocks = 0;
  let halosCount = 0;
  let mediaScreens = 0;
  let mediaSpeakers = 0;
  let particleEmitters = 0;
  let scriptedBlocks = 0;

  const blocks = S.allBlocks || [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.isDisabled || b._depletedDisabled) continue;
    activeBlocks++;
    if (b.isDynamicPhysics) dynamicBlocks++;
    if (b.matterState === 'liquid') liquidBlocks++;
    if (b.haloSprite && b.haloSprite.visible) halosCount++;
    if (b.components?.mediaScreen?.enabled) mediaScreens++;
    if (b.components?.soundEmitter?.enabled) mediaSpeakers++;
    if (b.particleData && b.particleData.enabled) particleEmitters++;
    if (b.components?.script?.enabled && b.scriptData?.enabled) scriptedBlocks++;
  }

  let activeNpcs = 0;
  let smartNpcs = 0;
  const npcs = S.customNPCs || [];
  for (let i = 0; i < npcs.length; i++) {
    const n = npcs[i];
    if (!n || n.isDisabled || n._deadCooldown > 0 || n._permanentlyDead) continue;
    activeNpcs++;
    if (n.aiModules?.navigation?.intelligence === 'smart') smartNpcs++;
  }

  let awakeItems = 0;
  const items = S.worldItems || [];
  for (let i = 0; i < items.length; i++) {
    const wi = items[i];
    if (wi && !wi.isDisabled && !wi._physSleep) awakeItems++;
  }

  let ropes = 0;
  let welds = 0;
  const constr = S.physicsConstraints || [];
  for (let i = 0; i < constr.length; i++) {
    if (constr[i]?.type === 'rope') ropes++;
    else if (constr[i]?.type === 'weld') welds++;
  }

  return {
    totalBlocks: blocks.length,
    activeBlocks,
    dynamicBlocks,
    liquidBlocks,
    halosCount,
    mediaScreens,
    mediaSpeakers,
    particleEmitters,
    scriptedBlocks,
    totalNpcs: npcs.length,
    activeNpcs,
    smartNpcs,
    worldItems: items.length,
    awakeItems,
    projectiles: (S.activeProjectiles || []).length,
    ropes,
    welds
  };
}

function _dpAnalyzeBottlenecks(counts) {
  const issues = [];
  const fps = _dpFpsEma;
  const frameMs = _dpFrameMsEma;
  const cpuMs = _dpCpuMsEma;
  const renderMs = _dpRenderMsEma;

  // 1. Классификация главного упора: CPU vs GPU
  if (fps < 52 && frameMs > 18) {
    if (cpuMs > frameMs * 0.62) {
      const sorted = Object.entries(_dpEmaSec).sort((a, b) => b[1] - a[1]);
      const top1 = sorted[0];
      const topLabel = top1 ? `${_DP_SECTION_META[top1[0]]?.label || top1[0]} (${top1[1].toFixed(1)} мс)` : 'JS-логика';
      issues.push({
        sev: fps < 30 ? 'crit' : 'warn',
        title: `Упор в процессор (CPU): ${cpuMs.toFixed(1)} мс/кадр`,
        detail: `Главный потребитель — ${topLabel}.`
      });
    } else {
      issues.push({
        sev: fps < 30 ? 'crit' : 'warn',
        title: 'Упор в видеокарту (GPU / Заливка / Тени)',
        detail: `JS занимает лишь ${cpuMs.toFixed(1)} мс из ${frameMs.toFixed(1)} мс. Попробуй временно выключить Тени или снизить PixelRatio ниже.`
      });
    }
  }

  // 2. Draw Calls и треугольники WebGL
  if (_dpRenderInfo.calls >= 450) {
    issues.push({
      sev: 'crit',
      title: `Слишком много Draw Calls: ${_dpRenderInfo.calls}`,
      detail: 'Большое число отдельных мешей/частей (.bbmodel, аксессуары, верёвки) перегружает WebGL. Объединяй декор или отключай лишние объекты.'
    });
  } else if (_dpRenderInfo.calls >= 240) {
    issues.push({
      sev: 'warn',
      title: `Повышенные Draw Calls: ${_dpRenderInfo.calls}`,
      detail: 'Рекомендуется держать ниже 220 для стабильных 60 FPS на слабых ПК.'
    });
  }

  if (_dpRenderInfo.triangles >= 300000) {
    issues.push({
      sev: 'crit',
      title: `Высокая геометрия: ${(_dpRenderInfo.triangles / 1000).toFixed(0)}K треугольников`,
      detail: 'Проверь сферы, торы и тяжёлые .bbmodel через «Сканировать сцену».'
    });
  } else if (_dpRenderInfo.triangles >= 140000) {
    issues.push({
      sev: 'warn',
      title: `Много треугольников: ${(_dpRenderInfo.triangles / 1000).toFixed(0)}K`,
      detail: 'В сочетании с PCFSoftShadowMap это может сажать FPS.'
    });
  }

  // 3. Подозрение на утечку GPU-памяти (geometries / textures)
  if (_dpMemLeakTrack.geoGrowStreak >= 4) {
    issues.push({
      sev: 'crit',
      title: `Возможная утечка геометрий GPU (${_dpRenderInfo.geometries})`,
      detail: 'Счётчик renderer.info.memory.geometries непрерывно растёт. Проверь dispose() в эффектах, верёвках или скайбоксе.'
    });
  }
  if (_dpMemLeakTrack.texGrowStreak >= 4) {
    issues.push({
      sev: 'crit',
      title: `Возможная утечка текстур GPU (${_dpRenderInfo.textures})`,
      detail: 'Счётчик renderer.info.memory.textures непрерывно растёт. Проверь CanvasTexture / VideoTexture / теги.'
    });
  }

  // 4. Тяжёлые подсистемы
  if ((_dpEmaSec.dynamicBlocks || 0) > 3.2) {
    issues.push({
      sev: (_dpEmaSec.dynamicBlocks || 0) > 6 ? 'crit' : 'warn',
      title: `Тяжёлая физика блоков: ${(_dpEmaSec.dynamicBlocks || 0).toFixed(1)} мс`,
      detail: `Активно ${counts.dynamicBlocks} динам. блоков и ${counts.ropes} верёвок. Проверка коллизий O(N²) растёт квадратично.`
    });
  }

  if ((_dpEmaSec.npcs || 0) > 3.5 || counts.activeNpcs > 25) {
    issues.push({
      sev: (_dpEmaSec.npcs || 0) > 6.5 ? 'crit' : 'warn',
      title: `Высокая нагрузка ИИ NPC: ${(_dpEmaSec.npcs || 0).toFixed(1)} мс`,
      detail: `Активно ${counts.activeNpcs} NPC (умных с A*: ${counts.smartNpcs}). Упрости интеллект фоновым ботам на "Глупый".`
    });
  }

  const weatherMs = (_dpEmaSec.weather || 0) + (_dpEmaSec.surfaceWeather || 0);
  if (weatherMs > 3.2) {
    issues.push({
      sev: weatherMs > 6 ? 'crit' : 'warn',
      title: `Нагрузка от погоды и луж/снега: ${weatherMs.toFixed(1)} мс`,
      detail: 'Отключение накопления «Лужи и снег» в настройках мира снизит пересборку батчей.'
    });
  }

  if ((_dpEmaSec.media || 0) > 2.8) {
    issues.push({
      sev: 'warn',
      title: `Нагрузка медиа-системы: ${(_dpEmaSec.media || 0).toFixed(1)} мс`,
      detail: `Экранов: ${counts.mediaScreens}, колонок: ${counts.mediaSpeakers}. Отключи Ambilight или Audio Occlusion у второстепенных объектов.`
    });
  }

  if ((_dpEmaSec.scripts || 0) > 2.2) {
    const worstScr = Array.from(_dpScriptStats.values()).sort((a, b) => b.emaMs - a.emaMs)[0];
    issues.push({
      sev: (_dpEmaSec.scripts || 0) > 4.5 ? 'crit' : 'warn',
      title: `Тяжёлые скрипты DebiX Script: ${(_dpEmaSec.scripts || 0).toFixed(1)} мс`,
      detail: worstScr
        ? `Самый тяжёлый: «${worstScr.name}» на ${worstScr.owner} (${worstScr.emaMs.toFixed(2)} мс).`
        : 'Оптимизируй циклы в onTick / onWorldTick.'
    });
  }

  if (_dpLightStats.candidates > _dpLightStats.max) {
    issues.push({
      sev: 'info',
      title: `Пул PointLight переполнен (${_dpLightStats.candidates}/${_dpLightStats.max})`,
      detail: `Дальние лампы отсекаются пулом. У части объектов лучше использовать режим «Визуальный неон».`
    });
  }

  if (counts.halosCount > 40) {
    issues.push({
      sev: 'warn',
      title: `Много спрайтов гало: ${counts.halosCount}`,
      detail: 'Перекрывающиеся прозрачные спрайты создают overdraw на GPU.'
    });
  }

  if (issues.length === 0) {
    issues.push({
      sev: 'ok',
      title: 'Узких мест не обнаружено',
      detail: `Кадр стабилен (${Math.round(fps)} FPS, ${_dpRenderInfo.calls} draw calls, CPU ${cpuMs.toFixed(1)} мс).`
    });
  }

  return issues;
}

function _dpCountObjectTriangles(obj3d) {
  let tris = 0;
  let meshes = 0;
  let shadowCasters = 0;
  if (!obj3d) return { tris, meshes, shadowCasters };
  obj3d.traverse(ch => {
    if (!ch.visible) return;
    if (ch.isMesh && ch.geometry) {
      meshes++;
      if (ch.castShadow) shadowCasters++;
      const geo = ch.geometry;
      if (geo.index) tris += Math.floor(geo.index.count / 3);
      else if (geo.attributes?.position) tris += Math.floor(geo.attributes.position.count / 3);
    }
  });
  return { tris, meshes, shadowCasters };
}

function _dpRunDeepSceneScan() {
  const entries = [];
  let totalSceneMeshes = 0;
  let totalShadowMeshes = 0;
  let totalTransparent = 0;

  scene.traverse(ch => {
    if (!ch.visible) return;
    if (ch.isMesh) {
      totalSceneMeshes++;
      if (ch.castShadow) totalShadowMeshes++;
      const mats = Array.isArray(ch.material) ? ch.material : [ch.material];
      if (mats.some(m => m && m.transparent)) totalTransparent++;
    }
  });

  for (let i = 0; i < (S.allBlocks || []).length; i++) {
    const b = S.allBlocks[i];
    if (!b || b.isDisabled || b._depletedDisabled || !b.m) continue;
    const st = _dpCountObjectTriangles(b.m);
    if (st.tris > 0 || st.meshes > 1) {
      entries.push({
        kind: b.shape === 'bbmodel' ? '📦 BBModel' : '🧱 Блок',
        name: b.label || b.id,
        tris: st.tris,
        meshes: st.meshes,
        extra: b.isDynamicPhysics ? 'Rigidbody' : (b.components?.mediaScreen?.enabled ? 'Экран' : b.shape)
      });
    }
  }

  for (let i = 0; i < (S.customNPCs || []).length; i++) {
    const n = S.customNPCs[i];
    if (!n || n.isDisabled || n._deadCooldown > 0 || !n.rig?.g) continue;
    const st = _dpCountObjectTriangles(n.rig.g);
    entries.push({
      kind: '🤖 NPC',
      name: n.name || n.id,
      tris: st.tris,
      meshes: st.meshes,
      extra: n.aiModules?.navigation?.intelligence === 'smart' ? 'Smart A*' : 'Dumb'
    });
  }

  for (let i = 0; i < (S.queueLine || []).length; i++) {
    const q = S.queueLine[i];
    if (!q || !q.rig?.g) continue;
    const st = _dpCountObjectTriangles(q.rig.g);
    entries.push({
      kind: q.isP ? '🧑 Игрок' : '🧍 Очередь',
      name: q.name || q.id,
      tris: st.tris,
      meshes: st.meshes,
      extra: q._lodShadow === false ? 'LOD-NoShadow' : 'Shadow'
    });
  }

  for (let i = 0; i < (S.worldItems || []).length; i++) {
    const wi = S.worldItems[i];
    if (!wi || wi.isDisabled || !wi.group) continue;
    const st = _dpCountObjectTriangles(wi.group);
    entries.push({
      kind: '🗡️ Предмет',
      name: wi.item?.name || wi.id,
      tris: st.tris,
      meshes: st.meshes,
      extra: wi._physSleep ? 'Sleep' : 'Active'
    });
  }

  entries.sort((a, b) => (b.tris - a.tris) || (b.meshes - a.meshes));

  _dpLastDeepScan = {
    scannedAt: new Date().toLocaleTimeString('ru-RU', { hour12: false }),
    totalSceneMeshes,
    totalShadowMeshes,
    totalTransparent,
    topHeavy: entries.slice(0, 7)
  };
  _dpRenderUI();
}

function _dpBuildClipboardReport() {
  const counts = _dpCollectSceneCounts();
  const issues = _dpAnalyzeBottlenecks(counts);
  const topSubs = Object.entries(_dpEmaSec)
    .filter(([, v]) => v > 0.05)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `  - ${_DP_SECTION_META[k]?.label || k}: ${v.toFixed(2)} ms (peak ${(_dpPeakSec[k] || 0).toFixed(1)} ms)`)
    .join('\n');

  const topScripts = Array.from(_dpScriptStats.values())
    .sort((a, b) => b.emaMs - a.emaMs)
    .slice(0, 5)
    .map(s => `  - ${s.name} [${s.owner}.${s.hook}]: ${s.emaMs.toFixed(2)} ms (max ${s.maxMs.toFixed(2)} ms)`)
    .join('\n');

  const spikesTxt = _dpSpikes.slice(0, 5)
    .map(sp => `  - [${sp.time}] ${sp.frameMs.toFixed(1)} ms (${sp.fps} FPS) | ${sp.topParts.map(p => `${p.label}: ${p.ms.toFixed(1)}ms`).join(', ') || 'GPU/GC'}`)
    .join('\n');

  const mem = performance.memory
    ? `${(performance.memory.usedJSHeapSize / 1048576).toFixed(1)} / ${(performance.memory.jsHeapSizeLimit / 1048576).toFixed(0)} MB`
    : 'N/A';

  return [
    `=== DebiX Performance Report (${new Date().toLocaleString('ru-RU')}) ===`,
    `Mode: ${S.state} | Resolution: ${S.SW}x${S.SH} (DPR ${renderer.getPixelRatio().toFixed(2)}) | Shadows: ${renderer.shadowMap.enabled ? 'ON' : 'OFF'}`,
    `FPS: ${Math.round(_dpFpsEma)} | 1% Low: ${Math.round(_dpOnePercentLow)} | Frame: ${_dpFrameMsEma.toFixed(1)} ms (max ${_dpMaxFrameMsWindow.toFixed(1)} ms) | CPU: ${_dpCpuMsEma.toFixed(1)} ms | Render: ${_dpRenderMsEma.toFixed(1)} ms`,
    `WebGL: Calls=${_dpRenderInfo.calls}, Tris=${_dpRenderInfo.triangles}, Geo=${_dpRenderInfo.geometries}, Tex=${_dpRenderInfo.textures}, Prog=${_dpRenderInfo.programs}, PointLights=${_dpLightStats.active}/${_dpLightStats.candidates} (max ${_dpLightStats.max})`,
    `JS Heap: ${mem}`,
    `Scene: Blocks=${counts.activeBlocks}/${counts.totalBlocks} (Dyn:${counts.dynamicBlocks}, Liq:${counts.liquidBlocks}, Halo:${counts.halosCount}, Media:${counts.mediaScreens}/${counts.mediaSpeakers}), NPCs=${counts.activeNpcs}/${counts.totalNpcs} (Smart:${counts.smartNpcs}), Items=${counts.worldItems} (Awake:${counts.awakeItems}), Proj=${counts.projectiles}, Ropes=${counts.ropes}, Welds=${counts.welds}`,
    `Subsystems (EMA):\n${topSubs || '  (нет данных)'}`,
    topScripts ? `Top DebiX Scripts:\n${topScripts}` : '',
    `Diagnostics:\n${issues.map(i => `  - [${i.sev.toUpperCase()}] ${i.title}: ${i.detail}`).join('\n')}`,
    spikesTxt ? `Recent Spikes (>33.4ms):\n${spikesTxt}` : ''
  ].filter(Boolean).join('\n');
}

/* ---------- ОТРИСОВКА ГРАФИКА (CANVAS) И ИНТЕРФЕЙСА ---------- */

function _dpDrawGraph() {
  const ctx = _dpCompact ? _dpMiniCtx : _dpCtx;
  const cvEl = _dpCompact ? _dpMiniCanvas : _dpCanvas;
  if (!ctx || !cvEl) return;

  const w = cvEl.width;
  const h = cvEl.height;
  ctx.clearRect(0, 0, w, h);

  // Фон
  ctx.fillStyle = 'rgba(8, 12, 22, 0.85)';
  ctx.fillRect(0, 0, w, h);

  // Масштаб по Y: 0..50 мс (или динамически выше, если стабильные лаги)
  const maxScaleMs = _dpMaxFrameMsWindow > 55 ? Math.min(120, Math.ceil(_dpMaxFrameMsWindow / 10) * 10) : 50;
  const yForMs = ms => h - clamp(ms / maxScaleMs, 0, 1) * (h - 6) - 3;

  // Опорные линии 60 FPS (16.67 мс) и 30 FPS (33.33 мс)
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;

  const y60 = yForMs(16.67);
  ctx.strokeStyle = 'rgba(34, 197, 94, 0.42)';
  ctx.beginPath();
  ctx.moveTo(0, y60);
  ctx.lineTo(w, y60);
  ctx.stroke();

  const y30 = yForMs(33.33);
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
  ctx.beginPath();
  ctx.moveTo(0, y30);
  ctx.lineTo(w, y30);
  ctx.stroke();
  ctx.restore();

  if (_dpHistCount < 2) return;

  const stepX = w / (_DP_HISTORY_LEN - 1);
  const startOffset = _DP_HISTORY_LEN - _dpHistCount;

  // 1. Заливка/столбцы JS CPU работы (фиолетово-голубой)
  ctx.beginPath();
  for (let i = 0; i < _dpHistCount; i++) {
    const idx = (_dpHistIdx - _dpHistCount + i + _DP_HISTORY_LEN) % _DP_HISTORY_LEN;
    const x = (startOffset + i) * stepX;
    const y = yForMs(_dpHistCpuMs[idx]);
    if (i === 0) ctx.moveTo(x, h);
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
  ctx.fill();

  // 2. Линия WebGL Render (синяя)
  if (!_dpCompact) {
    ctx.beginPath();
    for (let i = 0; i < _dpHistCount; i++) {
      const idx = (_dpHistIdx - _dpHistCount + i + _DP_HISTORY_LEN) % _DP_HISTORY_LEN;
      const x = (startOffset + i) * stepX;
      const y = yForMs(_dpHistRenderMs[idx]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  // 3. Основная кривая времени кадра (цвет зависит от нагрузки каждого сегмента)
  ctx.lineWidth = _dpCompact ? 1.6 : 1.9;
  for (let i = 1; i < _dpHistCount; i++) {
    const idx0 = (_dpHistIdx - _dpHistCount + i - 1 + _DP_HISTORY_LEN) % _DP_HISTORY_LEN;
    const idx1 = (_dpHistIdx - _dpHistCount + i + _DP_HISTORY_LEN) % _DP_HISTORY_LEN;
    const ms1 = _dpHistFrameMs[idx1];
    const x0 = (startOffset + i - 1) * stepX;
    const y0 = yForMs(_dpHistFrameMs[idx0]);
    const x1 = (startOffset + i) * stepX;
    const y1 = yForMs(ms1);

    ctx.strokeStyle = ms1 <= 18.5 ? '#22c55e' : (ms1 <= 33.4 ? '#f59e0b' : '#ef4444');
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  // Подписи шкалы (только в полном режиме)
  if (!_dpCompact) {
    ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.font = '700 9px monospace';
    ctx.fillText('60fps (16.7ms)', 4, Math.max(10, y60 - 3));
    if (y30 > 18) ctx.fillText('30fps (33.3ms)', 4, y30 - 3);
    ctx.fillText(`max ${maxScaleMs}ms`, w - 58, 11);
  }
}

function _dpEnsureDOM() {
  if (_dpRootEl) return _dpRootEl;
  const el = document.createElement('div');
  el.id = 'debixDebugOverlay';
  el.hidden = true;
  el.innerHTML = `
    <div class="dp-head" id="dpDragHandle" title="Перетащить окно · F8 скрыть · Shift+F8 мини-режим">
      <div class="dp-title">
        <span class="dp-dot"></span>
        <b>DEBUG PROFILER</b>
        <span class="dp-kbd">F8</span>
      </div>
      <div class="dp-head-btns">
        <button class="dp-hbtn" id="dpBtnPause" type="button" title="Пауза графика">⏸</button>
        <button class="dp-hbtn" id="dpBtnCompact" type="button" title="Мини-режим (Shift+F8)">_</button>
        <button class="dp-hbtn dp-close" id="dpBtnClose" type="button" title="Закрыть (F8)">✕</button>
      </div>
    </div>

    <div class="dp-mini-bar" id="dpMiniBar" hidden>
      <div class="dp-mini-nums">
        <b id="dpMiniFps">60 FPS</b>
        <span id="dpMiniMs">16.6ms</span>
        <span id="dpMiniDc">0 DC</span>
      </div>
      <canvas id="dpMiniCanvas" width="126" height="28"></canvas>
    </div>

    <div class="dp-full-body" id="dpFullBody">
      <div class="dp-kpi-row">
        <div class="dp-kpi">
          <span class="dp-kpi-lbl">FPS / 1% LOW</span>
          <b id="dpFpsVal" class="dp-ok">60 <small>/ 60</small></b>
        </div>
        <div class="dp-kpi">
          <span class="dp-kpi-lbl">FRAME / MAX</span>
          <b id="dpFrameVal">16.6 <small>ms</small></b>
        </div>
        <div class="dp-kpi">
          <span class="dp-kpi-lbl">CPU / RENDER</span>
          <b id="dpCpuVal">0.0 <small>/ 0.0ms</small></b>
        </div>
      </div>

      <div class="dp-graph-wrap">
        <canvas id="dpGraphCanvas" width="320" height="86"></canvas>
        <div class="dp-legend">
          <span><i style="background:#22c55e"></i>Frame ms</span>
          <span><i style="background:#38bdf8"></i>WebGL Render</span>
          <span><i style="background:rgba(56,189,248,0.45)"></i>JS CPU</span>
          <span id="dpHeapTxt" style="margin-left:auto">Heap: —</span>
        </div>
      </div>

      <div class="dp-gpu-strip" id="dpGpuStrip"></div>

      <div class="dp-tabs">
        <button class="dp-tab active" data-dptab="overview" type="button">📊 Подсистемы</button>
        <button class="dp-tab" data-dptab="bottlenecks" type="button">🔍 Узкие места</button>
        <button class="dp-tab" data-dptab="spikes" type="button">⚡ Фризы <span id="dpSpikeBadge">0</span></button>
      </div>

      <div class="dp-tab-content" id="dpTabContent"></div>

      <div class="dp-footer">
        <button class="dp-act-btn" id="dpBtnCopyReport" type="button" title="Скопировать полный отчёт производительности">📋 Отчёт</button>
        <button class="dp-act-btn" id="dpBtnResetPeaks" type="button" title="Сбросить пики и список фризов">↺ Сброс</button>
        <span class="dp-foot-hint">[TAB] курсор</span>
      </div>
    </div>
  `;

  document.body.appendChild(el);
  _dpRootEl = el;
  _dpCanvas = $('dpGraphCanvas');
  _dpCtx = _dpCanvas ? _dpCanvas.getContext('2d') : null;
  _dpMiniCanvas = $('dpMiniCanvas');
  _dpMiniCtx = _dpMiniCanvas ? _dpMiniCanvas.getContext('2d') : null;

  // Изоляция событий мыши и колеса от игрового канваса и Студии
  ['mousedown', 'pointerdown', 'mouseup', 'pointerup', 'click', 'wheel', 'contextmenu'].forEach(ev => {
    el.addEventListener(ev, e => e.stopPropagation());
  });

  // Перетаскивание панели за шапку
  const dragHandle = $('dpDragHandle');
  if (dragHandle) {
    let dragging = false;
    let ox = 0;
    let oy = 0;
    dragHandle.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = el.getBoundingClientRect();
      ox = e.clientX - rect.left;
      oy = e.clientY - rect.top;
      el.style.right = 'auto';
      el.style.left = rect.left + 'px';
      el.style.top = rect.top + 'px';
      dragHandle.setPointerCapture?.(e.pointerId);
    });
    dragHandle.addEventListener('pointermove', e => {
      if (!dragging) return;
      const nx = clamp(e.clientX - ox, 6, Math.max(6, window.innerWidth - el.offsetWidth - 6));
      const ny = clamp(e.clientY - oy, 6, Math.max(6, window.innerHeight - 48));
      el.style.left = nx + 'px';
      el.style.top = ny + 'px';
    });
    const endDrag = () => { dragging = false; };
    dragHandle.addEventListener('pointerup', endDrag);
    dragHandle.addEventListener('pointercancel', endDrag);
  }

  $('dpBtnClose').onclick = () => toggleDebugProfiler(false);
  $('dpBtnCompact').onclick = () => toggleDebugCompactMode();
  $('dpBtnPause').onclick = () => {
    _dpPaused = !_dpPaused;
    if (S.debugProfiler) S.debugProfiler.paused = _dpPaused;
    $('dpBtnPause').textContent = _dpPaused ? '▶' : '⏸';
    $('dpBtnPause').classList.toggle('active', _dpPaused);
  };
  $('dpBtnResetPeaks').onclick = () => {
    _dpSpikes.length = 0;
    _dpMaxFrameMsWindow = 16.6;
    for (const k in _dpPeakSec) _dpPeakSec[k] = 0;
    _dpScriptStats.clear();
    _dpMemLeakTrack.geoGrowStreak = 0;
    _dpMemLeakTrack.texGrowStreak = 0;
    _dpLastDeepScan = null;
    _dpRenderUI();
  };
  $('dpBtnCopyReport').onclick = async () => {
    const text = _dpBuildClipboardReport();
    try {
      await navigator.clipboard.writeText(text);
      const btn = $('dpBtnCopyReport');
      btn.textContent = '✅ Скопировано';
      setTimeout(() => { if (btn) btn.textContent = '📋 Отчёт'; }, 1400);
    } catch (_) {
      console.log(text);
      const btn = $('dpBtnCopyReport');
      btn.textContent = '📝 В консоли';
      setTimeout(() => { if (btn) btn.textContent = '📋 Отчёт'; }, 1400);
    }
  };

  el.querySelectorAll('[data-dptab]').forEach(btn => {
    btn.onclick = () => {
      _dpActiveTab = btn.dataset.dptab;
      if (S.debugProfiler) S.debugProfiler.activeTab = _dpActiveTab;
      el.querySelectorAll('[data-dptab]').forEach(b => b.classList.toggle('active', b === btn));
      _dpRenderUI();
    };
  });

  // Делегирование кнопок внутри вкладки «Узкие места»
  $('dpTabContent').addEventListener('click', e => {
    const actBtn = e.target.closest('[data-dpact]');
    if (!actBtn) return;
    const act = actBtn.dataset.dpact;
    if (act === 'deep_scan') {
      _dpRunDeepSceneScan();
    } else if (act === 'toggle_shadows') {
      const next = !renderer.shadowMap.enabled;
      renderer.shadowMap.enabled = next;
      if (sun) sun.castShadow = next;
      renderer.shadowMap.needsUpdate = true;
      _dpRenderUI();
    } else if (act === 'toggle_dpr') {
      if (_dpOrigPixelRatio === null) _dpOrigPixelRatio = renderer.getPixelRatio() || 1;
      const cur = renderer.getPixelRatio();
      renderer.setPixelRatio(cur > 1.05 ? 1.0 : Math.min(2, window.devicePixelRatio || 1));
      renderer.setSize(S.SW, S.SH);
      _dpRenderUI();
    }
  });

  return el;
}

function _dpRenderUI() {
  if (!_dpEnabled || !_dpRootEl) return;

  const fpsInt = Math.round(_dpFpsEma);
  const low1Int = Math.round(_dpOnePercentLow);
  const fpsCls = fpsInt >= 55 ? 'dp-ok' : (fpsInt >= 30 ? 'dp-warn' : 'dp-crit');

  if (_dpCompact) {
    const mf = $('dpMiniFps');
    if (mf) {
      mf.textContent = `${fpsInt} FPS`;
      mf.className = fpsCls;
    }
    const mm = $('dpMiniMs');
    if (mm) mm.textContent = `${_dpFrameMsEma.toFixed(1)}ms`;
    const mdc = $('dpMiniDc');
    if (mdc) mdc.textContent = `${_dpRenderInfo.calls} DC`;
    return;
  }

  const fpsEl = $('dpFpsVal');
  if (fpsEl) {
    fpsEl.className = fpsCls;
    fpsEl.innerHTML = `${fpsInt} <small>/ ${low1Int}</small>`;
  }
  const frEl = $('dpFrameVal');
  if (frEl) {
    frEl.innerHTML = `${_dpFrameMsEma.toFixed(1)} <small>/ ${_dpMaxFrameMsWindow.toFixed(0)}ms</small>`;
  }
  const cpuEl = $('dpCpuVal');
  if (cpuEl) {
    cpuEl.innerHTML = `${_dpCpuMsEma.toFixed(1)} <small>/ ${_dpRenderMsEma.toFixed(1)}ms</small>`;
  }

  const heapEl = $('dpHeapTxt');
  if (heapEl) {
    if (performance.memory && performance.memory.usedJSHeapSize) {
      const usedMb = (performance.memory.usedJSHeapSize / 1048576).toFixed(0);
      const limMb = (performance.memory.jsHeapSizeLimit / 1048576).toFixed(0);
      heapEl.textContent = `Heap: ${usedMb}/${limMb}MB`;
    } else {
      heapEl.textContent = `DPR: ${renderer.getPixelRatio().toFixed(2)}`;
    }
  }

  const counts = _dpCollectSceneCounts();

  const gpuEl = $('dpGpuStrip');
  if (gpuEl) {
    const trisK = _dpRenderInfo.triangles >= 1000
      ? `${(_dpRenderInfo.triangles / 1000).toFixed(1)}K`
      : `${_dpRenderInfo.triangles}`;
    gpuEl.innerHTML = `
      <span title="WebGL Draw Calls">DC:<b>${_dpRenderInfo.calls}</b></span>
      <span title="Треугольники в кадре">Tri:<b>${trisK}</b></span>
      <span title="Геометрии в GPU памяти">Geo:<b>${_dpRenderInfo.geometries}</b></span>
      <span title="Текстуры в GPU памяти">Tex:<b>${_dpRenderInfo.textures}</b></span>
      <span title="Активные PointLight из пула">💡<b>${_dpLightStats.active}/${_dpLightStats.max}</b></span>
      <span title="Блоки / NPC">🧱<b>${counts.activeBlocks}</b> 🤖<b>${counts.activeNpcs}</b></span>
    `;
  }

  const spBadge = $('dpSpikeBadge');
  if (spBadge) {
    spBadge.textContent = String(_dpSpikes.length);
    spBadge.className = _dpSpikes.length > 0 ? 'dp-badge-hot' : '';
  }

  const tabBox = $('dpTabContent');
  if (!tabBox) return;

  if (_dpActiveTab === 'overview') {
    const subs = Object.entries(_dpEmaSec)
      .filter(([, v]) => v >= 0.03)
      .sort((a, b) => b[1] - a[1]);

    const maxBarMs = Math.max(8, _dpFrameMsEma, subs[0]?.[1] || 1);
    const subsHTML = subs.length > 0
      ? subs.slice(0, 10).map(([k, ms]) => {
          const meta = _DP_SECTION_META[k] || { label: k, color: '#94a3b8' };
          const pct = clamp((ms / maxBarMs) * 100, 2, 100);
          const peak = _dpPeakSec[k] || ms;
          const valCls = ms > 4.5 ? 'dp-crit' : (ms > 2.0 ? 'dp-warn' : '');
          return `
            <div class="dp-sub-row">
              <div class="dp-sub-lbl">${meta.label}</div>
              <div class="dp-sub-track"><div class="dp-sub-fill" style="width:${pct.toFixed(1)}%;background:${meta.color}"></div></div>
              <div class="dp-sub-val ${valCls}" title="Пик: ${peak.toFixed(1)} мс">${ms.toFixed(2)}ms</div>
            </div>
          `;
        }).join('')
      : '<div class="dp-empty">Сбор данных о подсистемах...</div>';

    // Топ активных пользовательских скриптов за последние 4 секунды
    const nowMs = performance.now();
    const recentScripts = Array.from(_dpScriptStats.values())
      .filter(s => nowMs - s.lastSeenAt < 4000)
      .sort((a, b) => b.emaMs - a.emaMs)
      .slice(0, 4);

    const scrHTML = recentScripts.length > 0
      ? `<div class="dp-sec-hdr">🧩 Топ DebiX Script (мс/вызов)</div>` + recentScripts.map(s => `
          <div class="dp-scr-row">
            <span class="dp-scr-name">${_dpEsc(s.name)} <small>(${_dpEsc(s.owner)})</small></span>
            <b class="${s.emaMs > 1.5 ? 'dp-crit' : (s.emaMs > 0.5 ? 'dp-warn' : 'dp-ok')}">${s.emaMs.toFixed(2)}ms</b>
          </div>
        `).join('')
      : '';

    tabBox.innerHTML = `
      <div class="dp-sec-hdr">⏱️ Время подсистем (EMA · сглажено)</div>
      <div class="dp-sub-list">${subsHTML}</div>
      ${scrHTML}
      <div class="dp-counts-mini">
        Динам:<b>${counts.dynamicBlocks}</b> · Жидк:<b>${counts.liquidBlocks}</b> · Гало:<b>${counts.halosCount}</b> · Верёв:<b>${counts.ropes}</b> · Экраны:<b>${counts.mediaScreens}</b> · Лут:<b>${counts.awakeItems}/${counts.worldItems}</b>
      </div>
    `;
  } else if (_dpActiveTab === 'bottlenecks') {
    const issues = _dpAnalyzeBottlenecks(counts);
    const issuesHTML = issues.map(it => {
      const ico = it.sev === 'crit' ? '🔴' : (it.sev === 'warn' ? '🟡' : (it.sev === 'ok' ? '🟢' : '🔵'));
      return `
        <div class="dp-issue dp-sev-${it.sev}">
          <div class="dp-issue-t">${ico} ${_dpEsc(it.title)}</div>
          <div class="dp-issue-d">${_dpEsc(it.detail)}</div>
        </div>
      `;
    }).join('');

    const shadowsOn = Boolean(renderer.shadowMap?.enabled);
    const dpr = renderer.getPixelRatio();

    let scanHTML = '';
    if (_dpLastDeepScan) {
      const sc = _dpLastDeepScan;
      const rows = sc.topHeavy.map(o => `
        <div class="dp-scan-row">
          <span>${o.kind} <b>${_dpEsc(o.name)}</b> <small>(${_dpEsc(o.extra)})</small></span>
          <span>${o.tris}△ · ${o.meshes}m</span>
        </div>
      `).join('');
      scanHTML = `
        <div class="dp-sec-hdr">🔬 Скан (${sc.scannedAt}): мешей ${sc.totalSceneMeshes}, теней ${sc.totalShadowMeshes}, прозр. ${sc.totalTransparent}</div>
        <div class="dp-scan-list">${rows || '<div class="dp-empty">Тяжёлых объектов нет</div>'}</div>
      `;
    }

    tabBox.innerHTML = `
      <div class="dp-diag-actions">
        <button class="dp-act-btn dp-act-primary" data-dpact="deep_scan" type="button">🔬 Сканировать сцену</button>
        <button class="dp-act-btn ${shadowsOn ? '' : 'dp-act-off'}" data-dpact="toggle_shadows" type="button" title="A/B тест: отключить тени, чтобы проверить GPU-упор">🌑 Тени: ${shadowsOn ? 'ВКЛ' : 'ВЫКЛ'}</button>
        <button class="dp-act-btn" data-dpact="toggle_dpr" type="button" title="A/B тест разрешения рендера">🖥️ DPR: ${dpr.toFixed(1)}x</button>
      </div>
      <div class="dp-issue-list">${issuesHTML}</div>
      ${scanHTML}
    `;
  } else if (_dpActiveTab === 'spikes') {
    const spikesHTML = _dpSpikes.length > 0
      ? _dpSpikes.map(sp => {
          const partsStr = sp.topParts.length > 0
            ? sp.topParts.map(p => `<span>${_dpEsc(p.label)}: <b>${p.ms.toFixed(1)}ms</b></span>`).join(' · ')
            : '<span>GPU / Сборка мусора (GC) / Браузер</span>';
          return `
            <div class="dp-spike-card">
              <div class="dp-spike-top">
                <b class="dp-crit">${sp.frameMs.toFixed(1)} ms (${sp.fps} FPS)</b>
                <small>[${sp.time} · ${sp.mode}]</small>
              </div>
              <div class="dp-spike-parts">${partsStr}</div>
            </div>
          `;
        }).join('')
      : `<div class="dp-empty">✅ Фризов дольше ${_DP_SPIKE_THRESHOLD_MS} мс пока не зафиксировано.</div>`;

    tabBox.innerHTML = `
      <div class="dp-sec-hdr">⚡ Последние спайки (&gt; ${_DP_SPIKE_THRESHOLD_MS} мс)</div>
      <div class="dp-spike-list">${spikesHTML}</div>
    `;
  }
}

export function toggleDebugCompactMode(forceCompact = null) {
  _dpCompact = forceCompact !== null ? Boolean(forceCompact) : !_dpCompact;
  if (S.debugProfiler) S.debugProfiler.compact = _dpCompact;
  const el = _dpEnsureDOM();
  el.classList.toggle('is-compact', _dpCompact);
  const mini = $('dpMiniBar');
  const full = $('dpFullBody');
  if (mini) mini.hidden = !_dpCompact;
  if (full) full.hidden = _dpCompact;
  const btn = $('dpBtnCompact');
  if (btn) btn.textContent = _dpCompact ? '▢' : '_';
  _dpDrawGraph();
  _dpRenderUI();
}

export function toggleDebugProfiler(forceOpen = null) {
  const next = forceOpen !== null ? Boolean(forceOpen) : !_dpEnabled;
  _dpEnabled = next;
  if (S.debugProfiler) S.debugProfiler.enabled = next;

  const el = _dpEnsureDOM();
  el.hidden = !next;

  if (next) {
    _dpPrevFrameNow = performance.now();
    _dpLastUiUpdateAt = 0;
    toggleDebugCompactMode(_dpCompact);
  }
  return _dpEnabled;
}

export function initDebugProfiler() {
  if (!S.debugProfiler) {
    S.debugProfiler = { enabled: false, compact: false, paused: false, activeTab: 'overview' };
  }
  _dpEnabled = Boolean(S.debugProfiler.enabled);
  _dpCompact = Boolean(S.debugProfiler.compact);
  if (_dpEnabled) {
    toggleDebugProfiler(true);
  }
}