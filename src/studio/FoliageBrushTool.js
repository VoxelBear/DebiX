// src/studio/FoliageBrushTool.js
import { S, $, clamp, showBanner } from '../core/State.js';
import { cv, scene, camera } from '../core/SceneManager.js';
import { sfx } from '../core/AudioEngine.js';
import { ensureBlockComponents, syncBlockComponentsState, applyDefaultFoliageSurfaceOnce } from '../core/WorldRegistry.js';
import {
  FOLIAGE_PRESETS,
  BUILTIN_FOLIAGE_PREFABS,
  createDefaultFoliageData,
  ensureFoliageData,
  markFoliageDirty,
  rebuildAllSurfaceFoliage
} from '../core/SurfaceFoliage.js';
import {
  tControls,
  selBoxHelper,
  raycaster,
  mouseNDC,
  pushUndoState
} from './StudioController.js';
import { isBlockFoliageMatte } from '../core/TextureFactory.js';
import { renderInspectorUI } from './InspectorPanel.js';

const MAX_STAMPS_PER_BLOCK = 260;

export function createDefaultBrushSettings() {
  const base = createDefaultFoliageData('grass');
  return {
    active: false,
    mode: 'paint',          // 'paint' | 'erase' | 'height' | 'tint' | 'prefab' | 'eyedropper'
    radius: 2.2,            // Ширина / радиус кисти (м)
    strength: 0.85,         // Сила нажима (0.05..1.0)
    hardness: 0.65,         // Жёсткость краёв (0.05..1.0)
    frequency: 0.65,        // Частота / шаг штриха (0.1..1.0)
    maxSlopeDeg: 90,        // Макс. угол поверхности (90 = стены, 45 = только горизонталь/склоны)
    heightDelta: 0.35,      // Для режима 'height': + вырастить, - подстричь
    // Параметры рисуемого покрытия
    density: base.density,
    clumpSize: base.clumpSize,
    clumpSpread: base.clumpSpread,
    bladeWidth: base.bladeWidth,
    bladeHeight: base.bladeHeight,
    cornerRoundness: base.cornerRoundness,
    tipTaper: base.tipTaper,
    groundBlend: base.groundBlend,
    colorBase: base.colorBase,
    colorTip: base.colorTip,
    noiseEnabled: base.noiseEnabled,
    heightNoise: base.heightNoise,
    widthNoise: base.widthNoise,
    tiltNoise: base.tiltNoise,
    colorNoise: base.colorNoise,
    noiseScale: base.noiseScale,
    windStrength: base.windStrength,
    bendFlex: base.bendFlex,
    minCrushHeight: base.minCrushHeight,
    avoidObstacles: true,
    avoidMargin: 0.34,
    prefabFreqMult: 1.0,
    matchSurfaceColor: false,
    mixPrefabs: []
  };
}

export function ensureFoliageBrush() {
  if (!S.foliageBrush) {
    S.foliageBrush = createDefaultBrushSettings();
  }
  return S.foliageBrush;
}

export function isFoliageBrushActive() {
  return Boolean(S.state === 'edit' && !S.itemStudioOpen && S.foliageBrush?.active);
}

/* ---------- 3D-КУРСОР КИСТИ НА ПОВЕРХНОСТИ ---------- */

let _cursorGroup = null;
let _outerRing = null;
let _innerRing = null;
let _normalLine = null;
const _vUp = new THREE.Vector3(0, 1, 0);
const _vHitNorm = new THREE.Vector3();
const _vLastStrokePos = new THREE.Vector3();
let _hasLastStroke = false;
let _isPainting = false;

function ensureBrushCursorMesh() {
  if (_cursorGroup) return _cursorGroup;
  _cursorGroup = new THREE.Group();
  _cursorGroup.visible = false;
  _cursorGroup.renderOrder = 995;

  const mkCircle = (radius, colorHex, opacity) => {
    const pts = [];
    const segs = 48;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, 0.03, Math.sin(a) * radius));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      depthTest: false
    });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 996;
    line.userData.noCollider = true;
    return line;
  };

  _outerRing = mkCircle(1.0, 0x00e676, 0.95);
  _innerRing = mkCircle(1.0, 0x56f0ff, 0.65);

  const nGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0.03, 0),
    new THREE.Vector3(0, 0.55, 0)
  ]);
  _normalLine = new THREE.Line(
    nGeo,
    new THREE.LineBasicMaterial({ color: 0xffce3a, transparent: true, opacity: 0.9, depthTest: false })
  );
  _normalLine.renderOrder = 996;

  _cursorGroup.add(_outerRing, _innerRing, _normalLine);
  _cursorGroup.userData.noCollider = true;
  scene.add(_cursorGroup);
  return _cursorGroup;
}

function syncBrushCursorVisual(fb) {
  ensureBrushCursorMesh();
  const col = fb.mode === 'erase'
    ? 0xff4757
    : fb.mode === 'tint'
    ? 0xe056fd
    : fb.mode === 'height'
    ? 0xffce3a
    : fb.mode === 'eyedropper'
    ? 0x56f0ff
    : 0x00e676;
  _outerRing.material.color.setHex(col);
  _outerRing.scale.setScalar(fb.radius);
  _innerRing.scale.setScalar(Math.max(0.05, fb.radius * clamp(fb.hardness, 0.05, 0.98)));
}

export function hideFoliageBrushCursor() {
  if (_cursorGroup) _cursorGroup.visible = false;
  _isPainting = false;
  _hasLastStroke = false;
}

export function toggleFoliageBrush(forceState = null) {
  const fb = ensureFoliageBrush();
  const next = forceState !== null ? Boolean(forceState) : !fb.active;
  fb.active = next;

  const btn = $('btnFoliageBrush');
  if (btn) btn.classList.toggle('active', next);

  if (next) {
    tControls.detach();
    tControls.visible = false;
    tControls.enabled = false;
    selBoxHelper.visible = false;
    ensureBrushCursorMesh();
    syncBrushCursorVisual(fb);
    if ($('inspTypeBadge')) $('inspTypeBadge').textContent = '🖌️ Кисть ворса';
    showBanner('🖌️ Кисть растительности/ворса ВКЛ! [ЛКМ] Рисовать · [Alt+ЛКМ] Ластик · [Shift+Колесо] Размер · [Esc] Выход', '#00e676');
  } else {
    hideFoliageBrushCursor();
    if (S.state === 'edit') {
      tControls.visible = true;
      tControls.enabled = true;
    }
    if ($('inspTypeBadge')) $('inspTypeBadge').textContent = S.selectedRef ? '🧱 Объект' : '🌤️ Мир';
  }
  renderInspectorUI();
}

/* ---------- РЕЙКАСТ И НАНЕСЕНИЕ МАЗКА ---------- */

function raycastPaintableBlock(clientX, clientY) {
  const rect = cv.getBoundingClientRect();
  mouseNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  mouseNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.near = 0.05;
  raycaster.far = 260;
  raycaster.setFromCamera(mouseNDC, camera);

  const meshes = [];
  const blocks = S.allBlocks || [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || !b.m || !b.m.visible || b.isDisabled || b.editorHidden) continue;
    if (b.matterState === 'liquid' || b.matterState === 'gas') continue;
    if (b.components && !b.components.geometry?.enabled) continue;
    meshes.push(b.m);
  }
  const hits = raycaster.intersectObjects(meshes, false);
  if (hits.length === 0) return null;

  const hit = hits[0];
  const box = hit.object?.userData?.editorRef?.box;
  if (!box) return null;

  const faceNorm = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);
  const worldNorm = faceNorm.clone().transformDirection(box.m.matrixWorld).normalize();
  return { box, point: hit.point, worldNorm };
}

export function updateFoliageBrushCursor(clientX, clientY) {
  if (!isFoliageBrushActive()) return null;
  const fb = ensureFoliageBrush();
  const hit = raycastPaintableBlock(clientX, clientY);
  ensureBrushCursorMesh();

  if (!hit) {
    _cursorGroup.visible = false;
    return null;
  }

  // Проверка фильтра наклона поверхности
  const slopeDeg = THREE.MathUtils.radToDeg(Math.acos(clamp(hit.worldNorm.y, -1, 1)));
  if (slopeDeg > (fb.maxSlopeDeg ?? 90) + 1) {
    _cursorGroup.visible = false;
    return null;
  }

  _cursorGroup.visible = true;
  _cursorGroup.position.copy(hit.point);
  _cursorGroup.quaternion.setFromUnitVectors(_vUp, hit.worldNorm);
  syncBrushCursorVisual(fb);
  return hit;
}

function applyBrushStampAtHit(hit, forceErase = false) {
  if (!hit || !hit.box) return;
  const fb = ensureFoliageBrush();
  const box = hit.box;
  const activeMode = forceErase ? 'erase' : fb.mode;

  // Пипетка: копируем настройки покрытия с блока в кисть
  if (activeMode === 'eyedropper') {
    if (box.components?.foliage?.enabled && box.foliageData) {
      const fd = ensureFoliageData(box);
      const copyKeys = [
        'density', 'clumpSize', 'clumpSpread', 'bladeWidth', 'bladeHeight',
        'cornerRoundness', 'tipTaper', 'groundBlend', 'colorBase', 'colorTip', 'noiseEnabled',
        'heightNoise', 'widthNoise', 'tiltNoise', 'colorNoise', 'noiseScale',
        'windStrength', 'bendFlex', 'avoidObstacles', 'avoidMargin', 'prefabFreqMult', 'matchSurfaceColor', 'minCrushHeight'
      ];
      for (const k of copyKeys) fb[k] = fd[k];
      fb.mixPrefabs = JSON.parse(JSON.stringify(fd.mixPrefabs || []));
      fb.mode = 'paint';
      sfx.pickup?.();
      showBanner(`💧 Настройки покрытия скопированы с «${box.label}»!`, '#56f0ff');
      renderInspectorUI();
    } else {
      showBanner('⚠️ На этом объекте нет покрытия для пипетки.', '#ffce3a');
    }
    return;
  }

  ensureBlockComponents(box);
  if (!box.components.foliage) {
    box.components.foliage = { enabled: false, collapsed: false };
  }

  // Если на блоке ещё не было компонента — включаем в режиме «только кисть» (coverSurface: false)
  if (!box.components.foliage.enabled) {
    if (activeMode === 'erase' || activeMode === 'height' || activeMode === 'tint') return;
    box.components.foliage.enabled = true;
    box.foliageData = createDefaultFoliageData();
    box.foliageData.coverSurface = false;
  }

  const switchedToSmooth = (activeMode === 'paint' || activeMode === 'prefab')
    ? applyDefaultFoliageSurfaceOnce(box)
    : false;

  const fd = ensureFoliageData(box);
  const wasMatte = isBlockFoliageMatte(box);
  const localPt = hit.point.clone();
  box.m.worldToLocal(localPt);
  const localNorm = hit.worldNorm.clone().applyQuaternion(box.m.quaternion.clone().invert()).normalize();

  // При ластике удаляем полностью перекрытые предыдущие мазки для чистоты памяти
  if (activeMode === 'erase' && fd.paintedStamps.length > 0) {
    const rEr = fb.radius * 0.85;
    for (let i = fd.paintedStamps.length - 1; i >= 0; i--) {
      const s = fd.paintedStamps[i];
      if (!s || (s.mode !== 'paint' && s.mode !== 'prefab')) continue;
      const wp = new THREE.Vector3(s.lx, s.ly, s.lz).applyMatrix4(box.m.matrixWorld);
      if (wp.distanceTo(hit.point) + (s.radius || 0.5) * 0.5 <= rEr) {
        fd.paintedStamps.splice(i, 1);
      }
    }
  }

  const stamp = {
    id: 'st_' + Date.now() + '_' + Math.floor(Math.random() * 999),
    mode: activeMode,
    lx: Number(localPt.x.toFixed(4)),
    ly: Number(localPt.y.toFixed(4)),
    lz: Number(localPt.z.toFixed(4)),
    nx: Number(localNorm.x.toFixed(3)),
    ny: Number(localNorm.y.toFixed(3)),
    nz: Number(localNorm.z.toFixed(3)),
    radius: fb.radius,
    strength: fb.strength,
    hardness: fb.hardness,
    seed: Math.floor(Math.random() * 99999)
  };

  if (activeMode === 'paint' || activeMode === 'prefab') {
    Object.assign(stamp, {
      density: fb.density,
      clumpSize: fb.clumpSize,
      clumpSpread: fb.clumpSpread,
      bladeWidth: fb.bladeWidth,
      bladeHeight: fb.bladeHeight,
      cornerRoundness: fb.cornerRoundness,
      tipTaper: fb.tipTaper,
      groundBlend: fb.groundBlend,
      prefabFreqMult: fb.prefabFreqMult,
      matchSurfaceColor: fb.matchSurfaceColor,
      colorBase: fb.colorBase,
      colorTip: fb.colorTip,
      noiseEnabled: fb.noiseEnabled,
      heightNoise: fb.heightNoise,
      widthNoise: fb.widthNoise,
      tiltNoise: fb.tiltNoise,
      colorNoise: fb.colorNoise,
      noiseScale: fb.noiseScale,
      windStrength: fb.windStrength,
      bendFlex: fb.bendFlex,
      minCrushHeight: fb.minCrushHeight,
      avoidObstacles: fb.avoidObstacles,
      avoidMargin: fb.avoidMargin,
      mixPrefabs: JSON.parse(JSON.stringify(fb.mixPrefabs || []))
    });
  } else if (activeMode === 'height') {
    stamp.heightDelta = fb.heightDelta;
  } else if (activeMode === 'tint') {
    stamp.colorBase = fb.colorBase;
    stamp.colorTip = fb.colorTip;
  }

  fd.paintedStamps.push(stamp);
  if (fd.paintedStamps.length > MAX_STAMPS_PER_BLOCK) {
    fd.paintedStamps.shift();
  }

  if (switchedToSmooth || wasMatte !== isBlockFoliageMatte(box)) {
    syncBlockComponentsState(box);
  }

  rebuildAllSurfaceFoliage();
}

export function handleFoliageBrushPointerDown(e) {
  if (!isFoliageBrushActive() || e.button !== 0 || e.target !== cv) return false;
  const hit = updateFoliageBrushCursor(e.clientX, e.clientY);
  if (!hit) return true;

  pushUndoState('Кисть растительности/ворса');
  _isPainting = true;
  _hasLastStroke = true;
  _vLastStrokePos.copy(hit.point);
  applyBrushStampAtHit(hit, e.altKey);
  return true;
}

export function handleFoliageBrushPointerMove(e) {
  if (!isFoliageBrushActive()) return false;
  const hit = updateFoliageBrushCursor(e.clientX, e.clientY);
  if (!_isPainting || !hit) return false;

  const fb = ensureFoliageBrush();
  const minStep = Math.max(0.18, fb.radius * clamp(1.12 - fb.frequency, 0.12, 1.0));
  if (!_hasLastStroke || hit.point.distanceTo(_vLastStrokePos) >= minStep) {
    _vLastStrokePos.copy(hit.point);
    _hasLastStroke = true;
    applyBrushStampAtHit(hit, e.altKey);
  }
  return true;
}

export function handleFoliageBrushPointerUp() {
  if (!_isPainting) return false;
  _isPainting = false;
  _hasLastStroke = false;
  return true;
}

export function handleFoliageBrushWheel(e) {
  if (!isFoliageBrushActive() || !e.shiftKey) return false;
  const fb = ensureFoliageBrush();
  fb.radius = clamp(Number((fb.radius - Math.sign(e.deltaY) * 0.25).toFixed(2)), 0.25, 14.0);
  syncBrushCursorVisual(fb);
  const rInp = $('fbRadius');
  if (rInp) rInp.value = fb.radius;
  const rTxt = $('fbRadiusTxt');
  if (rTxt) rTxt.textContent = fb.radius.toFixed(2) + 'м';
  return true;
}

/* ---------- UI ПАНЕЛИ НАСТРОЕК КИСТИ В ИНСПЕКТОРЕ ---------- */

export function renderFoliageBrushInspector(cont) {
  const fb = ensureFoliageBrush();
  const models = S.customModelsLibrary || [];
  const mixHTML = (fb.mixPrefabs || []).map((pf, idx) => `
    <div style="background:#101420;border:1px solid #252f48;border-radius:6px;padding:5px;display:flex;flex-direction:column;gap:4px">
      <div style="display:flex;align-items:center;gap:4px">
        <select class="ed-inp" data-fbpf-type="${idx}" style="flex:1;padding:2px 4px;font-size:10px">
          ${BUILTIN_FOLIAGE_PREFABS.map(d => `<option value="${d.type}" ${pf.type === d.type ? 'selected' : ''}>${d.label}</option>`).join('')}
          ${models.map(m => `<option value="bbm:${m.id}" ${pf.type === 'bbmodel' && pf.bbmodelId === m.id ? 'selected' : ''}>📦 ${m.name}</option>`).join('')}
        </select>
        <input type="color" class="ed-color" data-fbpf-c1="${idx}" value="${pf.color || '#ffe066'}" title="Основной цвет">
        <input type="color" class="ed-color" data-fbpf-c2="${idx}" value="${pf.color2 || '#2f9e44'}" title="Цвет стебля/основы">
        <button class="ed-btn danger" data-fbpf-del="${idx}" type="button" style="padding:1px 6px;font-size:10px">✕</button>
      </div>
      <div class="prop-row">
        <label title="Среднее количество штук на 100 м² поверхности">Шт./100м²</label>
        <input type="range" min="0.2" max="40" step="0.2" data-fbpf-rate-rng="${idx}" value="${clamp(Number(pf.ratePer100 ?? 4.0), 0.2, 40)}" style="flex:1">
        <input type="number" step="0.5" min="0" max="120" class="ed-inp" data-fbpf-rate="${idx}" value="${pf.ratePer100 ?? 4.0}" style="width:48px">
        <input type="number" step="0.1" min="0.2" max="3.5" class="ed-inp" data-fbpf-sc="${idx}" value="${pf.scale ?? 1.0}" title="Масштаб префаба">
      </div>
    </div>
  `).join('');

  cont.innerHTML = `
    <div class="prop-group" style="border-color:#00e676">
      <h5>🖌️ Кисть Покрытия / Ворса</h5>
      <button class="ed-btn apply-oneclick" id="btnFbExit" type="button" style="width:100%;justify-content:center;margin-bottom:5px">
        ✅ Готово (Выйти из кисти · Esc)
      </button>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">
        <button class="ed-btn ${fb.mode === 'paint' ? 'active' : ''}" data-fbmode="paint" type="button" style="justify-content:center;font-size:10px">🖌️ Рисовать</button>
        <button class="ed-btn ${fb.mode === 'erase' ? 'active' : ''}" data-fbmode="erase" type="button" style="justify-content:center;font-size:10px;border-color:#ff4757">🧽 Ластик</button>
        <button class="ed-btn ${fb.mode === 'height' ? 'active' : ''}" data-fbmode="height" type="button" style="justify-content:center;font-size:10px;border-color:#ffce3a">📏 Высота</button>
        <button class="ed-btn ${fb.mode === 'tint' ? 'active' : ''}" data-fbmode="tint" type="button" style="justify-content:center;font-size:10px;border-color:#e056fd">🎨 Оттенок</button>
        <button class="ed-btn ${fb.mode === 'prefab' ? 'active' : ''}" data-fbmode="prefab" type="button" style="justify-content:center;font-size:10px;border-color:#56f0ff">🌸 Префабы</button>
        <button class="ed-btn ${fb.mode === 'eyedropper' ? 'active' : ''}" data-fbmode="eyedropper" type="button" style="justify-content:center;font-size:10px">💧 Пипетка</button>
      </div>
      <div style="font-size:9.5px;color:#94a3b8;margin-top:4px">
        <b>Alt+ЛКМ</b> — быстрый ластик · <b>Shift+Колесо</b> — радиус кисти
      </div>
    </div>

    <div class="prop-group">
      <h5>⚙️ Параметры Кисти (Photoshop / Unity)</h5>
      <div class="prop-row">
        <label>Радиус (Ширина)</label>
        <input type="range" min="0.25" max="14" step="0.15" id="fbRadius" value="${fb.radius}" style="flex:1">
        <span id="fbRadiusTxt" style="font-size:10px;width:40px;text-align:right">${fb.radius.toFixed(2)}м</span>
      </div>
      <div class="prop-row">
        <label>Сила нажима</label>
        <input type="range" min="0.05" max="1.0" step="0.05" id="fbStrength" value="${fb.strength}" style="flex:1">
        <span id="fbStrengthTxt" style="font-size:10px;width:36px;text-align:right">${Math.round(fb.strength * 100)}%</span>
      </div>
      <div class="prop-row">
        <label>Жёсткость краёв</label>
        <input type="range" min="0.05" max="1.0" step="0.05" id="fbHardness" value="${fb.hardness}" style="flex:1">
        <span id="fbHardnessTxt" style="font-size:10px;width:36px;text-align:right">${Math.round(fb.hardness * 100)}%</span>
      </div>
      <div class="prop-row">
        <label>Частота мазков</label>
        <input type="range" min="0.1" max="1.0" step="0.05" id="fbFreq" value="${fb.frequency}" style="flex:1">
        <span id="fbFreqTxt" style="font-size:10px;width:36px;text-align:right">${Math.round(fb.frequency * 100)}%</span>
      </div>
      <div class="prop-row">
        <label title="45° — только полы и пологие склоны; 90° — включая вертикальные стены; 180° — даже потолки">Макс. угол грани</label>
        <select class="ed-inp" id="fbMaxSlope" style="flex:1">
          <option value="45" ${fb.maxSlopeDeg <= 50 ? 'selected' : ''}>📐 Только верх и склоны (≤45°)</option>
          <option value="95" ${fb.maxSlopeDeg > 50 && fb.maxSlopeDeg <= 100 ? 'selected' : ''}>🧱 Верх и стены (≤95°)</option>
          <option value="180" ${fb.maxSlopeDeg > 100 ? 'selected' : ''}>🧊 Любые грани (вкл. потолок)</option>
        </select>
      </div>
      ${fb.mode === 'height' ? `
        <div class="prop-row">
          <label>Изменение высоты</label>
          <input type="range" min="-0.6" max="0.8" step="0.05" id="fbHeightDelta" value="${fb.heightDelta}" style="flex:1">
          <span id="fbHeightDeltaTxt" style="font-size:10px;width:44px;text-align:right">${fb.heightDelta >= 0 ? '+' : ''}${Math.round(fb.heightDelta * 100)}%</span>
        </div>
      ` : ''}
    </div>

    <div class="prop-group" style="border-color:#56f0ff">
      <h5>🌿 Форма Ворсинок / Травинок</h5>
      <div class="prop-row">
        <label style="flex:1;color:#69f0ae;font-weight:800">🎨 Цвет как у поверхности</label>
        <input type="checkbox" id="fbMatchCol" ${fb.matchSurfaceColor ? 'checked' : ''}>
      </div>
      <div class="prop-row" id="rowFbManualCols" ${fb.matchSurfaceColor ? 'style="opacity:0.42;pointer-events:none"' : ''}>
        <label>Цвета (Корень / Верх)</label>
        <input type="color" class="ed-color" id="fbColBase" value="${fb.colorBase}">
        <input type="color" class="ed-color" id="fbColTip" value="${fb.colorTip}">
      </div>
      <div class="prop-row">
        <label>Плотн. / Кучность</label>
        <div class="vec3" style="grid-template-columns:1fr 1fr">
          <input type="number" step="2" min="2" max="90" class="ed-inp" id="fbDensity" value="${fb.density}" title="Плотность пучков на м²">
          <input type="number" step="1" min="1" max="6" class="ed-inp" id="fbClump" value="${fb.clumpSize}" title="Ворсинок в одном пучке (1..6)">
        </div>
      </div>
      <div class="prop-row">
        <label>Ширина / Высота (м)</label>
        <div class="vec3" style="grid-template-columns:1fr 1fr">
          <input type="number" step="0.01" min="0.02" max="0.5" class="ed-inp" id="fbBladeW" value="${fb.bladeWidth}">
          <input type="number" step="0.04" min="0.05" max="3.0" class="ed-inp" id="fbBladeH" value="${fb.bladeHeight}">
        </div>
      </div>
      <div class="prop-row">
        <label title="0% — резкий прямоугольник, 65% — скруглённые углы, 100% — мягкая капсула">Округл. углов</label>
        <input type="range" min="0" max="1" step="0.05" id="fbRound" value="${fb.cornerRoundness}" style="flex:1">
        <span id="fbRoundTxt" style="font-size:10px;width:36px;text-align:right">${Math.round(fb.cornerRoundness * 100)}%</span>
      </div>
      <div class="prop-row">
        <label title="0% — прямоугольный ворс, 78% — сочный лист травы">Сужение листа</label>
        <input type="range" min="0" max="0.95" step="0.05" id="fbTaper" value="${fb.tipTaper ?? 0.78}" style="flex:1">
        <span id="fbTaperTxt" style="font-size:10px;width:36px;text-align:right">${Math.round((fb.tipTaper ?? 0.78) * 100)}%</span>
      </div>
      <div class="prop-row">
        <label>Ветер / Проминание</label>
        <div class="vec3" style="grid-template-columns:1fr 1fr">
          <input type="number" step="0.1" min="0" max="2.5" class="ed-inp" id="fbWind" value="${fb.windStrength}" title="Сила ветра (0 = статичный ворс ковра)">
          <input type="number" step="0.1" min="0" max="1.6" class="ed-inp" id="fbFlex" value="${fb.bendFlex}" title="Податливость проминанию под объектами">
        </div>
      </div>
      <div class="prop-row">
        <label title="Ворс ниже этой высоты не проминается под игроком">Мин. выс. пром.</label>
        <input type="range" min="0" max="1.0" step="0.02" id="fbMinCrushH" value="${fb.minCrushHeight ?? 0.28}" style="flex:1">
        <span id="fbMinCrushHTxt" style="font-size:10px;width:40px;text-align:right">${Number(fb.minCrushHeight ?? 0.28).toFixed(2)}м</span>
      </div>
    </div>

    <div class="prop-group">
      <h5>🎲 Шум Уникальности и Огибание</h5>
      <div class="prop-row">
        <label style="flex:1">Включить шум</label>
        <input type="checkbox" id="fbNoiseOn" ${fb.noiseEnabled ? 'checked' : ''}>
        <label style="margin-left:8px">Огибать блоки</label>
        <input type="checkbox" id="fbAvoidObs" ${fb.avoidObstacles !== false ? 'checked' : ''}>
      </div>
      <div class="prop-row">
        <label>Шум Выс. / Шир.</label>
        <div class="vec3" style="grid-template-columns:1fr 1fr">
          <input type="number" step="0.05" min="0" max="0.85" class="ed-inp" id="fbHNoise" value="${fb.heightNoise}">
          <input type="number" step="0.05" min="0" max="0.7" class="ed-inp" id="fbWNoise" value="${fb.widthNoise}">
        </div>
      </div>
      <div class="prop-row">
        <label>Наклон / Цвет.шум</label>
        <div class="vec3" style="grid-template-columns:1fr 1fr">
          <input type="number" step="0.05" min="0" max="1.0" class="ed-inp" id="fbTNoise" value="${fb.tiltNoise}">
          <input type="number" step="0.05" min="0" max="0.6" class="ed-inp" id="fbCNoise" value="${fb.colorNoise}">
        </div>
      </div>
    </div>

    <div class="prop-group" style="border-color:#ffce3a">
      <h5>🌸 Примесь Префабов (${(fb.mixPrefabs || []).length})</h5>
      <div class="prop-row">
        <label>Частота примесей</label>
        <input type="range" min="0" max="3.0" step="0.05" id="fbPfFreq" value="${fb.prefabFreqMult ?? 1.0}" style="flex:1">
        <span id="fbPfFreqTxt" style="font-size:10px;width:40px;text-align:right">${Math.round((fb.prefabFreqMult ?? 1.0) * 100)}%</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px">
        ${mixHTML || `<div style="font-size:10px;color:#64748b;text-align:center">Нет примешанных цветов/кустов/моделей</div>`}
      </div>
      <button class="ed-btn apply-oneclick" id="btnFbAddPrefab" type="button" style="width:100%;justify-content:center;margin-top:4px">
        ➕ Примешать растение / .bbmodel
      </button>
    </div>

    <div class="prop-group" style="background:rgba(10,12,18,0.72);border-color:#243044;box-shadow:inset 0 2px 6px rgba(0,0,0,0.45)">
      <h5 style="color:#8fa0bd">✨ Префабы покрытия</h5>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px">
        ${Object.entries(FOLIAGE_PRESETS).map(([k, p]) =>
          `<button class="ed-btn" data-fbpreset="${k}" type="button" style="justify-content:center;font-size:9.5px;padding:4px 5px">${p.label}</button>`
        ).join('')}
      </div>
    </div>
  `;

  $('btnFbExit').onclick = () => toggleFoliageBrush(false);

  cont.querySelectorAll('[data-fbmode]').forEach(btn => {
    btn.onclick = () => {
      fb.mode = btn.dataset.fbmode;
      syncBrushCursorVisual(fb);
      renderInspectorUI();
    };
  });

  cont.querySelectorAll('[data-fbpreset]').forEach(btn => {
    btn.onclick = () => {
      const p = FOLIAGE_PRESETS[btn.dataset.fbpreset];
      if (!p) return;
      Object.assign(fb, JSON.parse(JSON.stringify(p)));
      fb.mode = 'paint';
      sfx.click?.();
      renderInspectorUI();
    };
  });

  const bindRange = (id, txtId, key, suffix = '', pct = false) => {
    const el = $(id);
    if (!el) return;
    el.oninput = e => {
      fb[key] = +e.target.value;
      if ($(txtId)) {
        $(txtId).textContent = pct
          ? `${Math.round(fb[key] * 100)}${suffix}`
          : `${fb[key].toFixed(2)}${suffix}`;
      }
      syncBrushCursorVisual(fb);
    };
  };
  bindRange('fbRadius', 'fbRadiusTxt', 'radius', 'м', false);
  bindRange('fbStrength', 'fbStrengthTxt', 'strength', '%', true);
  bindRange('fbHardness', 'fbHardnessTxt', 'hardness', '%', true);
  bindRange('fbFreq', 'fbFreqTxt', 'frequency', '%', true);
  bindRange('fbRound', 'fbRoundTxt', 'cornerRoundness', '%', true);
  bindRange('fbTaper', 'fbTaperTxt', 'tipTaper', '%', true);
  bindRange('fbPfFreq', 'fbPfFreqTxt', 'prefabFreqMult', '%', true);
  bindRange('fbMinCrushH', 'fbMinCrushHTxt', 'minCrushHeight', 'м', false);
  if ($('fbHeightDelta')) {
    $('fbHeightDelta').oninput = e => {
      fb.heightDelta = +e.target.value;
      if ($('fbHeightDeltaTxt')) {
        $('fbHeightDeltaTxt').textContent = `${fb.heightDelta >= 0 ? '+' : ''}${Math.round(fb.heightDelta * 100)}%`;
      }
    };
  }

  if ($('fbMaxSlope')) $('fbMaxSlope').onchange = e => { fb.maxSlopeDeg = +e.target.value; };
  if ($('fbColBase')) $('fbColBase').oninput = e => { fb.colorBase = e.target.value; };
  if ($('fbColTip')) $('fbColTip').oninput = e => { fb.colorTip = e.target.value; };
  if ($('fbDensity')) $('fbDensity').oninput = e => { fb.density = clamp(+e.target.value || 18, 2, 90); };
  if ($('fbClump')) $('fbClump').oninput = e => { fb.clumpSize = clamp(Math.round(+e.target.value || 3), 1, 6); };
  if ($('fbBladeW')) $('fbBladeW').oninput = e => { fb.bladeWidth = clamp(+e.target.value || 0.08, 0.015, 0.6); };
  if ($('fbBladeH')) $('fbBladeH').oninput = e => { fb.bladeHeight = clamp(+e.target.value || 0.42, 0.04, 3.0); };
  if ($('fbWind')) $('fbWind').oninput = e => { fb.windStrength = clamp(+e.target.value || 0, 0, 2.5); };
  if ($('fbFlex')) $('fbFlex').oninput = e => { fb.bendFlex = clamp(+e.target.value || 0, 0, 1.8); };
  if ($('fbNoiseOn')) $('fbNoiseOn').onchange = e => { fb.noiseEnabled = e.target.checked; };
  if ($('fbAvoidObs')) $('fbAvoidObs').onchange = e => { fb.avoidObstacles = e.target.checked; };
  if ($('fbHNoise')) $('fbHNoise').oninput = e => { fb.heightNoise = clamp(+e.target.value || 0, 0, 0.85); };
  if ($('fbWNoise')) $('fbWNoise').oninput = e => { fb.widthNoise = clamp(+e.target.value || 0, 0, 0.7); };
  if ($('fbTNoise')) $('fbTNoise').oninput = e => { fb.tiltNoise = clamp(+e.target.value || 0, 0, 1.0); };
  if ($('fbCNoise')) $('fbCNoise').oninput = e => { fb.colorNoise = clamp(+e.target.value || 0, 0, 0.6); };

  if ($('btnFbAddPrefab')) {
    $('btnFbAddPrefab').onclick = () => {
      if (!Array.isArray(fb.mixPrefabs)) fb.mixPrefabs = [];
      fb.mixPrefabs.push({
        id: 'pf_' + Date.now(),
        type: 'flower',
        enabled: true,
        ratePer100: 4.0,
        scale: 1.0,
        color: '#ffe066',
        color2: '#2f9e44'
      });
      renderInspectorUI();
    };
  }
  cont.querySelectorAll('[data-fbpf-type]').forEach(sel => {
    sel.onchange = e => {
      const pf = fb.mixPrefabs[+sel.dataset.fbpfType];
      if (!pf) return;
      const val = e.target.value;
      if (val.startsWith('bbm:')) {
        pf.type = 'bbmodel';
        pf.bbmodelId = val.slice(4);
      } else {
        pf.type = val;
        delete pf.bbmodelId;
        const d = BUILTIN_FOLIAGE_PREFABS.find(x => x.type === val);
        if (d) { pf.color = d.defCol; pf.color2 = d.defCol2; }
      }
      renderInspectorUI();
    };
  });
  cont.querySelectorAll('[data-fbpf-c1]').forEach(el => {
    el.oninput = e => { const pf = fb.mixPrefabs[+el.dataset.fbpfC1]; if (pf) pf.color = e.target.value; };
  });
  cont.querySelectorAll('[data-fbpf-c2]').forEach(el => {
    el.oninput = e => { const pf = fb.mixPrefabs[+el.dataset.fbpfC2]; if (pf) pf.color2 = e.target.value; };
  });
  cont.querySelectorAll('[data-fbpf-rate]').forEach(el => {
    el.oninput = e => {
      const idx = +el.dataset.fbpfRate;
      const pf = fb.mixPrefabs[idx];
      if (!pf) return;
      pf.ratePer100 = clamp(+e.target.value || 0, 0, 120);
      const rng = cont.querySelector(`[data-fbpf-rate-rng="${idx}"]`);
      if (rng) rng.value = clamp(pf.ratePer100, 0.2, 40);
    };
  });
  cont.querySelectorAll('[data-fbpf-rate-rng]').forEach(el => {
    el.oninput = e => {
      const idx = +el.dataset.fbpfRateRng;
      const pf = fb.mixPrefabs[idx];
      if (!pf) return;
      pf.ratePer100 = clamp(+e.target.value || 0, 0, 120);
      const inp = cont.querySelector(`[data-fbpf-rate="${idx}"]`);
      if (inp) inp.value = pf.ratePer100;
    };
  });
  cont.querySelectorAll('[data-fbpf-sc]').forEach(el => {
    el.oninput = e => { const pf = fb.mixPrefabs[+el.dataset.fbpfSc]; if (pf) pf.scale = clamp(+e.target.value || 1.0, 0.2, 3.5); };
  });
  cont.querySelectorAll('[data-fbpf-del]').forEach(btn => {
    btn.onclick = () => { fb.mixPrefabs.splice(+btn.dataset.fbpfDel, 1); renderInspectorUI(); };
  });

  if ($('fbMatchCol')) {
    $('fbMatchCol').onchange = e => {
      fb.matchSurfaceColor = e.target.checked;
      const r = $('rowFbManualCols');
      if (r) {
        r.style.opacity = fb.matchSurfaceColor ? '0.42' : '';
        r.style.pointerEvents = fb.matchSurfaceColor ? 'none' : '';
      }
    };
  }
}