// src/core/SurfaceFoliage.js
import { S, clamp } from './State.js';
import { scene, camera } from './SceneManager.js';
import { buildBBModelGroup } from './BBModelLoader.js';

const MAX_FOLIAGE_BLADES = 26000;
const MAX_PREFAB_PER_TYPE = 1000;
const MAX_CUSTOM_BBM_PROPS = 160;

// 2D-карта следов проминания (Flow / Trail Map, как на референсе)
const TRAIL_RES = 96;
const TRAIL_WORLD_SIZE = 44.0;
const TRAIL_TEXEL = TRAIL_WORLD_SIZE / TRAIL_RES;

export const FOLIAGE_PRESETS = {
  grass: {
    label: '🌿 Сочная трава',
    density: 24, clumpSize: 4, clumpSpread: 0.24,
    bladeWidth: 0.21, bladeHeight: 0.56, tipTaper: 0.78, cornerRoundness: 0.55,
    colorBase: '#188c4f', colorTip: '#53e37c', groundBlend: 0.22,
    noiseEnabled: true, heightNoise: 0.42, widthNoise: 0.22, tiltNoise: 0.52, colorNoise: 0.14, noiseScale: 0.26,
    windStrength: 0.72, bendFlex: 1.0,
    mixPrefabs: []
  },
  meadow: {
    label: '🌸 Цветочный луг',
    density: 26, clumpSize: 4, clumpSpread: 0.25,
    bladeWidth: 0.21, bladeHeight: 0.60, tipTaper: 0.78, cornerRoundness: 0.60,
    colorBase: '#1b9454', colorTip: '#64eb85', groundBlend: 0.18,
    noiseEnabled: true, heightNoise: 0.46, widthNoise: 0.22, tiltNoise: 0.55, colorNoise: 0.16, noiseScale: 0.24,
    windStrength: 0.78, bendFlex: 1.05,
    mixPrefabs: [
      { id: 'pf_flw1', type: 'flower', enabled: true, ratePer100: 5.5, scale: 1.0, color: '#fff4a3', color2: '#239453' },
      { id: 'pf_flw2', type: 'flower', enabled: true, ratePer100: 3.5, scale: 0.9, color: '#ff85b3', color2: '#1f874c' },
      { id: 'pf_bsh1', type: 'bush',   enabled: true, ratePer100: 1.5, scale: 1.0, color: '#2ea85d', color2: '#186637' }
    ]
  },
  carpet: {
    label: '🧶 Плюшевый ворс / Ковёр',
    density: 44, clumpSize: 4, clumpSpread: 0.12,
    bladeWidth: 0.11, bladeHeight: 0.16, tipTaper: 0.06, cornerRoundness: 0.85,
    colorBase: '#8c2d38', colorTip: '#d15666', groundBlend: 0.35,
    noiseEnabled: true, heightNoise: 0.15, widthNoise: 0.12, tiltNoise: 0.28, colorNoise: 0.08, noiseScale: 0.75,
    windStrength: 0.0, bendFlex: 1.15,
    mixPrefabs: []
  },
  moss: {
    label: '🍄 Лесной мох и грибы',
    density: 32, clumpSize: 4, clumpSpread: 0.16,
    bladeWidth: 0.16, bladeHeight: 0.22, tipTaper: 0.28, cornerRoundness: 0.90,
    colorBase: '#1b6e42', colorTip: '#4fd17b', groundBlend: 0.12,
    noiseEnabled: true, heightNoise: 0.34, widthNoise: 0.22, tiltNoise: 0.40, colorNoise: 0.18, noiseScale: 0.45,
    windStrength: 0.18, bendFlex: 0.85,
    mixPrefabs: [
      { id: 'pf_msh1', type: 'mushroom', enabled: true, ratePer100: 2.2, scale: 1.0, color: '#e63946', color2: '#f1faee' },
      { id: 'pf_pbl1', type: 'pebble',   enabled: true, ratePer100: 2.8, scale: 0.85, color: '#8d99ae', color2: '#6c757d' }
    ]
  },
  savanna: {
    label: '🌾 Высокая саванна',
    density: 20, clumpSize: 4, clumpSpread: 0.26,
    bladeWidth: 0.22, bladeHeight: 0.92, tipTaper: 0.84, cornerRoundness: 0.42,
    colorBase: '#a37b29', colorTip: '#f2cf74', groundBlend: 0.15,
    noiseEnabled: true, heightNoise: 0.48, widthNoise: 0.22, tiltNoise: 0.56, colorNoise: 0.16, noiseScale: 0.22,
    windStrength: 1.1, bendFlex: 1.15,
    mixPrefabs: [
      { id: 'pf_clv1', type: 'clover', enabled: true, ratePer100: 3.5, scale: 1.1, color: '#c49a3f', color2: '#7a5c1d' }
    ]
  },
  tundra: {
    label: '❄️ Морозный ворс / Тундра',
    density: 26, clumpSize: 4, clumpSpread: 0.18,
    bladeWidth: 0.17, bladeHeight: 0.30, tipTaper: 0.52, cornerRoundness: 0.72,
    colorBase: '#5d95b5', colorTip: '#dff5ff', groundBlend: 0.28,
    noiseEnabled: true, heightNoise: 0.38, widthNoise: 0.20, tiltNoise: 0.42, colorNoise: 0.12, noiseScale: 0.42,
    windStrength: 0.50, bendFlex: 0.70,
    mixPrefabs: [
      { id: 'pf_pbl2', type: 'pebble', enabled: true, ratePer100: 2.5, scale: 0.9, color: '#94a3b8', color2: '#cbd5e1' }
    ]
  }
};

export const BUILTIN_FOLIAGE_PREFABS = [
  { type: 'flower',   label: '🌸 Цветок',        defCol: '#ffe066', defCol2: '#239453' },
  { type: 'bush',     label: '🌳 Кустик',        defCol: '#2ea85d', defCol2: '#186637' },
  { type: 'clover',   label: '🍀 Пучок листьев', defCol: '#48c774', defCol2: '#239453' },
  { type: 'mushroom', label: '🍄 Грибок',        defCol: '#fa5252', defCol2: '#f8f9fa' },
  { type: 'pebble',   label: '🪨 Камушек',       defCol: '#868e96', defCol2: '#495057' }
];

export function createDefaultFoliageData(presetKey = 'grass') {
  const p = FOLIAGE_PRESETS[presetKey] || FOLIAGE_PRESETS.grass;
  return {
    coverSurface: true,
    faces: 'top', // 'top' | 'top_sides' | 'all'
    density: p.density,
    clumpSize: p.clumpSize,
    clumpSpread: p.clumpSpread,
    bladeWidth: p.bladeWidth,
    bladeHeight: p.bladeHeight,
    tipTaper: p.tipTaper,
    cornerRoundness: p.cornerRoundness,
    colorBase: p.colorBase,
    colorTip: p.colorTip,
    matchSurfaceColor: false,
    groundBlend: p.groundBlend,
    noiseEnabled: p.noiseEnabled,
    heightNoise: p.heightNoise,
    widthNoise: p.widthNoise,
    tiltNoise: p.tiltNoise,
    colorNoise: p.colorNoise,
    noiseScale: p.noiseScale,
    windStrength: p.windStrength,
    bendFlex: p.bendFlex,
    minCrushHeight: 0.28,
    avoidObstacles: true,
    avoidMargin: 0.36,
    seed: 1337,
    prefabFreqMult: 1.0,
    mixPrefabs: JSON.parse(JSON.stringify(p.mixPrefabs || [])),
    paintedStamps: []
  };
}

export function ensureFoliageData(box) {
  if (!box) return createDefaultFoliageData();
  if (!box.foliageData) {
    box.foliageData = createDefaultFoliageData();
    return box.foliageData;
  }
  const def = createDefaultFoliageData();
  for (const k of Object.keys(def)) {
    if (box.foliageData[k] === undefined) {
      box.foliageData[k] = Array.isArray(def[k]) ? [] : def[k];
    }
  }
  if (!Array.isArray(box.foliageData.mixPrefabs)) box.foliageData.mixPrefabs = [];
  if (!Array.isArray(box.foliageData.paintedStamps)) box.foliageData.paintedStamps = [];
  return box.foliageData;
}

/* ---------- БЫСТРЫЙ ХЭШ БЕЗ ТРИГОНОМЕТРИИ (ZERO-ALLOC) ---------- */

function fastHash3(x, y, z, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647) + Math.imul(seed | 0, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

function hashStringId(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

function fastHash1(i, seed) {
  let h = (Math.imul(i | 0, 1597334677) ^ Math.imul(seed | 0, 3812015801)) | 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) * 2.3283064365386963e-10;
}

function fastNoise2(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = fastHash3(ix, 0, iz, seed);
  const b = fastHash3(ix + 1, 0, iz, seed);
  const c = fastHash3(ix, 0, iz + 1, seed);
  const d = fastHash3(ix + 1, 0, iz + 1, seed);
  return (a + (b - a) * ux) + ((c + (d - c) * ux) - (a + (b - a) * ux)) * uz;
}

/* ---------- ЛЁГКИЕ ГЕОМЕТРИИ: 6 ТРЕУГОЛЬНИКОВ НА ЛИСТ + НОРМАЛЬ ПОВЕРХНОСТИ ---------- */

function createStylizedBladeGeometry() {
  // 3 ряда = 2 сегмента = всего 4 треугольника на лист (−33% vs 6 треугольников)
  // Все нормали направлены строго вверх (0, 1, 0), чтобы трава принимала свет ИДЕНТИЧНО земле под ней
  const rows = [
    { y: 0.00, z: 0.00 },
    { y: 0.68, z: 0.12 },
    { y: 1.00, z: 0.27 }
  ];

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    positions.push(-0.5, row.y, row.z);
    positions.push( 0.5, row.y, row.z);

    normals.push(0, 1, 0);
    normals.push(0, 1, 0);

    uvs.push(0, row.y);
    uvs.push(1, row.y);

    if (r < rows.length - 1) {
      const a = r * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function mergeColoredParts(parts) {
  const nonIdx = parts.map(p => ({
    g: p.geo.index ? p.geo.toNonIndexed() : p.geo.clone(),
    mask: p.mask,
    shade: p.shade ?? 1.0
  }));
  let totalVerts = 0;
  for (const it of nonIdx) totalVerts += it.g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const col = new Float32Array(totalVerts * 3);
  let off = 0;

  for (const it of nonIdx) {
    const cnt = it.g.attributes.position.count;
    pos.set(it.g.attributes.position.array, off * 3);
    if (it.g.attributes.normal) norm.set(it.g.attributes.normal.array, off * 3);
    for (let i = 0; i < cnt; i++) {
      const o = (off + i) * 3;
      col[o] = it.mask;
      col[o + 1] = it.shade;
      col[o + 2] = 0;
    }
    off += cnt;
    it.g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
  merged.computeBoundingSphere();
  return merged;
}

function createPrefabGeometry(type) {
  if (type === 'flower') {
    const parts = [];
    const stem = new THREE.CylinderGeometry(0.026, 0.034, 0.36, 5);
    stem.translate(0, 0.18, 0);
    parts.push({ geo: stem, mask: 0.0, shade: 0.94 });

    const center = new THREE.SphereGeometry(0.07, 5, 4);
    center.scale(1, 0.55, 1);
    center.translate(0, 0.37, 0);
    parts.push({ geo: center, mask: 0.5, shade: 1.15 });

    for (let k = 0; k < 5; k++) {
      const ang = (k / 5) * Math.PI * 2;
      const pet = new THREE.SphereGeometry(0.072, 5, 4);
      pet.scale(1.15, 0.32, 0.85);
      pet.rotateY(-ang);
      pet.translate(Math.cos(ang) * 0.11, 0.365, Math.sin(ang) * 0.11);
      parts.push({ geo: pet, mask: 1.0, shade: 1.0 });
    }
    return mergeColoredParts(parts);
  }

  if (type === 'bush') {
    const parts = [];
    const specs = [
      [0, 0.25, 0, 0.32, 0.28, 0.32, 1.0, 1.04],
      [0.21, 0.18, 0.10, 0.23, 0.20, 0.23, 0.85, 0.95],
      [-0.20, 0.19, -0.09, 0.24, 0.21, 0.24, 0.78, 0.92]
    ];
    for (const [x, y, z, sx, sy, sz, m, sh] of specs) {
      const g = new THREE.IcosahedronGeometry(1, 0);
      g.scale(sx, sy, sz);
      g.translate(x, y, z);
      parts.push({ geo: g, mask: m, shade: sh });
    }
    return mergeColoredParts(parts);
  }

  if (type === 'clover') {
    const parts = [];
    for (let k = 0; k < 4; k++) {
      const ang = (k / 4) * Math.PI * 2 + 0.3;
      const blade = new THREE.BoxGeometry(0.13, 0.025, 0.30);
      blade.rotateX(-0.42);
      blade.rotateY(ang);
      blade.translate(Math.sin(ang) * 0.12, 0.12, Math.cos(ang) * 0.12);
      parts.push({ geo: blade, mask: k % 2 ? 0.9 : 0.4, shade: 1.0 });
    }
    return mergeColoredParts(parts);
  }

  if (type === 'mushroom') {
    const parts = [];
    const stalk = new THREE.CylinderGeometry(0.055, 0.075, 0.22, 5);
    stalk.translate(0, 0.11, 0);
    parts.push({ geo: stalk, mask: 0.0, shade: 1.0 });

    const cap = new THREE.SphereGeometry(0.18, 7, 5, 0, Math.PI * 2, 0, Math.PI * 0.58);
    cap.scale(1, 0.78, 1);
    cap.translate(0, 0.19, 0);
    parts.push({ geo: cap, mask: 1.0, shade: 1.02 });
    return mergeColoredParts(parts);
  }

  const g = new THREE.DodecahedronGeometry(0.18, 0);
  g.scale(1.25, 0.55, 0.95);
  g.translate(0, 0.07, 0);
  return mergeColoredParts([{ geo: g, mask: 1.0, shade: 0.96 }]);
}

/* ---------- 2D FLOW/TRAIL MAP (СТОЙКИЙ ШЛЕЙФ ПРОМИНАНИЯ, 1 ТЕКСТУРНЫЙ ПОИСК В ШЕЙДЕРЕ) ---------- */

const _trailFX = new Float32Array(TRAIL_RES * TRAIL_RES);
const _trailFZ = new Float32Array(TRAIL_RES * TRAIL_RES);
const _trailFA = new Float32Array(TRAIL_RES * TRAIL_RES);
const _trailTmpX = new Float32Array(TRAIL_RES * TRAIL_RES);
const _trailTmpZ = new Float32Array(TRAIL_RES * TRAIL_RES);
const _trailTmpA = new Float32Array(TRAIL_RES * TRAIL_RES);
const _trailBytes = new Uint8Array(TRAIL_RES * TRAIL_RES * 4);

for (let i = 0; i < TRAIL_RES * TRAIL_RES; i++) {
  const o = i * 4;
  _trailBytes[o] = 128;
  _trailBytes[o + 1] = 128;
  _trailBytes[o + 2] = 0;
  _trailBytes[o + 3] = 255;
}

const _trailTex = new THREE.DataTexture(_trailBytes, TRAIL_RES, TRAIL_RES, THREE.RGBAFormat, THREE.UnsignedByteType);
_trailTex.minFilter = THREE.LinearFilter;
_trailTex.magFilter = THREE.LinearFilter;
_trailTex.wrapS = THREE.ClampToEdgeWrapping;
_trailTex.wrapT = THREE.ClampToEdgeWrapping;
_trailTex.generateMipmaps = false;
_trailTex.needsUpdate = true;

let _trailOriginIX = 0;
let _trailOriginIZ = 0;
let _trailInitedOrigin = false;
let _trailHasActive = false;
let _trailTickAccum = 0;

const _uFoliageTime = { value: 0 };
const _uWindGlobal = { value: 1.0 };
const _uWindDir = { value: new THREE.Vector2(0.82, 0.57) };
const _uTrailMap = { value: _trailTex };
const _uTrailInfo = { value: new THREE.Vector4(-22, -22, TRAIL_WORLD_SIZE, 0) }; // x=minX, y=minZ, z=size, w=active
const _uTrailAnchorY = { value: 0 };
const _uFadeCenter = { value: new THREE.Vector3(0, 0, 0) };
// x = 100% плотность, y = дальний горизонт, z = доля выживания (keepCap), w = компенсация ширины
const _uLodRadii = { value: new THREE.Vector4(22.0, 82.0, 1.06, 1.0) };

function resetTrailMap() {
  _trailFX.fill(0);
  _trailFZ.fill(0);
  _trailFA.fill(0);
  for (let i = 0; i < TRAIL_RES * TRAIL_RES; i++) {
    const o = i * 4;
    _trailBytes[o] = 128;
    _trailBytes[o + 1] = 128;
    _trailBytes[o + 2] = 0;
    _trailBytes[o + 3] = 255;
  }
  _trailTex.needsUpdate = true;
  _trailHasActive = false;
  _trailInitedOrigin = false;
  _trailTickAccum = 0;
  _uTrailInfo.value.w = 0;
}

function shiftTrailOrigin(newIX, newIZ) {
  const dx = newIX - _trailOriginIX;
  const dz = newIZ - _trailOriginIZ;
  if (dx === 0 && dz === 0) return;

  _trailTmpX.fill(0);
  _trailTmpZ.fill(0);
  _trailTmpA.fill(0);

  if (Math.abs(dx) < TRAIL_RES && Math.abs(dz) < TRAIL_RES) {
    const startZ = Math.max(0, -dz);
    const endZ = Math.min(TRAIL_RES, TRAIL_RES - dz);
    const startX = Math.max(0, -dx);
    const endX = Math.min(TRAIL_RES, TRAIL_RES - dx);

    for (let z = startZ; z < endZ; z++) {
      const srcRow = (z + dz) * TRAIL_RES;
      const dstRow = z * TRAIL_RES;
      for (let x = startX; x < endX; x++) {
        const s = srcRow + (x + dx);
        const d = dstRow + x;
        _trailTmpX[d] = _trailFX[s];
        _trailTmpZ[d] = _trailFZ[s];
        _trailTmpA[d] = _trailFA[s];
      }
    }
  }
  _trailFX.set(_trailTmpX);
  _trailFZ.set(_trailTmpZ);
  _trailFA.set(_trailTmpA);
  _trailOriginIX = newIX;
  _trailOriginIZ = newIZ;
}

function stampTrailCrusher(wx, wz, radius, strength, vx, vz) {
  const minX = _trailOriginIX * TRAIL_TEXEL;
  const minZ = _trailOriginIZ * TRAIL_TEXEL;
  const fx = (wx - minX) / TRAIL_TEXEL;
  const fz = (wz - minZ) / TRAIL_TEXEL;
  const rTex = radius / TRAIL_TEXEL;

  const ix0 = Math.max(0, Math.floor(fx - rTex));
  const ix1 = Math.min(TRAIL_RES - 1, Math.ceil(fx + rTex));
  const iz0 = Math.max(0, Math.floor(fz - rTex));
  const iz1 = Math.min(TRAIL_RES - 1, Math.ceil(fz + rTex));
  if (ix0 > ix1 || iz0 > iz1) return;

  const vLen = Math.hypot(vx, vz);
  const vnx = vLen > 0.25 ? vx / vLen : 0;
  const vnz = vLen > 0.25 ? vz / vLen : 0;
  const invR = 1 / Math.max(0.01, rTex);

  for (let iz = iz0; iz <= iz1; iz++) {
    const dz = iz + 0.5 - fz;
    const row = iz * TRAIL_RES;
    for (let ix = ix0; ix <= ix1; ix++) {
      const dx = ix + 0.5 - fx;
      const dist = Math.hypot(dx, dz);
      const t = dist * invR;
      if (t >= 1.0) continue;

      // Плавный профиль проминания (мягко раздвигает траву от центра наружу)
      const fall = (1 - t) * (1 - t) * (1 + 0.5 * t);
      const amt = clamp(fall * strength, 0, 1);
      if (amt <= 0.02) continue;

      let dirX = dist > 0.01 ? dx / dist : (vLen > 0.25 ? vnx : 1);
      let dirZ = dist > 0.01 ? dz / dist : (vLen > 0.25 ? vnz : 0);
      if (vLen > 0.35) {
        // Примешиваем направление движения для характерного «раздвинутого» следа
        dirX = dirX * 0.72 + vnx * 0.28;
        dirZ = dirZ * 0.72 + vnz * 0.28;
        const dl = Math.hypot(dirX, dirZ) || 1;
        dirX /= dl;
        dirZ /= dl;
      }

      const idx = row + ix;
      if (amt >= _trailFA[idx] * 0.85) {
        const blend = clamp(amt * 0.9, 0.35, 1.0);
        const newX = _trailFX[idx] * (1 - blend) + dirX * amt * blend;
        const newZ = _trailFZ[idx] * (1 - blend) + dirZ * amt * blend;
        _trailFX[idx] = clamp(newX, -1, 1);
        _trailFZ[idx] = clamp(newZ, -1, 1);
        if (amt > _trailFA[idx]) _trailFA[idx] = amt;
      }
      _trailHasActive = true;
    }
  }
}

function updateTrailMap(dt) {
  if (S.state !== 'play') {
    if (_trailHasActive) resetTrailMap();
    return;
  }

  const anchorX = S.player ? S.player.x : camera.position.x;
  const anchorY = S.player ? S.player.y : camera.position.y;
  const anchorZ = S.player ? S.player.z : camera.position.z;

  const targetIX = Math.floor((anchorX - TRAIL_WORLD_SIZE * 0.5) / TRAIL_TEXEL);
  const targetIZ = Math.floor((anchorZ - TRAIL_WORLD_SIZE * 0.5) / TRAIL_TEXEL);

  if (!_trailInitedOrigin) {
    _trailOriginIX = targetIX;
    _trailOriginIZ = targetIZ;
    _trailInitedOrigin = true;
  } else if (targetIX !== _trailOriginIX || targetIZ !== _trailOriginIZ) {
    shiftTrailOrigin(targetIX, targetIZ);
  }

  _uTrailInfo.value.set(_trailOriginIX * TRAIL_TEXEL, _trailOriginIZ * TRAIL_TEXEL, TRAIL_WORLD_SIZE, 1.0);
  _uTrailAnchorY.value = anchorY;

  // 1. Плавное упругое восстановление следа (~1.5 сек до полного распрямления)
  if (_trailHasActive) {
    const decay = Math.exp(-dt * 0.95);
    let anyLeft = false;
    const len = TRAIL_RES * TRAIL_RES;
    for (let i = 0; i < len; i++) {
      const a = _trailFA[i];
      if (a > 0.008) {
        const na = a * decay;
        _trailFA[i] = na;
        _trailFX[i] *= decay;
        _trailFZ[i] *= decay;
        if (na > 0.008) anyLeft = true;
      } else if (a !== 0) {
        _trailFA[i] = 0;
        _trailFX[i] = 0;
        _trailFZ[i] = 0;
      }
    }
    _trailHasActive = anyLeft;
  }

  // 2. Штампуем игрока
  if (S.player && !S.playerDead) {
    const p = S.player;
    const sc = Math.abs(p.rig?.g?.scale?.x || 1);
    const vx = (p.x - (p._folPrevX ?? p.x)) / Math.max(0.008, dt);
    const vz = (p.z - (p._folPrevZ ?? p.z)) / Math.max(0.008, dt);
    p._folPrevX = p.x;
    p._folPrevZ = p.z;
    const pr = Math.max(1.05, (p.colliderRadius || 0.42) * sc * 2.55);
    stampTrailCrusher(p.x, p.z, pr, 1.0, vx, vz);
  }

  // 2.5. Другие игроки в мультиплеере тоже приминают траву
  const remotes = S.remotePlayers ? Object.values(S.remotePlayers) : [];
  for (let i = 0; i < remotes.length; i++) {
    const rp = remotes[i];
    if (!rp || rp.dead) continue;
    if (Math.abs(rp.x - anchorX) > TRAIL_WORLD_SIZE * 0.48 || Math.abs(rp.z - anchorZ) > TRAIL_WORLD_SIZE * 0.48) continue;
    if (Math.abs(rp.y - anchorY) > 6.5) continue;
    const rvx = (rp.x - (rp._folPrevX ?? rp.x)) / Math.max(0.008, dt);
    const rvz = (rp.z - (rp._folPrevZ ?? rp.z)) / Math.max(0.008, dt);
    rp._folPrevX = rp.x;
    rp._folPrevZ = rp.z;
    stampTrailCrusher(rp.x, rp.z, 1.05, 1.0, rvx, rvz);
  }

  // 3. Штампуем ближайших NPC
  const npcs = S.customNPCs || [];
  for (let i = 0; i < npcs.length; i++) {
    const n = npcs[i];
    if (!n || n.isDisabled || n._deadCooldown > 0 || n._permanentlyDead) continue;
    if (Math.abs(n.x - anchorX) > TRAIL_WORLD_SIZE * 0.48 || Math.abs(n.z - anchorZ) > TRAIL_WORLD_SIZE * 0.48) continue;
    if (Math.abs(n.y - anchorY) > 6.5) continue;
    const sc = Math.abs(n.rig?.g?.scale?.x || 1);
    const vx = (n.x - (n._folPrevX ?? n.x)) / Math.max(0.008, dt);
    const vz = (n.z - (n._folPrevZ ?? n.z)) / Math.max(0.008, dt);
    n._folPrevX = n.x;
    n._folPrevZ = n.z;
    stampTrailCrusher(n.x, n.z, Math.max(0.95, (n.colliderRadius || 0.42) * sc * 2.3), 0.95, vx, vz);
  }

  // 4. Штампуем динамические физические блоки
  const blocks = S.allBlocks || [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || !b.m || !b.isDynamicPhysics || b.isDisabled || b._depletedDisabled || b._isCarriedByPlayer) continue;
    const bx = b.m.position.x, bz = b.m.position.z;
    if (Math.abs(bx - anchorX) > TRAIL_WORLD_SIZE * 0.48 || Math.abs(bz - anchorZ) > TRAIL_WORLD_SIZE * 0.48) continue;
    if (Math.abs(b.y0 - anchorY) > 6.5) continue;
    const rad = clamp(Math.max(b.hx, b.hz) + 0.55, 0.75, 4.5);
    stampTrailCrusher(bx, bz, rad, 1.0, b.physVx || 0, b.physVz || 0);
  }

  // 5. Упаковываем в текстуру (только если есть активный след)
  if (_trailHasActive) {
    const len = TRAIL_RES * TRAIL_RES;
    for (let i = 0; i < len; i++) {
      const o = i * 4;
      _trailBytes[o]     = (128 + Math.round(_trailFX[i] * 127)) & 255;
      _trailBytes[o + 1] = (128 + Math.round(_trailFZ[i] * 127)) & 255;
      _trailBytes[o + 2] = Math.min(255, Math.max(0, Math.round(_trailFA[i] * 255)));
      _trailBytes[o + 3] = 255;
    }
    _trailTex.needsUpdate = true;
  }
}

/* ---------- БАТЧИ И ШЕЙДЕРЫ ---------- */

let _inited = false;
let _bladeMesh = null;
let _bladeSlots = [];
let _activeBladeSlot = 0;

const _prefabBatches = {};
let _customBbmGroup = null;
const _customBbmPool = [];

function createFoliageBladeMaterial() {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide
  });
  mat.customProgramCacheKey = () => 'debix_surface_foliage_blade_v2';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uFoliageTime = _uFoliageTime;
    shader.uniforms.uWindGlobal = _uWindGlobal;
    shader.uniforms.uWindDir = _uWindDir;
    shader.uniforms.uTrailMap = _uTrailMap;
    shader.uniforms.uTrailInfo = _uTrailInfo;
    shader.uniforms.uTrailAnchorY = _uTrailAnchorY;
    shader.uniforms.uFadeCenter = _uFadeCenter;
    shader.uniforms.uLodRadii = _uLodRadii;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aBaseColor;
        attribute vec3 aTipColor;
        attribute vec4 aBladeParams; // x=phase, y=windAmp, z=bendFlex, w=floor(taper*100)+roundness
        uniform float uFoliageTime;
        uniform float uWindGlobal;
        uniform vec2 uWindDir;
        uniform sampler2D uTrailMap;
        uniform vec4 uTrailInfo;
        uniform float uTrailAnchorY;
        uniform vec3 uFadeCenter;
        uniform vec4 uLodRadii;
        varying vec3 vFoliageColor;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float _h = clamp(uv.y, 0.0, 1.0);
        float _taper = clamp(floor(aBladeParams.w) * 0.01, 0.0, 1.0);
        float _round = clamp(fract(aBladeParams.w), 0.0, 1.0);
        float _wProfile = mix(1.0, 1.0 - pow(_h, 1.32) * 0.84, _taper);
        if (_h > 0.72) {
          float _topT = (_h - 0.72) / 0.28;
          _wProfile *= mix(1.0, mix(1.0, 0.34, _round), _topT * _topT);
        }
        transformed.x *= _wProfile;
        transformed.z *= (0.22 + _taper * 0.95);`
      )
      .replace(
        '#include <project_vertex>',
        `
        #ifdef USE_INSTANCING
          vec3 _rootW = instanceMatrix[3].xyz;
          vec3 _upRaw = instanceMatrix[1].xyz;
          float _bladeH = max(0.05, length(_upRaw));
          vec3 _upW = _upRaw / _bladeH;
        #else
          vec3 _rootW = vec3(0.0);
          float _bladeH = 0.5;
          vec3 _upW = vec3(0.0, 1.0, 0.0);
        #endif

        float _bendH = clamp(uv.y, 0.0, 1.0);
        float _h2 = _bendH * _bendH;

        // Персональная дальность жизни листа (послойный LOD без сдвига сетки) + расширение вдали
        float _rLod = clamp(floor(aBladeParams.x) * 0.001, 0.0, 1.0);
        float _phase = fract(aBladeParams.x) * 6.2831853;
        float _keepCap = max(0.05, uLodRadii.z);
        float _avail = clamp(1.0 - _rLod / _keepCap, 0.0, 1.0);
        float _maxDist = uLodRadii.x + pow(_avail, 2.35) * max(6.0, uLodRadii.y - uLodRadii.x);
        float _camDist = length(_rootW - uFadeCenter);
        float _keepFade = smoothstep(_keepCap + 0.04, _keepCap - 0.04, _rLod);
        float _distScale = (1.0 - smoothstep(_maxDist - 6.0, _maxDist, _camDist)) * _keepFade;
        float _lodWidthBoost = uLodRadii.w * (1.0 + smoothstep(uLodRadii.x * 0.75, uLodRadii.y * 0.8, _camDist) * 0.78);

        vec3 _localP = transformed;
        _localP.x *= _lodWidthBoost * _distScale;
        _localP.y *= _distScale;
        _localP.z *= _distScale;
        vec4 _wp = vec4(_localP, 1.0);
        #ifdef USE_INSTANCING
          _wp = instanceMatrix * _wp;
        #endif

        // 1. Органические волны ветра по полю
        float _macroWave = sin(uFoliageTime * 1.75 + _rootW.x * 0.30 + _rootW.z * 0.24);
        float _wAmp = aBladeParams.y * uWindGlobal * _distScale;
        if (_wAmp > 0.002 && _bendH > 0.01) {
          float _gust = sin(uFoliageTime * 3.6 - _rootW.x * 0.75 + _phase * 1.5) * 0.28;
          float _sway = (_macroWave + _gust) * 0.19 * _wAmp * _bladeH * _h2;
          vec3 _wVec = vec3(uWindDir.x, 0.0, uWindDir.y);
          vec3 _wTang = _wVec - _upW * dot(_wVec, _upW);
          float _wtLen = length(_wTang);
          if (_wtLen > 0.001) {
            _wp.xyz += (_wTang / _wtLen) * _sway;
            _wp.xyz -= _upW * (abs(_sway) * 0.24);
          }
        }

        // 2. Стойкий плавный шлейф проминания из 2D Flow/Trail Map (1 texture2D вместо цикла!)
        float _crushShadow = 0.0;
        float _flex = aBladeParams.z;
        if (_flex > 0.01 && _bendH > 0.01 && _distScale > 0.02 && uTrailInfo.w > 0.5) {
          vec2 _tUv = (_rootW.xz - uTrailInfo.xy) / uTrailInfo.z;
          if (_tUv.x > 0.01 && _tUv.x < 0.99 && _tUv.y > 0.01 && _tUv.y < 0.99) {
            vec4 _tr = texture2D(uTrailMap, _tUv);
            float _yMask = 1.0 - smoothstep(3.5, 7.5, abs(_rootW.y - uTrailAnchorY));
            float _cAmt = clamp(_tr.b * _flex * _yMask, 0.0, 1.0);
            if (_cAmt > 0.01) {
              vec2 _pushXZ = (_tr.rg * 255.0 - 128.0) / 127.0;
              float _pLen = length(_pushXZ);
              vec3 _pDir = _pLen > 0.02 ? vec3(_pushXZ.x / _pLen, 0.0, _pushXZ.y / _pLen) : vec3(1.0, 0.0, 0.0);
              vec3 _tangPush = _pDir - _upW * dot(_pDir, _upW);
              float _tpLen = length(_tangPush);
              if (_tpLen > 0.001) {
                vec3 _dir = _tangPush / _tpLen;
                float _ang = min(1.46, _cAmt * 1.46);
                float _drop = (1.0 - cos(_ang)) * _bladeH * _bendH * 0.95;
                float _shift = sin(_ang) * _bladeH * _bendH * 0.95;
                _wp.xyz += _dir * _shift - _upW * _drop;
              }
              _crushShadow = _cAmt;
            }
          }
        }

        // Итоговый цвет: мягкий градиент корень->макушка + волны света + глубина в примятом следе
        float _fieldPatch = sin(_rootW.x * 0.17 + _rootW.z * 0.13) * cos(_rootW.x * 0.11 - _rootW.z * 0.19) * 0.5 + 0.5;
        vec3 _col = mix(aBaseColor, aTipColor, pow(_bendH, 0.72));
        _col *= mix(0.93, 1.09, _fieldPatch * 0.55 + (_macroWave * 0.5 + 0.5) * 0.45 * _bendH);
        _col *= mix(1.0, 0.72, _crushShadow * (1.0 - _bendH * 0.35));
        vFoliageColor = _col;

        vec4 mvPosition = modelViewMatrix * _wp;
        gl_Position = projectionMatrix * mvPosition;
        `
      )
      .replace(
        '#include <lights_lambert_vertex>',
        `#include <lights_lambert_vertex>
        // КРИТИЧЕСКИЙ ФИКС: обе стороны листа освещаются одинаково по нормали поверхности (убирает тёмные грани)
        #ifdef DOUBLE_SIDED
          vLightBack = vLightFront;
          vIndirectBack = vIndirectFront;
        #endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vFoliageColor;'
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb *= vFoliageColor;`
      );
  };
  return mat;
}

function createPrefabMaterial() {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true
  });
  mat.customProgramCacheKey = () => 'debix_surface_foliage_prefab_v2';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uFoliageTime = _uFoliageTime;
    shader.uniforms.uWindGlobal = _uWindGlobal;
    shader.uniforms.uWindDir = _uWindDir;
    shader.uniforms.uTrailMap = _uTrailMap;
    shader.uniforms.uTrailInfo = _uTrailInfo;
    shader.uniforms.uTrailAnchorY = _uTrailAnchorY;
    shader.uniforms.uFadeCenter = _uFadeCenter;
    shader.uniforms.uLodRadii = _uLodRadii;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aColor1;
        attribute vec3 aColor2;
        attribute vec4 aPrefabParams; // x=phase, y=windAmp, z=bendFlex, w=maxH
        uniform float uFoliageTime;
        uniform float uWindGlobal;
        uniform vec2 uWindDir;
        uniform sampler2D uTrailMap;
        uniform vec4 uTrailInfo;
        uniform float uTrailAnchorY;
        uniform vec3 uFadeCenter;
        uniform vec4 uLodRadii;
        varying vec3 vPropColor;`
      )
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        float _cMask = color.r;
        float _cShade = color.g;
        vec3 _mixed = _cMask < 0.25 ? aColor2 : (_cMask < 0.75 ? vec3(1.0, 0.88, 0.30) : aColor1);
        vPropColor = _mixed * _cShade;`
      )
      .replace(
        '#include <project_vertex>',
        `
        #ifdef USE_INSTANCING
          vec3 _rootW = instanceMatrix[3].xyz;
          vec3 _upRaw = instanceMatrix[1].xyz;
          float _scH = max(0.05, length(_upRaw));
          vec3 _upW = _upRaw / _scH;
        #else
          vec3 _rootW = vec3(0.0);
          float _scH = 1.0;
          vec3 _upW = vec3(0.0, 1.0, 0.0);
        #endif

        float _rLod = clamp(floor(aPrefabParams.x) * 0.001, 0.0, 1.0);
        float _phase = fract(aPrefabParams.x) * 6.2831853;
        float _maxDist = 45.0 + (1.0 - _rLod) * 43.0;
        float _camDist = length(_rootW - uFadeCenter);
        float _distScale = 1.0 - smoothstep(_maxDist - 7.0, _maxDist, _camDist);

        vec4 _wp = vec4(transformed * _distScale, 1.0);
        #ifdef USE_INSTANCING
          _wp = instanceMatrix * _wp;
        #endif

        float _ph = clamp(position.y / max(0.08, aPrefabParams.w), 0.0, 1.0);
        float _wAmp = aPrefabParams.y * uWindGlobal * _distScale;
        if (_wAmp > 0.002 && _ph > 0.05) {
          float _sway = sin(uFoliageTime * 1.9 + _rootW.x * 0.4 + _rootW.z * 0.35 + _phase) * 0.09 * _wAmp * _scH * _ph;
          _wp.x += uWindDir.x * _sway;
          _wp.z += uWindDir.y * _sway;
        }
        if (aPrefabParams.z > 0.01 && _ph > 0.05 && uTrailInfo.w > 0.5) {
          vec2 _tUv = (_rootW.xz - uTrailInfo.xy) / uTrailInfo.z;
          if (_tUv.x > 0.01 && _tUv.x < 0.99 && _tUv.y > 0.01 && _tUv.y < 0.99) {
            vec4 _tr = texture2D(uTrailMap, _tUv);
            float _yMask = 1.0 - smoothstep(3.5, 7.5, abs(_rootW.y - uTrailAnchorY));
            float _c = clamp(_tr.b * aPrefabParams.z * _yMask, 0.0, 1.0);
            if (_c > 0.01) {
              vec2 _pushXZ = (_tr.rg * 255.0 - 128.0) / 127.0;
              float _pLen = length(_pushXZ);
              vec3 _pDir = _pLen > 0.02 ? vec3(_pushXZ.x / _pLen, 0.0, _pushXZ.y / _pLen) : vec3(1.0, 0.0, 0.0);
              _wp.xyz += _pDir * (_c * 0.28 * _scH * _ph) - _upW * (_c * 0.18 * _scH * _ph);
            }
          }
        }
        vec4 mvPosition = modelViewMatrix * _wp;
        gl_Position = projectionMatrix * mvPosition;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vPropColor;'
      )
      .replace(
        '#include <color_fragment>',
        `diffuseColor.rgb *= vPropColor;`
      );
  };
  return mat;
}

const _stgBladeMat = new Float32Array(MAX_FOLIAGE_BLADES * 16);
const _stgBladeBase = new Float32Array(MAX_FOLIAGE_BLADES * 3);
const _stgBladeTip = new Float32Array(MAX_FOLIAGE_BLADES * 3);
const _stgBladePar = new Float32Array(MAX_FOLIAGE_BLADES * 4);
let _gpuBuffersAllocated = false;
let _hasAnyCrushable = false;
let _needsStreaming = true;
let _job = null;

function ensureFoliageMeshes() {
  if (_inited) return;
  _inited = true;

  const bladeMat = createFoliageBladeMaterial();
  const createBladeSlot = () => {
    const geo = createStylizedBladeGeometry();
    const baseArr = new Float32Array(MAX_FOLIAGE_BLADES * 3);
    const baseAttr = new THREE.InstancedBufferAttribute(baseArr, 3);
    baseAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aBaseColor', baseAttr);

    const tipArr = new Float32Array(MAX_FOLIAGE_BLADES * 3);
    const tipAttr = new THREE.InstancedBufferAttribute(tipArr, 3);
    tipAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aTipColor', tipAttr);

    const parArr = new Float32Array(MAX_FOLIAGE_BLADES * 4);
    const parAttr = new THREE.InstancedBufferAttribute(parArr, 4);
    parAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aBladeParams', parAttr);

    const mesh = new THREE.InstancedMesh(geo, bladeMat, MAX_FOLIAGE_BLADES);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    mesh.userData.noCollider = true;
    mesh.userData.isSurfaceFoliageMesh = true;
    mesh.raycast = () => {};
    scene.add(mesh);
    return { mesh, baseArr, baseAttr, tipArr, tipAttr, parArr, parAttr, uploaded: false };
  };

  _bladeSlots = [createBladeSlot(), createBladeSlot()];
  _activeBladeSlot = 0;
  _bladeMesh = _bladeSlots[0].mesh;

  const sharedPrefabMat = createPrefabMaterial();
  for (const def of BUILTIN_FOLIAGE_PREFABS) {
    const geo = createPrefabGeometry(def.type);
    const c1Arr = new Float32Array(MAX_PREFAB_PER_TYPE * 3);
    const c1Attr = new THREE.InstancedBufferAttribute(c1Arr, 3);
    c1Attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aColor1', c1Attr);

    const c2Arr = new Float32Array(MAX_PREFAB_PER_TYPE * 3);
    const c2Attr = new THREE.InstancedBufferAttribute(c2Arr, 3);
    c2Attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aColor2', c2Attr);

    const paramsArr = new Float32Array(MAX_PREFAB_PER_TYPE * 4);
    const paramsAttr = new THREE.InstancedBufferAttribute(paramsArr, 4);
    paramsAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPrefabParams', paramsAttr);

    const im = new THREE.InstancedMesh(geo, sharedPrefabMat, MAX_PREFAB_PER_TYPE);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.castShadow = false;
    im.receiveShadow = true;
    im.frustumCulled = false;
    im.visible = false;
    im.count = 0;
    im.userData.noCollider = true;
    im.userData.isSurfaceFoliageMesh = true;
    im.raycast = () => {};
    scene.add(im);

    _prefabBatches[def.type] = {
      mesh: im,
      c1Arr, c1Attr,
      c2Arr, c2Attr,
      paramsArr, paramsAttr,
      stgMat: new Float32Array(MAX_PREFAB_PER_TYPE * 16),
      stgC1: new Float32Array(MAX_PREFAB_PER_TYPE * 3),
      stgC2: new Float32Array(MAX_PREFAB_PER_TYPE * 3),
      stgPar: new Float32Array(MAX_PREFAB_PER_TYPE * 4),
      stgCount: 0,
      count: 0,
      maxH: def.type === 'flower' ? 0.38 : (def.type === 'bush' ? 0.48 : (def.type === 'mushroom' ? 0.30 : 0.20))
    };
  }

  _customBbmGroup = new THREE.Group();
  _customBbmGroup.userData.noCollider = true;
  _customBbmGroup.userData.isSurfaceFoliageMesh = true;
  scene.add(_customBbmGroup);
}

/* ---------- ОБРЕЗКА И ОГИБАНИЕ ПЕРЕСЕКАЮЩИХ ОБЪЕКТОВ (OBB / SPHERE / CYLINDER) ---------- */

const _vObsLoc = new THREE.Vector3();
const _vObsPushW = new THREE.Vector3();
const _avoidRes = { cut: false, bendX: 0, bendY: 0, bendZ: 0, bendAmt: 0, heightScale: 1.0 };

function collectNearbySolidObstacles(ownerBox, margin) {
  const out = [];
  const blocks = S.allBlocks || [];
  const x0 = ownerBox.x0 - margin - 0.15;
  const x1 = ownerBox.x1 + margin + 0.15;
  const y0 = ownerBox.y0 - margin - 0.15;
  const y1 = ownerBox.y1 + margin + 0.35;
  const z0 = ownerBox.z0 - margin - 0.15;
  const z1 = ownerBox.z1 + margin + 0.15;

  for (let i = 0; i < blocks.length; i++) {
    const o = blocks[i];
    if (!o || o === ownerBox || !o.m || o.isDisabled || o._depletedDisabled || o._isCarriedByPlayer) continue;
    if (o.matterState !== 'solid' || o.isDynamicPhysics) continue;
    if (o.components && (!o.components.geometry?.enabled || !o.components.physics?.enabled)) continue;
    if (o.x1 < x0 || o.x0 > x1 || o.y1 < y0 || o.y0 > y1 || o.z1 < z0 || o.z0 > z1) continue;
    out.push(o);
  }
  return out;
}

function evaluateObstacleAvoidance(wx, wy, wz, nx, ny, nz, margin, obstacles) {
  _avoidRes.cut = false;
  _avoidRes.bendX = 0;
  _avoidRes.bendY = 0;
  _avoidRes.bendZ = 0;
  _avoidRes.bendAmt = 0;
  _avoidRes.heightScale = 1.0;

  if (!obstacles || obstacles.length === 0) return _avoidRes;

  const px = wx + nx * 0.07;
  const py = wy + ny * 0.07;
  const pz = wz + nz * 0.07;

  let totalBx = 0, totalBy = 0, totalBz = 0;
  let maxBend = 0;

  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    if (px < o.x0 - margin || px > o.x1 + margin ||
        py < o.y0 - margin || py > o.y1 + margin ||
        pz < o.z0 - margin || pz > o.z1 + margin) {
      continue;
    }

    _vObsLoc.set(px - o.m.position.x, py - o.m.position.y, pz - o.m.position.z);
    if (o.isRotated) _vObsLoc.applyQuaternion(o.invQuat);

    let sd = 999;
    let locOutX = 0, locOutY = 0, locOutZ = 0;
    const shape = o.effectiveColliderShape || o.shape || 'box';

    if (shape === 'sphere') {
      const r = (o.hx + o.hy + o.hz) / 3;
      const dist = _vObsLoc.length();
      sd = dist - r;
      if (dist > 0.0001) { locOutX = _vObsLoc.x / dist; locOutY = _vObsLoc.y / dist; locOutZ = _vObsLoc.z / dist; }
    } else if (shape === 'cylinder' || shape === 'capsule') {
      const r = (o.hx + o.hz) * 0.5;
      const dr = Math.hypot(_vObsLoc.x, _vObsLoc.z) - r;
      const dy = Math.abs(_vObsLoc.y) - o.hy;
      sd = Math.hypot(Math.max(dr, 0), Math.max(dy, 0)) + Math.min(Math.max(dr, dy), 0);
      if (dr >= dy) {
        const lenXZ = Math.hypot(_vObsLoc.x, _vObsLoc.z) || 1;
        locOutX = _vObsLoc.x / lenXZ;
        locOutZ = _vObsLoc.z / lenXZ;
      } else {
        locOutY = _vObsLoc.y >= 0 ? 1 : -1;
      }
    } else {
      const qx = Math.abs(_vObsLoc.x) - o.hx;
      const qy = Math.abs(_vObsLoc.y) - o.hy;
      const qz = Math.abs(_vObsLoc.z) - o.hz;
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
      sd = Math.hypot(ox, oy, oz) + Math.min(Math.max(qx, qy, qz), 0);
      if (ox > 0 || oy > 0 || oz > 0) {
        const l = Math.hypot(ox, oy, oz) || 1;
        locOutX = (_vObsLoc.x >= 0 ? ox : -ox) / l;
        locOutY = (_vObsLoc.y >= 0 ? oy : -oy) / l;
        locOutZ = (_vObsLoc.z >= 0 ? oz : -oz) / l;
      } else {
        if (qx >= qy && qx >= qz) locOutX = _vObsLoc.x >= 0 ? 1 : -1;
        else if (qy >= qx && qy >= qz) locOutY = _vObsLoc.y >= 0 ? 1 : -1;
        else locOutZ = _vObsLoc.z >= 0 ? 1 : -1;
      }
    }

    if (sd < 0.04) {
      _avoidRes.cut = true;
      return _avoidRes;
    }

    if (sd < margin) {
      const f = 1 - sd / margin;
      _vObsPushW.set(locOutX, locOutY, locOutZ);
      if (o.isRotated) _vObsPushW.applyQuaternion(o.m.quaternion);
      const dotN = _vObsPushW.x * nx + _vObsPushW.y * ny + _vObsPushW.z * nz;
      _vObsPushW.x -= nx * dotN;
      _vObsPushW.y -= ny * dotN;
      _vObsPushW.z -= nz * dotN;
      const pLen = _vObsPushW.length();
      if (pLen > 0.001) {
        totalBx += (_vObsPushW.x / pLen) * f;
        totalBy += (_vObsPushW.y / pLen) * f;
        totalBz += (_vObsPushW.z / pLen) * f;
        if (f > maxBend) maxBend = f;
      }
    }
  }

  if (maxBend > 0.01) {
    const bLen = Math.hypot(totalBx, totalBy, totalBz) || 1;
    _avoidRes.bendX = totalBx / bLen;
    _avoidRes.bendY = totalBy / bLen;
    _avoidRes.bendZ = totalBz / bLen;
    _avoidRes.bendAmt = maxBend;
    _avoidRes.heightScale = clamp(0.66 + (1 - maxBend) * 0.34, 0.52, 1.0);
  }
  return _avoidRes;
}

/* ---------- БЫСТРАЯ ZERO-ALLOC ГЕНЕРАЦИЯ ВОРСА И ПУЧКОВ ---------- */

let _dirty = true;
let _rebuildCooldown = 0;
let _hasWindowedBlocks = false;
let _targetLodInnerR = 18.0;
let _targetLodOuterR = 56.0;
let _targetKeepCap = 1.06;
let _targetWidthBoost = 1.0;
const _lastGenAnchor = new THREE.Vector3(99999, 0, 99999);

export function markFoliageDirty() {
  _dirty = true;
}

const _vUp = new THREE.Vector3(0, 1, 0);
const _vNorm = new THREE.Vector3();
const _vWorldPos = new THREE.Vector3();
const _vLocPos = new THREE.Vector3();
const _vAnchorLoc = new THREE.Vector3();
const _vTangU = new THREE.Vector3();
const _vTangV = new THREE.Vector3();
const _vBendAxis = new THREE.Vector3();
const _vFaceN = new THREE.Vector3();
const _vFacePt = new THREE.Vector3();
const _vStampN = new THREE.Vector3();
const _qSurf = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _qTilt = new THREE.Quaternion();
const _qFinal = new THREE.Quaternion();
const _eTmp = new THREE.Euler(0, 0, 0, 'XYZ');
const _mInst = new THREE.Matrix4();
const _mInvBlock = new THREE.Matrix4();
const _vScale = new THREE.Vector3();
const _cBase = new THREE.Color();
const _cTip = new THREE.Color();
const _cSurf = new THREE.Color();
const _cP1 = new THREE.Color();
const _cP2 = new THREE.Color();
const _cTint = new THREE.Color();

// Точно оценивает число травинок в круге видимости (36 точек на грань, ~0.02 мс)
function estimateCandidateBlades(candidates, anchorX, anchorY, anchorZ, innerR, outerR, keepCap, margin) {
  let total = 0;
  const maxR = outerR + margin;
  const innerPlusM = innerR + margin;
  const spanR = Math.max(0.1, outerR - innerR);
  const kCap = clamp(keepCap, 0.1, 1.0);

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.hasCover) {
      const b = c.b;
      const dens = clamp(Number(c.fd.density) || 24, 1, 90);
      const aLoc = c.anchorLocal;
      for (let fi = 0; fi < c.faceList.length; fi++) {
        const f = c.faceList[fi];
        const uHalf = maxR / Math.max(0.01, f.lenU);
        const vHalf = maxR / Math.max(0.01, f.lenV);
        const u0 = clamp(aLoc.getComponent(f.uAxis) - uHalf + 0.5, 0, 1);
        const u1 = clamp(aLoc.getComponent(f.uAxis) + uHalf + 0.5, 0, 1);
        const v0 = clamp(aLoc.getComponent(f.vAxis) - vHalf + 0.5, 0, 1);
        const v1 = clamp(aLoc.getComponent(f.vAxis) + vHalf + 0.5, 0, 1);
        const uSpan = u1 - u0;
        const vSpan = v1 - v0;
        if (uSpan <= 0.0001 || vSpan <= 0.0001) continue;

        const subArea = (uSpan * f.lenU) * (vSpan * f.lenV) / 36;
        let keepSum = 0;
        for (let su = 0; su < 6; su++) {
          const nu = u0 + ((su + 0.5) / 6) * uSpan - 0.5;
          for (let sv = 0; sv < 6; sv++) {
            const nv = v0 + ((sv + 0.5) / 6) * vSpan - 0.5;
            _vFacePt.set(0, 0, 0);
            _vFacePt.setComponent(f.uAxis, nu);
            _vFacePt.setComponent(f.vAxis, nv);
            _vFacePt.setComponent(f.nAxis, f.nSign * 0.5);
            _vFacePt.applyMatrix4(b.m.matrixWorld);
            const d = Math.hypot(_vFacePt.x - anchorX, _vFacePt.y - anchorY, _vFacePt.z - anchorZ);
            if (d <= innerPlusM) {
              keepSum += kCap;
            } else if (d < maxR) {
              const t = (d - innerPlusM) / spanR;
              keepSum += Math.max(0, 1.0 - Math.pow(t, 0.4255)) * kCap;
            }
          }
        }
        total += keepSum * subArea * dens;
      }
    }
    if (c.hasStamps) total += c.stampsCount * 32;
  }
  return total;
}

function makeSurfaceBasis(nx, ny, nz) {
  _vNorm.set(nx, ny, nz).normalize();
  if (Math.abs(_vNorm.y) < 0.98) {
    _vTangU.set(-_vNorm.z, 0, _vNorm.x).normalize();
  } else {
    _vTangU.set(1, 0, 0);
  }
  _vTangV.crossVectors(_vNorm, _vTangU).normalize();
}

function clearCustomBbmProps() {
  if (!_customBbmGroup) return;
  while (_customBbmGroup.children.length > 0) {
    _customBbmGroup.remove(_customBbmGroup.children[0]);
  }
  _customBbmPool.length = 0;
}

function applyFastColorVariation(col, nVal, strength) {
  if (strength <= 0.001) return;
  const s = (nVal - 0.5) * 2.0 * strength;
  // Лёгкий тёплый/холодный сдвиг яркости без аллокации HSL-объекта
  col.r = clamp(col.r * (1 + s * 0.45) + s * 0.04, 0.02, 1.0);
  col.g = clamp(col.g * (1 + s * 0.38) + s * 0.03, 0.02, 1.0);
  col.b = clamp(col.b * (1 - s * 0.25), 0.02, 1.0);
}

const _modOut = { erased: false, heightMult: 1.0, tintBlend: 0, tintBase: null, tintTip: null };

function evaluateModifierStamps(wx, wy, wz, modStamps, minStampIdx = 0) {
  _modOut.erased = false;
  _modOut.heightMult = 1.0;
  _modOut.tintBlend = 0;
  _modOut.tintBase = null;
  _modOut.tintTip = null;

  for (let i = minStampIdx; i < modStamps.length; i++) {
    const ms = modStamps[i];
    const dx = wx - ms.wx, dy = wy - ms.wy, dz = wz - ms.wz;
    const dSq = dx * dx + dy * dy + dz * dz;
    const r = ms.radius;
    if (dSq > r * r) continue;

    const d = Math.sqrt(dSq);
    const hardR = r * clamp(ms.hardness ?? 0.65, 0.05, 0.99);
    const falloff = d <= hardR ? 1.0 : clamp(1 - (d - hardR) / Math.max(0.001, r - hardR), 0, 1);
    const eff = falloff * clamp(ms.strength ?? 0.85, 0.05, 1.0);

    if (ms.mode === 'erase') {
      if (eff >= 0.45 || fastHash3(Math.round(wx * 10), Math.round(wy * 10), Math.round(wz * 10), ms.seed || i) < eff) {
        _modOut.erased = true;
        return _modOut;
      }
    } else if (ms.mode === 'height') {
      _modOut.heightMult = clamp(_modOut.heightMult + (Number(ms.heightDelta) || 0.35) * eff, 0.2, 3.0);
    } else if (ms.mode === 'tint') {
      _modOut.tintBlend = clamp(eff, 0, 1);
      _modOut.tintBase = ms.colorBase;
      _modOut.tintTip = ms.colorTip;
    }
  }
  return _modOut;
}

function _pushTuftOrPrefabToJob(
  job, wx, wy, wz, nx, ny, nz,
  cfg, seedVal, blockColorHex, obstacles, modStamps, modStartIdx,
  isPrefabOnly, baseTuftsPerSqM, cellU, cellF, cellV, dAnch
) {
  const { lodInnerR, lodOuterR, keepCap, searchMargin, prefabMaxR, customModels } = job;
  const clumpSize = clamp(Math.round(Number(cfg.clumpSize) || 4), 1, 6);
  const keepLimit = Math.min(1.0, keepCap + 0.05);
  const prefabs = cfg.mixPrefabs;
  const whole = job.wholeScene;
  const hasPrefabs = Array.isArray(prefabs) && prefabs.length > 0 && (whole || dAnch <= prefabMaxR);

  const blade0RLod = clamp(fastHash3(cellU, cellF, cellV, seedVal + 53) / clumpSize, 0, 0.999);
  const avail0 = clamp(1 - blade0RLod / Math.max(0.05, keepCap), 0, 1);
  const maxDist0 = lodInnerR + Math.pow(avail0, 2.35) * Math.max(6.0, lodOuterR - lodInnerR);
  const canEmitBlades = !isPrefabOnly && (whole || (blade0RLod < keepLimit && dAnch <= maxDist0 + searchMargin));

  if (!isPrefabOnly && (!canEmitBlades || dAnch > lodInnerR)) {
    job.anyClipped = true;
  }

  let chosenPf = null;
  let chosenPfIdx = -1;
  let chosenPfRLod = 0;
  if (hasPrefabs) {
    const roll = fastHash3(cellU, cellF, cellV, seedVal + 101);
    const freqMult = clamp(Number(cfg.prefabFreqMult ?? 1.0), 0, 5.0);
    let acc = 0;
    for (let pi = 0; pi < prefabs.length; pi++) {
      const pf = prefabs[pi];
      if (!pf || pf.enabled === false) continue;
      const rate100 = pf.ratePer100 !== undefined
        ? clamp(Number(pf.ratePer100) || 0, 0, 120)
        : clamp((Number(pf.chance) || 0.03) * 60, 0, 120);
      const perSqM = (rate100 * 0.01) * freqMult;
      const ch = isPrefabOnly
        ? clamp(perSqM * 1.8, 0.02, 0.85)
        : clamp(perSqM / Math.max(0.2, baseTuftsPerSqM), 0, 0.65);
      acc += ch;
      if (roll < acc) {
        const pfRLod = clamp(fastHash3(cellU + 7, cellF, cellV - 11, seedVal + 77 + pi), 0, 0.999);
        const pfMaxD = 45.0 + (1 - pfRLod) * 43.0;
        if (whole || dAnch <= pfMaxD + searchMargin) {
          chosenPf = pf;
          chosenPfIdx = pi;
          chosenPfRLod = pfRLod;
        } else {
          job.anyClipped = true;
        }
        break;
      }
    }
  }

  if (!canEmitBlades && !chosenPf) return;

  let hMult = 1.0;
  let tintBlend = 0;
  let tintBase = null;
  let tintTip = null;
  if (modStamps && modStamps.length > modStartIdx) {
    const mod = evaluateModifierStamps(wx, wy, wz, modStamps, modStartIdx);
    if (mod.erased) return;
    hMult = mod.heightMult;
    tintBlend = mod.tintBlend;
    tintBase = mod.tintBase;
    tintTip = mod.tintTip;
  }

  let avoid = null;
  if (cfg.avoidObstacles !== false && obstacles.length > 0) {
    avoid = evaluateObstacleAvoidance(wx, wy, wz, nx, ny, nz, clamp(Number(cfg.avoidMargin) || 0.36, 0.08, 1.2), obstacles);
    if (avoid.cut) return;
  }

  const useNoise = cfg.noiseEnabled !== false;
  const nScale = Math.max(0.05, Number(cfg.noiseScale) || 0.26);
  const nField = useNoise ? fastNoise2(wx * nScale, wz * nScale, seedVal) : 0.5;
  const nCol = useNoise ? fastNoise2(wx * nScale * 0.8 + 13.7, wz * nScale * 0.8 - 8.3, seedVal + 19) : 0.5;
  const minCrushH = clamp(Number(cfg.minCrushHeight ?? 0.28), 0, 2.0);
  const bendFlex = clamp(Number(cfg.bendFlex) ?? 1.0, 0, 1.8);

  makeSurfaceBasis(nx, ny, nz);
  _qSurf.setFromUnitVectors(_vUp, _vNorm);

  // 1. Примешиваемый префаб (запись в стейджинг-буфер)
  if (chosenPf) {
    const pf = chosenPf;
    const pfScale = clamp(Number(pf.scale) || 1.0, 0.2, 4.0) * (useNoise ? (0.82 + nField * 0.4) : 1.0) * hMult * (avoid ? avoid.heightScale : 1.0);
    const yaw = fastHash3(cellU + 13, cellF, cellV - 5, seedVal + chosenPfIdx) * Math.PI * 2;
    _qYaw.setFromAxisAngle(_vUp, yaw);
    _qFinal.copy(_qSurf).multiply(_qYaw);

    if (pf.type === 'bbmodel' && pf.bbmodelId) {
      if (job.bbmSpecs.length < MAX_CUSTOM_BBM_PROPS) {
        const md = customModels.find(m => m && m.id === pf.bbmodelId);
        if (md) {
          job.bbmSpecs.push({
            md, color: pf.color || '#ffffff',
            wx, wy, wz,
            qx: _qFinal.x, qy: _qFinal.y, qz: _qFinal.z, qw: _qFinal.w,
            scale: pfScale * 0.45
          });
        }
      }
    } else {
      const batch = _prefabBatches[pf.type];
      if (batch && batch.stgCount < MAX_PREFAB_PER_TYPE) {
        const idx = batch.stgCount++;
        _vWorldPos.set(wx, wy, wz);
        _vScale.set(pfScale, pfScale, pfScale);
        _mInst.compose(_vWorldPos, _qFinal, _vScale);
        _mInst.toArray(batch.stgMat, idx * 16);

        _cP1.set(pf.color || '#ffe066');
        _cP2.set(pf.color2 || '#239453');
        if (useNoise) applyFastColorVariation(_cP1, nCol, (cfg.colorNoise || 0.14) * 0.7);

        const o3 = idx * 3;
        batch.stgC1[o3] = _cP1.r; batch.stgC1[o3 + 1] = _cP1.g; batch.stgC1[o3 + 2] = _cP1.b;
        batch.stgC2[o3] = _cP2.r; batch.stgC2[o3 + 1] = _cP2.g; batch.stgC2[o3 + 2] = _cP2.b;

        const pfRealH = pfScale * batch.maxH;
        const pfFlex = (pf.type === 'pebble' || pfRealH <= minCrushH)
          ? 0.0
          : clamp(bendFlex, 0, 1.5) * clamp((pfRealH - minCrushH) / 0.08, 0.25, 1.0);
        if (pfFlex > 0.01) job.hasAnyCrushable = true;

        const o4 = idx * 4;
        batch.stgPar[o4] = Math.floor(chosenPfRLod * 1000) + clamp((yaw / 6.2831853) * 0.99, 0, 0.99);
        batch.stgPar[o4 + 1] = pf.type === 'pebble' ? 0.0 : clamp(Number(cfg.windStrength) ?? 0.65, 0, 2.0) * 0.7;
        batch.stgPar[o4 + 2] = pfFlex;
        batch.stgPar[o4 + 3] = batch.maxH;
      }
    }
  }

  if (!canEmitBlades) return;

  // 2. Веерный кучный пучок ворсинок/травинок (запись в стейджинг-буфер)
  const clumpSpread = clamp(Number(cfg.clumpSpread) || 0.24, 0.02, 0.65);
  const baseW = clamp(Number(cfg.bladeWidth) || 0.21, 0.02, 0.65);
  const baseH = clamp(Number(cfg.bladeHeight) || 0.56, 0.05, 3.0);
  const taper = clamp(Number(cfg.tipTaper ?? 0.78), 0, 0.99);
  const roundness = clamp(Number(cfg.cornerRoundness ?? 0.55), 0, 0.99);
  const packedShape = Math.floor(taper * 100) + roundness;

  const hNoise = useNoise ? clamp(Number(cfg.heightNoise) || 0.42, 0, 0.85) : 0;
  const wNoise = useNoise ? clamp(Number(cfg.widthNoise) || 0.22, 0, 0.7) : 0;
  const tNoise = useNoise ? clamp(Number(cfg.tiltNoise) || 0.5, 0, 1.0) : 0;
  const cNoise = useNoise ? clamp(Number(cfg.colorNoise) || 0.14, 0, 0.55) : 0;
  const windAmp = clamp(Number(cfg.windStrength) ?? 0.72, 0, 2.5);
  const groundBlend = clamp(Number(cfg.groundBlend ?? 0.22), 0, 1.0);

  const baseYaw0 = fastHash3(cellU, cellF, cellV, seedVal + 3) * Math.PI * 2;
  const splayBase = 0.22 + taper * 0.28;

  if (groundBlend > 0.01 && blockColorHex) {
    _cSurf.set(blockColorHex);
  }

  for (let c = 0; c < clumpSize; c++) {
    if (job.bladeCount >= MAX_FOLIAGE_BLADES) return;

    const bRLod = clamp((c + fastHash3(cellU + c * 19, cellF, cellV - c * 11, seedVal + 53)) / clumpSize, 0, 0.999);
    if (!whole) {
      if (bRLod >= keepLimit) continue;
      const bAvail = clamp(1 - bRLod / Math.max(0.05, keepCap), 0, 1);
      const bMaxDist = lodInnerR + Math.pow(bAvail, 2.35) * Math.max(6.0, lodOuterR - lodInnerR);
      if (dAnch > bMaxDist + searchMargin) continue;
    }

    const r1 = fastHash3(cellU + c * 17, cellF, cellV - c * 13, seedVal);
    const r2 = fastHash3(cellU - c * 23, cellF + 5, cellV + c * 19, seedVal + 13);
    const r3 = fastHash3(cellU + c * 31, cellF - 3, cellV + c * 7, seedVal + 29);

    const fanAng = baseYaw0 + (c / clumpSize) * Math.PI * 2 + (r1 - 0.5) * 0.65;
    const radOff = (0.25 + r2 * 0.75) * clumpSpread;
    const cosA = Math.cos(fanAng);
    const sinA = Math.sin(fanAng);

    const bx = wx + (_vTangU.x * cosA + _vTangV.x * sinA) * radOff;
    const by = wy + (_vTangU.y * cosA + _vTangV.y * sinA) * radOff;
    const bz = wz + (_vTangU.z * cosA + _vTangV.z * sinA) * radOff;

    const hVar = 1 + ((nField - 0.5) * 1.15 + (r3 - 0.5) * 0.75) * hNoise;
    const wVar = 1 + (r2 - 0.5) * 1.6 * wNoise;
    const finalW = Math.max(0.02, baseW * wVar);
    const finalH = Math.max(0.04, baseH * hVar * hMult * (avoid ? avoid.heightScale : 1.0));

    // Проминание отключается для короткой травы <= minCrushHeight (экономит и CPU, и GPU)
    const effFlex = finalH <= minCrushH
      ? 0.0
      : bendFlex * clamp((finalH - minCrushH) / 0.08, 0.25, 1.0);
    if (effFlex > 0.01) job.hasAnyCrushable = true;

    const bladeYaw = Math.atan2(cosA, sinA);
    _qYaw.setFromAxisAngle(_vUp, bladeYaw);
    _qFinal.copy(_qSurf).multiply(_qYaw);

    const outLean = splayBase + (r2 - 0.3) * tNoise * 0.45;
    const sideRoll = (r3 - 0.5) * tNoise * 0.35;
    _eTmp.set(outLean, 0, sideRoll);
    _qTilt.setFromEuler(_eTmp);
    _qFinal.multiply(_qTilt);

    if (avoid && avoid.bendAmt > 0.02) {
      _vBendAxis.crossVectors(_vNorm, _vObsPushW.set(avoid.bendX, avoid.bendY, avoid.bendZ));
      if (_vBendAxis.lengthSq() > 0.0001) {
        _vBendAxis.normalize();
        _qTilt.setFromAxisAngle(_vBendAxis, avoid.bendAmt * 0.75);
        _qFinal.premultiply(_qTilt);
      }
    }

    const idx = job.bladeCount++;
    _vWorldPos.set(bx, by, bz);
    _vScale.set(finalW, finalH, finalW);
    _mInst.compose(_vWorldPos, _qFinal, _vScale);
    _mInst.toArray(_stgBladeMat, idx * 16);

    if (cfg.matchSurfaceColor && blockColorHex) {
      _cBase.set(blockColorHex).multiplyScalar(0.84);
      _cTip.set(blockColorHex);
      _cTip.r = clamp(_cTip.r * 1.12 + 0.04, 0.02, 1.0);
      _cTip.g = clamp(_cTip.g * 1.12 + 0.04, 0.02, 1.0);
      _cTip.b = clamp(_cTip.b * 1.12 + 0.04, 0.02, 1.0);
    } else {
      _cBase.set(cfg.colorBase || '#188c4f');
      _cTip.set(cfg.colorTip || '#53e37c');
      if (groundBlend > 0.01 && blockColorHex) {
        _cBase.lerp(_cSurf, groundBlend * 0.65);
        _cTip.lerp(_cSurf, groundBlend * 0.22);
      }
    }
    if (tintBlend > 0.01 && tintBase && tintTip) {
      _cTint.set(tintBase);
      _cBase.lerp(_cTint, tintBlend);
      _cTint.set(tintTip);
      _cTip.lerp(_cTint, tintBlend);
    }
    if (cNoise > 0.001) {
      const localN = clamp(nCol * 0.78 + r3 * 0.22, 0, 1);
      applyFastColorVariation(_cBase, localN, cNoise);
      applyFastColorVariation(_cTip, localN, cNoise);
    }

    const o3 = idx * 3;
    _stgBladeBase[o3]     = _cBase.r;
    _stgBladeBase[o3 + 1] = _cBase.g;
    _stgBladeBase[o3 + 2] = _cBase.b;
    _stgBladeTip[o3]      = _cTip.r;
    _stgBladeTip[o3 + 1]  = _cTip.g;
    _stgBladeTip[o3 + 2]  = _cTip.b;

    const o4 = idx * 4;
    _stgBladePar[o4]     = Math.floor(bRLod * 1000) + clamp(r1 * 0.99, 0, 0.99);
    _stgBladePar[o4 + 1] = windAmp;
    _stgBladePar[o4 + 2] = effFlex;
    _stgBladePar[o4 + 3] = packedShape;
  }
}

function _createFoliageRebuildJob() {
  ensureFoliageMeshes();

  const wasFirstBuild = _lastGenAnchor.x > 90000;
  const anchorX = (S.state === 'play' && S.player) ? S.player.x : camera.position.x;
  const anchorY = (S.state === 'play' && S.player) ? S.player.y : camera.position.y;
  const anchorZ = (S.state === 'play' && S.player) ? S.player.z : camera.position.z;
  _lastGenAnchor.set(anchorX, anchorY, anchorZ);

  for (const k in _prefabBatches) _prefabBatches[k].stgCount = 0;

  const isEdit = S.state === 'edit';
  const baseInnerR = isEdit ? 26.0 : 22.0;
  const baseOuterR = isEdit ? 96.0 : 82.0;
  const searchMargin = 14.0;
  const prefabMaxR = 88.0 + searchMargin;
  const prefabMaxRSq = prefabMaxR * prefabMaxR;
  const maxR = Math.max(baseOuterR + searchMargin, prefabMaxR);
  const blocks = S.allBlocks || [];

  // Если вся трава сцены целиком влезает в один буфер — строим её один раз (0 перезаливок GPU при ходьбе)
  let totalSceneBladesEst = 0;
  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    if (!b || !b.m || b.isDisabled || b._depletedDisabled || b.editorHidden) continue;
    if (!b.components?.foliage?.enabled || !b.foliageData) continue;
    const fd = ensureFoliageData(b);
    if (fd.coverSurface) {
      const dens = clamp(Number(fd.density) || 24, 1, 90);
      const fm = fd.faces || 'top';
      let area = b.w * b.d;
      if (fm === 'top_sides' || fm === 'all') area += 2 * (b.w * b.h + b.d * b.h);
      if (fm === 'all') area += b.w * b.d;
      totalSceneBladesEst += area * dens;
    }
    if (Array.isArray(fd.paintedStamps) && fd.paintedStamps.length > 0) {
      totalSceneBladesEst += fd.paintedStamps.length * 36;
    }
  }
  const wholeScene = totalSceneBladesEst <= MAX_FOLIAGE_BLADES * 0.94;

  const candidates = [];
  let anyClipped = false;

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    if (!b || !b.m || b.isDisabled || b._depletedDisabled || b.editorHidden) continue;
    if (!b.components?.foliage?.enabled || !b.foliageData) continue;
    const fd = ensureFoliageData(b);
    const hasCover = Boolean(fd.coverSurface);
    const stamps = fd.paintedStamps || [];
    const hasStamps = stamps.length > 0;
    if (!hasCover && !hasStamps) continue;

    const dx = Math.max(b.x0 - anchorX, 0, anchorX - b.x1);
    const dy = Math.max(b.y0 - anchorY, 0, anchorY - b.y1);
    const dz = Math.max(b.z0 - anchorZ, 0, anchorZ - b.z1);
    const distSq = dx * dx + dy * dy + dz * dz;
    if (!wholeScene && distSq > maxR * maxR) {
      anyClipped = true;
      continue;
    }

    b.m.updateMatrixWorld(true);
    const invMat = new THREE.Matrix4().copy(b.m.matrixWorld).invert();
    const anchorLocal = new THREE.Vector3(anchorX, anchorY, anchorZ).applyMatrix4(invMat);

    const facesMode = fd.faces || 'top';
    const faceList = [{ uAxis: 0, vAxis: 2, nAxis: 1, nSign: 1, lenU: b.w, lenV: b.d }];
    if (facesMode === 'top_sides' || facesMode === 'all') {
      faceList.push(
        { uAxis: 2, vAxis: 1, nAxis: 0, nSign:  1, lenU: b.d, lenV: b.h },
        { uAxis: 2, vAxis: 1, nAxis: 0, nSign: -1, lenU: b.d, lenV: b.h },
        { uAxis: 0, vAxis: 1, nAxis: 2, nSign:  1, lenU: b.w, lenV: b.h },
        { uAxis: 0, vAxis: 1, nAxis: 2, nSign: -1, lenU: b.w, lenV: b.h }
      );
    }
    if (facesMode === 'all') {
      faceList.push({ uAxis: 0, vAxis: 2, nAxis: 1, nSign: -1, lenU: b.w, lenV: b.d });
    }

    const blockHex = (b.m.material && !Array.isArray(b.m.material) && b.m.material.color)
      ? '#' + b.m.material.color.getHexString()
      : b.colorHex;

    const modStamps = [];
    const stampToModIdx = new Int32Array(stamps.length);
    for (let si = 0; si < stamps.length; si++) {
      stampToModIdx[si] = modStamps.length;
      const st = stamps[si];
      if (!st) continue;
      if (st.mode === 'erase' || st.mode === 'height' || st.mode === 'tint') {
        _vLocPos.set(st.lx || 0, st.ly || 0, st.lz || 0).applyMatrix4(b.m.matrixWorld);
        modStamps.push({
          mode: st.mode,
          wx: _vLocPos.x, wy: _vLocPos.y, wz: _vLocPos.z,
          radius: Math.max(0.15, Number(st.radius) || 1.5),
          strength: Number(st.strength) ?? 0.85,
          hardness: Number(st.hardness) ?? 0.65,
          heightDelta: Number(st.heightDelta) || 0.35,
          colorBase: st.colorBase,
          colorTip: st.colorTip,
          seed: st.seed || si
        });
      }
    }

    const obstacles = fd.avoidObstacles !== false
      ? collectNearbySolidObstacles(b, clamp(Number(fd.avoidMargin) || 0.36, 0.08, 1.2))
      : [];

    candidates.push({
      b, fd, bi, distSq, hasCover, hasStamps,
      stampsCount: stamps.length,
      blockSeed: (hashStringId(b.id) ^ (fd.seed || 1337)) | 0,
      hasAnyMix: Array.isArray(fd.mixPrefabs) && fd.mixPrefabs.some(p => p && p.enabled !== false),
      invMat, anchorLocal, faceList, blockHex,
      modStamps, stampToModIdx, obstacles
    });
  }
  candidates.sort((a, b) => a.distSq - b.distSq);

  let lodInnerR = wholeScene ? 34.0 : baseInnerR;
  let lodOuterR = wholeScene ? 115.0 : baseOuterR;
  let keepCap = 1.06;
  const targetBudget = MAX_FOLIAGE_BLADES * 0.90;

  if (!wholeScene && candidates.length > 0) {
    let est = estimateCandidateBlades(candidates, anchorX, anchorY, anchorZ, lodInnerR, lodOuterR, 1.0, searchMargin);
    for (let iter = 0; iter < 5 && est > targetBudget; iter++) {
      const ratio = Math.sqrt(targetBudget / est);
      lodOuterR = clamp(lodOuterR * Math.max(0.76, ratio), 54.0, baseOuterR);
      lodInnerR = clamp(lodInnerR * Math.max(0.76, ratio), 15.0, baseInnerR);
      est = estimateCandidateBlades(candidates, anchorX, anchorY, anchorZ, lodInnerR, lodOuterR, 1.0, searchMargin);
      if (lodOuterR <= 54.1 && lodInnerR <= 15.1) break;
    }
    if (est > targetBudget) {
      keepCap = clamp((MAX_FOLIAGE_BLADES * 0.88) / est, 0.25, 1.0);
      anyClipped = true;
    }
  }

  const widthBoost = keepCap < 1.0
    ? clamp(1 / Math.pow(keepCap, 0.35), 1.0, 1.65)
    : 1.0;

  // Проверяем, выходит ли хоть один угол блока за ближний круг (если нет — стриминг при ходьбе не нужен)
  if (!anyClipped) {
    for (let i = 0; i < candidates.length; i++) {
      const b = candidates[i].b;
      const farD = Math.hypot(
        Math.max(Math.abs(b.x0 - anchorX), Math.abs(b.x1 - anchorX)),
        Math.max(Math.abs(b.y0 - anchorY), Math.abs(b.y1 - anchorY)),
        Math.max(Math.abs(b.z0 - anchorZ), Math.abs(b.z1 - anchorZ))
      );
      if (farD > lodInnerR - 2.0) { anyClipped = true; break; }
    }
  }

  const genOuterR = wholeScene ? 99999 : (Math.max(lodOuterR, _uLodRadii.value.y) + searchMargin);
  const nearCutR = wholeScene ? 99999 : (lodInnerR + searchMargin);

  return {
    wholeScene,
    wasFirstBuild,
    anchorX, anchorY, anchorZ,
    candidates,
    customModels: S.customModelsLibrary || [],
    lodInnerR, lodOuterR, keepCap, widthBoost,
    searchMargin, prefabMaxR, prefabMaxRSq,
    genOuterR, genOuterRSq: genOuterR * genOuterR,
    nearCutR, nearCutRSq: nearCutR * nearCutR,
    pass: 0, ci: 0, stage: 'cover', fi: 0, si: 0,
    faceInited: false,
    iu0: 0, iu1: -1, iv0: 0, iv1: -1, iu: 0, iv: 0,
    fcx: 0, fcy: 0, fcz: 0, ux: 0, uy: 0, uz: 0, vx: 0, vy: 0, vz: 0,
    fnx: 0, fny: 1, fnz: 0, invCU: 1, invCV: 1, faceSeed: 0,
    baseTuftsPerSqM: 6, maxCheckRSq: genOuterR * genOuterR,
    bladeCount: 0,
    hasAnyCrushable: false,
    anyClipped,
    bbmSpecs: []
  };
}

function _commitFoliageJob(job) {
  _targetLodInnerR = job.lodInnerR;
  _targetLodOuterR = job.lodOuterR;
  _targetKeepCap = job.keepCap;
  _targetWidthBoost = job.widthBoost;
  if (job.wasFirstBuild) {
    _uLodRadii.value.set(job.lodInnerR, job.lodOuterR, job.keepCap, job.widthBoost);
  }

  const bCnt = job.bladeCount;
  const nextSlotIdx = 1 - _activeBladeSlot;
  const prevSlot = _bladeSlots[_activeBladeSlot];
  const nextSlot = _bladeSlots[nextSlotIdx];

  if (bCnt > 0) {
    nextSlot.mesh.instanceMatrix.array.set(_stgBladeMat.subarray(0, bCnt * 16));
    nextSlot.baseArr.set(_stgBladeBase.subarray(0, bCnt * 3));
    nextSlot.tipArr.set(_stgBladeTip.subarray(0, bCnt * 3));
    nextSlot.parArr.set(_stgBladePar.subarray(0, bCnt * 4));
    if (nextSlot.uploaded) {
      nextSlot.mesh.instanceMatrix.updateRange.offset = 0;
      nextSlot.mesh.instanceMatrix.updateRange.count = bCnt * 16;
      nextSlot.baseAttr.updateRange.offset = 0;
      nextSlot.baseAttr.updateRange.count = bCnt * 3;
      nextSlot.tipAttr.updateRange.offset = 0;
      nextSlot.tipAttr.updateRange.count = bCnt * 3;
      nextSlot.parAttr.updateRange.offset = 0;
      nextSlot.parAttr.updateRange.count = bCnt * 4;
    }
    nextSlot.mesh.instanceMatrix.needsUpdate = true;
    nextSlot.baseAttr.needsUpdate = true;
    nextSlot.tipAttr.needsUpdate = true;
    nextSlot.parAttr.needsUpdate = true;
    nextSlot.uploaded = true;
  }
  nextSlot.mesh.count = bCnt;
  nextSlot.mesh.visible = bCnt > 0;
  prevSlot.mesh.visible = false;
  _activeBladeSlot = nextSlotIdx;
  _bladeMesh = nextSlot.mesh;

  for (const k in _prefabBatches) {
    const batch = _prefabBatches[k];
    const pCnt = batch.stgCount;
    if (pCnt > 0) {
      batch.mesh.instanceMatrix.array.set(batch.stgMat.subarray(0, pCnt * 16));
      batch.c1Arr.set(batch.stgC1.subarray(0, pCnt * 3));
      batch.c2Arr.set(batch.stgC2.subarray(0, pCnt * 3));
      batch.paramsArr.set(batch.stgPar.subarray(0, pCnt * 4));
      if (_gpuBuffersAllocated) {
        batch.mesh.instanceMatrix.updateRange.offset = 0;
        batch.mesh.instanceMatrix.updateRange.count = pCnt * 16;
        batch.c1Attr.updateRange.offset = 0;
        batch.c1Attr.updateRange.count = pCnt * 3;
        batch.c2Attr.updateRange.offset = 0;
        batch.c2Attr.updateRange.count = pCnt * 3;
        batch.paramsAttr.updateRange.offset = 0;
        batch.paramsAttr.updateRange.count = pCnt * 4;
      }
      batch.mesh.instanceMatrix.needsUpdate = true;
      batch.c1Attr.needsUpdate = true;
      batch.c2Attr.needsUpdate = true;
      batch.paramsAttr.needsUpdate = true;
    }
    batch.count = pCnt;
    batch.mesh.count = pCnt;
    batch.mesh.visible = pCnt > 0;
  }

  if (_customBbmPool.length > 0 || job.bbmSpecs.length > 0) {
    clearCustomBbmProps();
    for (let i = 0; i < job.bbmSpecs.length; i++) {
      const sp = job.bbmSpecs[i];
      const grp = buildBBModelGroup(sp.md, sp.color);
      if (grp) {
        grp.position.set(sp.wx, sp.wy, sp.wz);
        grp.quaternion.set(sp.qx, sp.qy, sp.qz, sp.qw);
        grp.scale.setScalar(sp.scale);
        grp.traverse(o => { o.userData.noCollider = true; o.raycast = () => {}; });
        _customBbmGroup.add(grp);
        _customBbmPool.push(grp);
      }
    }
  }

  _hasAnyCrushable = job.hasAnyCrushable;
  _needsStreaming = job.wholeScene ? (job.bladeCount >= MAX_FOLIAGE_BLADES) : true;
  _gpuBuffersAllocated = true;
}

function _stepFoliageRebuildJob(budgetMs) {
  const job = _job;
  if (!job) return true;

  const deadline = performance.now() + budgetMs;
  const { anchorX, anchorY, anchorZ, nearCutR, nearCutRSq, genOuterR, genOuterRSq, prefabMaxR, prefabMaxRSq } = job;
  let ops = 0;

  while (job.pass < 2 && job.bladeCount < MAX_FOLIAGE_BLADES) {
    if (job.ci >= job.candidates.length) {
      job.pass += job.wholeScene ? 2 : 1;
      job.ci = 0;
      job.stage = 'cover';
      job.fi = 0;
      job.si = 0;
      job.faceInited = false;
      continue;
    }

    const c = job.candidates[job.ci];
    const { b, fd, hasCover, hasAnyMix, invMat, anchorLocal, faceList, blockHex, modStamps, stampToModIdx, obstacles } = c;
    if (!b || !b.m || b.isDisabled || b._depletedDisabled) {
      job.ci++;
      job.stage = 'cover';
      job.fi = 0;
      job.si = 0;
      job.faceInited = false;
      continue;
    }

    if (job.stage === 'cover') {
      if (!hasCover || job.fi >= faceList.length) {
        job.stage = 'stamps';
        job.si = 0;
        job.faceInited = false;
        continue;
      }

      if (!job.faceInited) {
        const clumpSz = clamp(Math.round(Number(fd.clumpSize) || 4), 1, 6);
        const baseDens = clamp(Number(fd.density) || 24, 1, 90);
        const baseTuftsPerSqM = clamp(baseDens / clumpSz, 0.15, 30);
        const step = clamp(1 / Math.sqrt(baseTuftsPerSqM), 0.18, 2.5);
        const mEl = b.m.matrixWorld.elements;
        const passRangeR = job.pass === 0 ? nearCutR : (hasAnyMix ? Math.max(genOuterR, prefabMaxR) : genOuterR);
        const f = faceList[job.fi];

        _vFaceN.set(0, 0, 0);
        _vFaceN.setComponent(f.nAxis, f.nSign);
        _vFaceN.applyQuaternion(b.m.quaternion).normalize();
        job.fnx = _vFaceN.x; job.fny = _vFaceN.y; job.fnz = _vFaceN.z;

        _vFacePt.set(0, 0, 0);
        _vFacePt.setComponent(f.nAxis, f.nSign * 0.5);
        _vFacePt.applyMatrix4(b.m.matrixWorld);
        job.fcx = _vFacePt.x; job.fcy = _vFacePt.y; job.fcz = _vFacePt.z;

        const uOff = f.uAxis * 4, vOff = f.vAxis * 4;
        job.ux = mEl[uOff]; job.uy = mEl[uOff + 1]; job.uz = mEl[uOff + 2];
        job.vx = mEl[vOff]; job.vy = mEl[vOff + 1]; job.vz = mEl[vOff + 2];

        const countU = Math.max(1, Math.floor(f.lenU / step));
        const countV = Math.max(1, Math.floor(f.lenV / step));
        job.invCU = 1 / countU;
        job.invCV = 1 / countV;

        const uHalf = passRangeR / Math.max(0.01, f.lenU);
        const vHalf = passRangeR / Math.max(0.01, f.lenV);
        const uMinN = clamp(anchorLocal.getComponent(f.uAxis) - uHalf + 0.5, 0, 1);
        const uMaxN = clamp(anchorLocal.getComponent(f.uAxis) + uHalf + 0.5, 0, 1);
        const vMinN = clamp(anchorLocal.getComponent(f.vAxis) - vHalf + 0.5, 0, 1);
        const vMaxN = clamp(anchorLocal.getComponent(f.vAxis) + vHalf + 0.5, 0, 1);

        job.iu0 = Math.max(0, Math.floor(uMinN * countU) - 1);
        job.iu1 = Math.min(countU - 1, Math.ceil(uMaxN * countU));
        job.iv0 = Math.max(0, Math.floor(vMinN * countV) - 1);
        job.iv1 = Math.min(countV - 1, Math.ceil(vMaxN * countV));
        job.iu = job.iu0;
        job.iv = job.iv0;
        job.faceSeed = (c.blockSeed + job.fi * 31) | 0;
        job.baseTuftsPerSqM = baseTuftsPerSqM;
        job.maxCheckRSq = hasAnyMix ? Math.max(genOuterRSq, prefabMaxRSq) : genOuterRSq;
        job.faceInited = true;
      }

      const fi = job.fi;
      while (job.iu <= job.iu1 && job.bladeCount < MAX_FOLIAGE_BLADES) {
        const iu = job.iu;
        while (job.iv <= job.iv1 && job.bladeCount < MAX_FOLIAGE_BLADES) {
          const iv = job.iv++;
          const ju = fastHash3(iu, fi, iv, job.faceSeed);
          const jv = fastHash3(iv + 71, fi + 19, iu + 13, job.faceSeed);
          const nu = (iu + 0.08 + ju * 0.84) * job.invCU - 0.5;
          const nv = (iv + 0.08 + jv * 0.84) * job.invCV - 0.5;

          const wx = job.fcx + nu * job.ux + nv * job.vx;
          const wy = job.fcy + nu * job.uy + nv * job.vy;
          const wz = job.fcz + nu * job.uz + nv * job.vz;

          const dx = wx - anchorX, dy = wy - anchorY, dz = wz - anchorZ;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (job.pass === 0) {
            if (dSq > nearCutRSq) continue;
          } else {
            if (dSq <= nearCutRSq || dSq > job.maxCheckRSq) continue;
          }

          _pushTuftOrPrefabToJob(
            job, wx, wy, wz,
            job.fnx, job.fny, job.fnz,
            fd, job.faceSeed, blockHex,
            obstacles, modStamps, 0, false,
            job.baseTuftsPerSqM, iu, fi, iv, Math.sqrt(dSq)
          );

          if ((++ops & 63) === 0 && performance.now() >= deadline) {
            return false;
          }
        }
        if (job.iv > job.iv1) {
          job.iu++;
          job.iv = job.iv0;
        }
      }

      job.faceInited = false;
      job.fi++;
    } else {
      // stage === 'stamps' (мазки кисти)
      const stamps = fd.paintedStamps || [];
      const passMaxR = job.pass === 0 ? nearCutR : genOuterR;
      while (job.si < stamps.length && job.bladeCount < MAX_FOLIAGE_BLADES) {
        const si = job.si++;
        const st = stamps[si];
        if (!st || (st.mode !== 'paint' && st.mode !== 'prefab')) continue;

        _vLocPos.set(st.lx || 0, st.ly || 0, st.lz || 0).applyMatrix4(b.m.matrixWorld);
        const rad = clamp(Number(st.radius) || 1.5, 0.15, 16);
        const sDist = Math.hypot(_vLocPos.x - anchorX, _vLocPos.y - anchorY, _vLocPos.z - anchorZ);
        if (sDist - rad > passMaxR) continue;

        _vStampN.set(st.nx || 0, st.ny ?? 1, st.nz || 0).applyQuaternion(b.m.quaternion).normalize();
        makeSurfaceBasis(_vStampN.x, _vStampN.y, _vStampN.z);

        const strength = clamp(Number(st.strength) ?? 0.85, 0.05, 1.0);
        const hardness = clamp(Number(st.hardness) ?? 0.65, 0.05, 1.0);
        const clumpSz = clamp(Math.round(Number(st.clumpSize) || 4), 1, 6);
        const tuftsPerSqM = clamp((Number(st.density) || fd.density || 24) / clumpSz, 0.5, 30);
        const area = Math.PI * rad * rad;
        const count = clamp(Math.round(area * tuftsPerSqM * strength * 0.72), 1, 160);
        const modStart = stampToModIdx[si];
        const stSeed = st.seed || (si * 73 + 11);

        for (let k = 0; k < count && job.bladeCount < MAX_FOLIAGE_BLADES; k++) {
          const rA = fastHash1(k * 3 + 1, stSeed);
          const rD = fastHash1(k * 5 + 7, stSeed + 5);
          const rF = fastHash1(k * 7 + 13, stSeed + 17);
          const distNorm = Math.sqrt(rD);
          if (distNorm > hardness) {
            const edgeKeep = 1 - (distNorm - hardness) / Math.max(0.01, 1 - hardness);
            if (rF > edgeKeep) continue;
          }
          const dist = distNorm * rad;
          const ang = rA * Math.PI * 2;
          const px = _vLocPos.x + (_vTangU.x * Math.cos(ang) + _vTangV.x * Math.sin(ang)) * dist;
          const py = _vLocPos.y + (_vTangU.y * Math.cos(ang) + _vTangV.y * Math.sin(ang)) * dist;
          const pz = _vLocPos.z + (_vTangU.z * Math.cos(ang) + _vTangV.z * Math.sin(ang)) * dist;

          const dx = px - anchorX, dy = py - anchorY, dz = pz - anchorZ;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (job.pass === 0) {
            if (dSq > nearCutRSq) continue;
          } else {
            if (dSq <= nearCutRSq || dSq > genOuterRSq) continue;
          }

          _vObsLoc.set(px, py, pz).applyMatrix4(invMat);
          if (Math.abs(_vObsLoc.x) > 0.505 || Math.abs(_vObsLoc.y) > 0.505 || Math.abs(_vObsLoc.z) > 0.505) {
            continue;
          }

          _pushTuftOrPrefabToJob(
            job, px, py, pz,
            _vStampN.x, _vStampN.y, _vStampN.z,
            st, stSeed, blockHex,
            obstacles, modStamps, modStart,
            st.mode === 'prefab',
            tuftsPerSqM, si, 99, k, Math.sqrt(dSq)
          );
        }

        if (performance.now() >= deadline) return false;
      }

      job.ci++;
      job.stage = 'cover';
      job.fi = 0;
      job.si = 0;
      job.faceInited = false;
    }
  }

  _commitFoliageJob(job);
  _job = null;
  return true;
}

export function rebuildAllSurfaceFoliage() {
  ensureFoliageMeshes();
  _dirty = false;
  _job = _createFoliageRebuildJob();
  if (_job) _stepFoliageRebuildJob(9999);
}

/* ---------- ГЛАВНЫЙ КАДРОВЫЙ ТИК, ОЧИСТКА И ПРОГРЕВ ---------- */

function hasAnyFoliageBlocks() {
  const blocks = S.allBlocks || [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b && b.components?.foliage?.enabled && b.foliageData) return true;
  }
  return false;
}

export function updateSurfaceFoliage(dt) {
  if (!_inited && !hasAnyFoliageBlocks()) return;
  ensureFoliageMeshes();

  if (S.itemStudioOpen || S.state === 'menu') {
    for (let i = 0; i < _bladeSlots.length; i++) _bladeSlots[i].mesh.visible = false;
    for (const k in _prefabBatches) _prefabBatches[k].mesh.visible = false;
    if (_customBbmGroup) _customBbmGroup.visible = false;
    return;
  }

  if (_bladeMesh && _bladeMesh.count > 0 && !_bladeMesh.visible) {
    _bladeMesh.visible = true;
  }
  for (const k in _prefabBatches) {
    const b = _prefabBatches[k];
    if (b.count > 0 && !b.mesh.visible) b.mesh.visible = true;
  }

  if (_customBbmGroup) _customBbmGroup.visible = true;

  const anchorX = (S.state === 'play' && S.player) ? S.player.x : camera.position.x;
  const anchorY = (S.state === 'play' && S.player) ? S.player.y : camera.position.y;
  const anchorZ = (S.state === 'play' && S.player) ? S.player.z : camera.position.z;

  const movedDist = Math.hypot(anchorX - _lastGenAnchor.x, anchorY - _lastGenAnchor.y, anchorZ - _lastGenAnchor.z);
  if (_needsStreaming && !_job && movedDist > 11.5) {
    _dirty = true;
  }

  if (_dirty) {
    _rebuildCooldown -= dt;
    if (_rebuildCooldown <= 0) {
      _rebuildCooldown = 0.05;
      _dirty = false;
      _job = _createFoliageRebuildJob();
    }
  }

  if (_job) {
    const budgetMs = S.state === 'edit' ? 3.5 : (_job.wasFirstBuild ? 3.8 : 1.5);
    _stepFoliageRebuildJob(budgetMs);
  }

  const hasVisible = (_bladeMesh && _bladeMesh.count > 0) ||
    Object.values(_prefabBatches).some(b => b.count > 0);
  if (!hasVisible) return;

  _uFoliageTime.value = S.time || performance.now() * 0.001;
  _uFadeCenter.value.set(anchorX, anchorY, anchorZ);
  const smoothK = 1 - Math.exp(-3.0 * Math.max(0.001, dt));
  _uLodRadii.value.x += (_targetLodInnerR - _uLodRadii.value.x) * smoothK;
  _uLodRadii.value.y += (_targetLodOuterR - _uLodRadii.value.y) * smoothK;
  _uLodRadii.value.z += (_targetKeepCap - _uLodRadii.value.z) * smoothK;
  _uLodRadii.value.w += (_targetWidthBoost - _uLodRadii.value.w) * smoothK;

  const wInt = S.worldSettings?.weatherSettings?.type && S.worldSettings.weatherSettings.type !== 'none'
    ? (1.0 + clamp(Number(S.worldSettings.weatherSettings.intensity) || 0.5, 0, 1) * 1.15)
    : 1.0;
  _uWindGlobal.value = wInt;

  // Не тратим CPU/GPU на карту следов, если вся видимая трава ниже порога minCrushHeight (обновляем на 30 Гц)
  if (_hasAnyCrushable) {
    _trailTickAccum += dt;
    if (_trailTickAccum >= 0.032) {
      updateTrailMap(_trailTickAccum);
      _trailTickAccum = 0;
    }
  } else if (_trailHasActive || _uTrailInfo.value.w > 0.5) {
    resetTrailMap();
  }
}

export function clearSurfaceFoliageRuntime() {
  resetTrailMap();
  _dirty = true;
  _hasWindowedBlocks = false;
  _job = null;
  _hasAnyCrushable = false;
  _needsStreaming = true;
  _lastGenAnchor.set(99999, 0, 99999);
  if (!_inited) return;
  for (let i = 0; i < _bladeSlots.length; i++) {
    _bladeSlots[i].mesh.count = 0;
    _bladeSlots[i].mesh.visible = false;
  }
  _activeBladeSlot = 0;
  _bladeMesh = _bladeSlots[0].mesh;
  for (const k in _prefabBatches) {
    _prefabBatches[k].count = 0;
    _prefabBatches[k].stgCount = 0;
    _prefabBatches[k].mesh.count = 0;
    _prefabBatches[k].mesh.visible = false;
  }
  clearCustomBbmProps();
}

export function prewarmSurfaceFoliage() {
  ensureFoliageMeshes();
  const list = [_bladeMesh];
  _mInst.identity();
  _bladeMesh.setMatrixAt(0, _mInst);
  _bladeMesh.count = 1;
  _bladeMesh.instanceMatrix.needsUpdate = true;

  for (const k in _prefabBatches) {
    const im = _prefabBatches[k].mesh;
    im.setMatrixAt(0, _mInst);
    im.count = 1;
    im.instanceMatrix.needsUpdate = true;
    list.push(im);
  }
  return list;
}