// src/core/WaterAndOcean.js
import { S, clamp, rnd } from './State.js';
import { scene, camera, getEffectiveSkyColors } from './SceneManager.js';
import { emitParticleBurst } from './ParticleSystem.js';
import { getActiveThermalSources, sampleThermalSourcesAt } from './StatusEffects.js';
import { WEATHER_PHASES, isPointExposedToSky, normalizeWeatherSubstance } from './WeatherAndClouds.js';

export const OCEAN_PRESETS = {
  calm:   { label: '🪞 Штиль',            amplitude: 0.08, waveSpeed: 0.75, waveScale: 0.09 },
  gentle: { label: '🌊 Лёгкая волна',     amplitude: 0.42, waveSpeed: 1.30, waveScale: 0.11 },
  choppy: { label: '🌬️ Волнение',         amplitude: 1.05, waveSpeed: 1.95, waveScale: 0.13 },
  storm:  { label: '⛈️ Шторм',            amplitude: 2.05, waveSpeed: 2.75, waveScale: 0.15 },
  raging: { label: '🌀 Бушующий океан',   amplitude: 3.30, waveSpeed: 3.60, waveScale: 0.17 }
};

export function createDefaultOceanSettings() {
  return {
    enabled: false,
    levelY: -1.5,
    preset: 'gentle',
    amplitude: 0.42,
    waveSpeed: 1.30,
    waveScale: 0.11,
    color: '#28a8ff',
    deepColor: '#0c52d6',
    opacity: 0.82,
    liquidTemp: 'neutral', // 'cold' | 'neutral' | 'hot'
    buoyancy: 85,
    drag: 3.6
  };
}

export function ensureOceanSettings() {
  if (!S.worldSettings) return createDefaultOceanSettings();
  if (!S.worldSettings.oceanSettings) {
    S.worldSettings.oceanSettings = createDefaultOceanSettings();
  } else {
    const def = createDefaultOceanSettings();
    for (const k of Object.keys(def)) {
      if (S.worldSettings.oceanSettings[k] === undefined) {
        S.worldSettings.oceanSettings[k] = def[k];
      }
    }
  }
  return S.worldSettings.oceanSettings;
}

// Единые uniforms времени и неба для всех водных шейдеров
const _uWaterTime = { value: 0 };
const _uSkyMid = { value: new THREE.Color('#62b6ff') };
const _uSkyHoriz = { value: new THREE.Color('#88ccff') };
const _uSunDir = { value: new THREE.Vector3(0.45, 0.78, 0.38).normalize() };

const _dummyDepthTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
_dummyDepthTex.needsUpdate = true;
const _uDepthTex = { value: _dummyDepthTex };
const _uScreenSize = { value: new THREE.Vector2(1280, 720) };
const _uCamNear = { value: 0.1 };
const _uCamFar = { value: 500.0 };
const _uUseDepth = { value: 0.0 };

let _depthRT = null;
let _depthSupported = null;
let _depthOverrideMat = null;
const _vDrawBufSize = new THREE.Vector2();
const _depthHiddenObjs = [];

function checkDepthTextureSupport(renderer) {
  if (_depthSupported !== null) return _depthSupported;
  try {
    const isWgl2 = Boolean(renderer?.capabilities?.isWebGL2);
    _depthSupported = isWgl2 || Boolean(renderer?.extensions?.get('WEBGL_depth_texture'));
  } catch (_) {
    _depthSupported = false;
  }
  return _depthSupported;
}

function hasAnyVisibleLiquidInScene() {
  if (S.itemStudioOpen || S.state === 'menu') return false;
  if (S.worldSettings?.oceanSettings?.enabled) return true;
  const blocks = S.allBlocks || [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b && !b.isDisabled && !b._depletedDisabled && !b._evaporated && !b._frozenFromLiquid && b.matterState === 'liquid') {
      return true;
    }
  }
  return false;
}

/**
 * Облегчённый 0.5× проход глубины твёрдых объектов (без теней и без записи цвета).
 * Даёт шейдерам воды/океана идеальную пену пересечения и точный градиент глубины.
 */
export function renderWaterDepthPass(renderer, sceneObj, cam) {
  if (!renderer || !sceneObj || !cam || !hasAnyVisibleLiquidInScene() || !checkDepthTextureSupport(renderer)) {
    _uUseDepth.value = 0.0;
    return;
  }

  renderer.getDrawingBufferSize(_vDrawBufSize);
  if (_vDrawBufSize.x < 4 || _vDrawBufSize.y < 4) {
    _uUseDepth.value = 0.0;
    return;
  }

  const dw = Math.max(128, Math.floor(_vDrawBufSize.x * 0.5));
  const dh = Math.max(128, Math.floor(_vDrawBufSize.y * 0.5));

  if (!_depthRT) {
    _depthRT = new THREE.WebGLRenderTarget(dw, dh, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      stencilBuffer: false,
      depthBuffer: true
    });
    _depthRT.texture.generateMipmaps = false;
    _depthRT.depthTexture = new THREE.DepthTexture(dw, dh);
    _depthRT.depthTexture.type = THREE.UnsignedIntType;
    _depthRT.depthTexture.minFilter = THREE.NearestFilter;
    _depthRT.depthTexture.magFilter = THREE.NearestFilter;
    _depthRT.depthTexture.generateMipmaps = false;
  } else if (_depthRT.width !== dw || _depthRT.height !== dh) {
    _depthRT.setSize(dw, dh);
  }

  if (!_depthOverrideMat) {
    _depthOverrideMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      side: THREE.FrontSide
    });
  }

  _depthHiddenObjs.length = 0;
  const prevOverride = sceneObj.overrideMaterial;
  const prevBg = sceneObj.background;
  const prevShadowAuto = renderer.shadowMap ? renderer.shadowMap.autoUpdate : false;

  try {
    sceneObj.traverse(obj => {
      if (!obj.visible) return;
      if (obj.isSprite || obj.isLine) {
        obj.visible = false;
        _depthHiddenObjs.push(obj);
        return;
      }
      if (!obj.isMesh) return;
      const boxRef = obj.userData?.editorRef?.box;
      if (
        obj === _oceanMesh ||
        obj === _foamMesh ||
        obj === _rippleMesh ||
        obj === _causticMesh ||
        obj === _iceFloeMesh ||
        obj === _waterSnowMesh ||
        obj.userData?.isCharPickMesh ||
        obj.userData?.isMediaUiMesh ||
        obj.userData?.isFrontSprite ||
        obj.userData?.isSurfaceFoliageMesh ||
        boxRef?.matterState === 'liquid' ||
        boxRef?.matterState === 'gas'
      ) {
        obj.visible = false;
        _depthHiddenObjs.push(obj);
        return;
      }
      const m0 = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!m0 || m0.visible === false || m0.colorWrite === false || m0.depthWrite === false || (m0.transparent && m0.opacity < 0.25)) {
        obj.visible = false;
        _depthHiddenObjs.push(obj);
      }
    });

    if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
    sceneObj.overrideMaterial = _depthOverrideMat;
    sceneObj.background = null;

    renderer.setRenderTarget(_depthRT);
    renderer.clear(false, true, false);
    renderer.render(sceneObj, cam);
    renderer.setRenderTarget(null);

    _uDepthTex.value = _depthRT.depthTexture;
    _uScreenSize.value.copy(_vDrawBufSize);
    _uCamNear.value = cam.near || 0.1;
    _uCamFar.value = cam.far || 500.0;
    _uUseDepth.value = 1.0;
  } catch (_) {
    _uUseDepth.value = 0.0;
    try { renderer.setRenderTarget(null); } catch (__) {}
  } finally {
    sceneObj.overrideMaterial = prevOverride;
    sceneObj.background = prevBg;
    if (renderer.shadowMap) renderer.shadowMap.autoUpdate = prevShadowAuto;
    for (let i = 0; i < _depthHiddenObjs.length; i++) {
      _depthHiddenObjs[i].visible = true;
    }
    _depthHiddenObjs.length = 0;
  }
}

export function setWaterAndOceanSkyColors(midCol, horizCol) {
  if (midCol) _uSkyMid.value.copy(midCol);
  if (horizCol) _uSkyHoriz.value.copy(horizCol);
  else if (midCol) _uSkyHoriz.value.copy(midCol);
}

/* ---------- 1. CPU/GPU-ИДЕНТИЧНАЯ ФУНКЦИЯ ВОЛН ГЛОБАЛЬНОГО ОКЕАНА ---------- */

export function sampleGlobalOceanHeight(x, z, timeSec = S.time || 0) {
  const os = S.worldSettings?.oceanSettings;
  if (!os || !os.enabled) return -99999;
  const base = Number(os.levelY);
  const levelY = Number.isFinite(base) ? base : -1.5;
  const amp = Math.max(0, Number(os.amplitude) || 0);
  if (amp <= 0.001) return levelY;
  const spd = Number(os.waveSpeed) || 1.3;
  const freq = Number(os.waveScale) || 0.11;
  const w1 = Math.sin(x * freq + timeSec * spd) * 0.45;
  const w2 = Math.cos(z * freq * 0.82 - timeSec * spd * 0.87) * 0.32;
  const w3 = Math.sin((x * 0.7 + z * 0.7) * freq * 1.45 + timeSec * spd * 1.32) * 0.16;
  const w4 = Math.cos((x * 0.5 - z * 0.86) * freq * 2.1 - timeSec * spd * 1.65) * 0.07;
  return levelY + (w1 + w2 + w3 + w4) * amp;
}

// Виртуальный блок-прокси океана (используется физикой, камерой и статус-эффектами)
const _oceanVirtualBlock = {
  id: '__global_ocean__',
  label: 'Глобальный Океан',
  matterState: 'liquid',
  liquidPhysicsEnabled: true,
  liquidBuoyancy: 85,
  liquidDrag: 3.6,
  liquidTemp: 'neutral',
  effectSource: 'none',
  colorHex: '#28a8ff',
  isGlobalOcean: true,
  y0: -500,
  y1: -1.5,
  x0: -99999,
  x1: 99999,
  z0: -99999,
  z1: 99999,
  conveyorVx: 0,
  conveyorVz: 0,
  damageOnContact: 0,
  teleportToCheckpoint: false,
  axisX: new THREE.Vector3(1, 0, 0),
  axisY: new THREE.Vector3(0, 1, 0),
  axisZ: new THREE.Vector3(0, 0, 1)
};

export function getGlobalOceanVirtualBlock(x = 0, z = 0) {
  const os = S.worldSettings?.oceanSettings;
  if (!os || !os.enabled) return null;
  const surfY = sampleGlobalOceanHeight(x, z, S.time || 0);
  _oceanVirtualBlock.y1 = surfY;
  _oceanVirtualBlock.y0 = surfY - 400;
  _oceanVirtualBlock.colorHex = os.color || '#28a8ff';
  _oceanVirtualBlock.liquidTemp = os.liquidTemp || 'neutral';
  _oceanVirtualBlock.liquidBuoyancy = clamp(Number(os.buoyancy) || 85, 5, 5000);
  _oceanVirtualBlock.liquidDrag = clamp(Number(os.drag) || 3.6, 0.5, 25);
  return _oceanVirtualBlock;
}

/* ---------- 2. ОБЩИЙ GLSL-КОД СТИЛИЗОВАННОЙ ВОРОНОЙ-КАУСТИКИ ---------- */

const GLSL_WATER_CAUSTICS = `
vec2 _wHash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

float _wNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
  float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Плавное органическое искривление координат: убирает прямые линии и углы у сетки
vec2 _wWarp(vec2 p, float t) {
  float wx = (_wNoise(p * 0.85 + vec2(t * 0.12, -t * 0.08)) - 0.5)
           + (_wNoise(p * 1.75 + vec2(-t * 0.09, t * 0.13) + vec2(5.2, 1.3)) - 0.5) * 0.45;
  float wy = (_wNoise(p * 0.85 + vec2(-t * 0.09, t * 0.11) + vec2(9.7, 4.1)) - 0.5)
           + (_wNoise(p * 1.75 + vec2(t * 0.13, t * 0.07) + vec2(2.8, 8.4)) - 0.5) * 0.45;
  return vec2(wx, wy) * 0.72;
}

// Симметричная скруглённая граница ячеек: 0 внутри чистой воды, ~1.0 на плавной узкой ленте
float _wSmoothBorder(vec2 p, float t) {
  vec2 x = p + _wWarp(p, t);
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float sumExp = 0.0;
  const float K = 9.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = _wHash2(n + g);
      o = 0.5 + 0.36 * sin(t * 0.65 + 6.2831 * o);
      vec2 r = g + o - f;
      float d = length(r);
      md = min(md, d);
      sumExp += exp(-K * d);
    }
  }
  return (K * md + log(max(sumExp, 1e-6))) / 0.693147;
}

// ~85% чистой голубой воды + ~15% тонких плавных светлых лент (как на референсе)
float waterStylizedPattern(vec2 worldXZ, float t) {
  float b1 = _wSmoothBorder(worldXZ * 0.30 + vec2(t * 0.05, -t * 0.03), t);
  float b2 = _wSmoothBorder(worldXZ * 0.21 + vec2(-t * 0.04, t * 0.04) + vec2(4.7, 2.9), t * 0.75);
  float rib1 = smoothstep(0.48, 0.76, b1);
  float rib2 = smoothstep(0.52, 0.80, b2) * 0.32;
  return clamp(max(rib1, rib2), 0.0, 1.0);
}

// Линеаризация значения буфера глубины (WebGL1/2)
float _wLinearDepth(float rawD, float nearP, float farP) {
  float z = rawD * 2.0 - 1.0;
  return (2.0 * nearP * farP) / max(0.0001, farP + nearP - z * (farP - nearP));
}

// Процедурные ромбовидные солнечные искры на гребнях ряби
float _wSunSparkles(vec2 xz, vec3 viewDir, vec3 sunDir, float t) {
  vec3 reflDir = normalize(vec3(-sunDir.x, max(0.15, sunDir.y), -sunDir.z));
  float sunAlign = pow(max(dot(viewDir, reflDir), 0.0), 6.0);
  if (sunAlign < 0.02) return 0.0;
  vec2 g1 = xz * 1.85 + vec2(t * 0.42, -t * 0.31);
  vec2 g2 = xz * 2.35 + vec2(-t * 0.36, t * 0.44);
  float n = _wNoise(g1) * _wNoise(g2);
  return smoothstep(0.56, 0.78, n) * sunAlign;
}

// Процедурные лопающиеся кольца пузырей для кислоты
float _wAcidBubbleRings(vec2 xz, float t) {
  vec2 p = xz * 0.65;
  vec2 cell = floor(p);
  vec2 f = fract(p) - 0.5;
  vec2 rnd = _wHash2(cell);
  float life = fract(t * (0.35 + rnd.x * 0.35) + rnd.y);
  vec2 center = (rnd - 0.5) * 0.45;
  float dist = length(f - center);
  float rad = 0.04 + life * 0.34;
  float ring = (1.0 - smoothstep(0.01, 0.045, abs(dist - rad))) * (1.0 - life);
  return clamp(ring, 0.0, 1.0);
}
`;

/* ---------- 3. СТИЛИЗОВАННЫЙ ШЕЙДЕР ВОДНЫХ БЛОКОВ (КАУСТИКА + МЕНИСК + ГЛУБИНА) ---------- */

function classifyLiquidVisualType(box) {
  if (!box) return 0;
  if (box.liquidTemp === 'hot' || box.effectSource === 'burn') return 1; // Лава
  if (box.effectSource === 'poison' || (box.statusEffects?.poison?.stacks || 0) > 0) return 2; // Кислота
  if (/кров|blood/i.test(box.label || '')) return 3; // Кровь
  const hex = String(box.colorHex || '').replace('#', '').trim();
  if (hex.length === 6) {
    const num = parseInt(hex, 16);
    if (!Number.isNaN(num)) {
      const r = (num >> 16) & 255;
      const g = (num >> 8) & 255;
      const b = num & 255;
      if (r >= 90 && r >= g * 1.9 && r >= b * 1.8 && g <= 95 && b <= 95) return 3; // Кровь по цвету
    }
  }
  return 0; // Вода
}

export function patchStylizedWaterMaterial(box) {
  if (!box || !box.m || !box.m.material) return null;
  const mats = Array.isArray(box.m.material) ? box.m.material : [box.m.material];
  let sharedUniforms = null;

  for (let i = 0; i < mats.length; i++) {
    const mat = mats[i];
    if (!mat || !mat.isMaterial) continue;
    if (mat.userData && mat.userData._liqReflUniforms) {
      sharedUniforms = mat.userData._liqReflUniforms;
      continue;
    }
    if (!sharedUniforms) {
      sharedUniforms = {
        uLiqSkyStrength: { value: 0.48 },
        uLiqFresnelMin: { value: 0.14 },
        uLiqBoxSize: { value: new THREE.Vector3(box.w || 4, box.h || 1, box.d || 4) },
        uLiqType: { value: 0.0 },
        uFlowVel: { value: new THREE.Vector2(0, 0) },
        uWaterfall: { value: 0.0 }
      };
    }
    if (!mat.userData) mat.userData = {};
    mat.userData._liqReflUniforms = sharedUniforms;
    mat.depthWrite = false;

    mat.customProgramCacheKey = () => 'debix_stylized_liquid_v4';
    mat.onBeforeCompile = shader => {
      shader.uniforms.uSwvTime = _uWaterTime;
      shader.uniforms.uSwvSkyColor = _uSkyMid;
      shader.uniforms.uSwvSkyHorizon = _uSkyHoriz;
      shader.uniforms.uSunDir = _uSunDir;
      shader.uniforms.uDepthTex = _uDepthTex;
      shader.uniforms.uScreenSize = _uScreenSize;
      shader.uniforms.uCamNear = _uCamNear;
      shader.uniforms.uCamFar = _uCamFar;
      shader.uniforms.uUseDepth = _uUseDepth;
      shader.uniforms.uLiqSkyStrength = sharedUniforms.uLiqSkyStrength;
      shader.uniforms.uLiqFresnelMin = sharedUniforms.uLiqFresnelMin;
      shader.uniforms.uLiqBoxSize = sharedUniforms.uLiqBoxSize;
      shader.uniforms.uLiqType = sharedUniforms.uLiqType;
      shader.uniforms.uFlowVel = sharedUniforms.uFlowVel;
      shader.uniforms.uWaterfall = sharedUniforms.uWaterfall;

      const hasNormalChunk = shader.vertexShader.indexOf('#include <beginnormal_vertex>') !== -1;

      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vLiqWorldPos;\nvarying vec3 vLiqLocalPos;\nvarying vec3 vLiqWorldNorm;'
      );

      if (hasNormalChunk) {
        shader.vertexShader = shader.vertexShader.replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          vec3 _liqWn = (modelMatrix * vec4(objectNormal, 0.0)).xyz;
          vLiqWorldNorm = length(_liqWn) > 0.0001 ? normalize(_liqWn) : vec3(0.0, 1.0, 0.0);`
        );
      }

      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vLiqLocalPos = position;
        vLiqWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        ${hasNormalChunk ? '' : 'vLiqWorldNorm = vec3(0.0, 1.0, 0.0);'}`
      );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uSwvTime;
uniform vec3 uSwvSkyColor;
uniform vec3 uSwvSkyHorizon;
uniform vec3 uSunDir;
uniform sampler2D uDepthTex;
uniform vec2 uScreenSize;
uniform float uCamNear;
uniform float uCamFar;
uniform float uUseDepth;
uniform float uLiqSkyStrength;
uniform float uLiqFresnelMin;
uniform vec3 uLiqBoxSize;
uniform float uLiqType;
uniform vec2 uFlowVel;
uniform float uWaterfall;
varying vec3 vLiqWorldPos;
varying vec3 vLiqLocalPos;
varying vec3 vLiqWorldNorm;
${GLSL_WATER_CAUSTICS}`
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D( map, vUv );
            sampledDiffuseColor.rgb = mix(vec3(1.0), sampledDiffuseColor.rgb, 0.12);
            diffuseColor *= sampledDiffuseColor;
          #endif`
        )
        .replace(
          '#include <tonemapping_fragment>',
          `
          if (uLiqSkyStrength > 0.005) {
            vec3 toCam = cameraPosition - vLiqWorldPos;
            float camDist = length(toCam);
            vec3 viewDir = toCam / max(camDist, 0.001);
            vec3 baseN = length(vLiqWorldNorm) > 0.0001 ? normalize(vLiqWorldNorm) : vec3(0.0, 1.0, 0.0);
            float topMask = smoothstep(0.35, 0.85, baseN.y);
            float yNorm = clamp(vLiqLocalPos.y + 0.5, 0.0, 1.0);

            // Буфер глубины: точная толщина жидкости до любых объектов и дна
            float waterDepth = 10.0;
            float hasDepthSample = 0.0;
            if (uUseDepth > 0.5) {
              vec2 sUv = gl_FragCoord.xy / max(uScreenSize, vec2(1.0));
              float rawD = texture2D(uDepthTex, sUv).r;
              if (rawD < 0.99995) {
                float sceneZ = _wLinearDepth(rawD, uCamNear, uCamFar);
                float surfZ = _wLinearDepth(gl_FragCoord.z, uCamNear, uCamFar);
                waterDepth = max(0.0, sceneZ - surfZ);
                hasDepthSample = 1.0;
              }
            }

            // Скруглённая внешняя кромка-мениск блока
            vec2 halfSz = max(uLiqBoxSize.xz * 0.5, vec2(0.25));
            float cornerR = clamp(min(halfSz.x, halfSz.y) * 0.16, 0.14, 0.85);
            vec2 pLoc = abs(vLiqLocalPos.xz) * uLiqBoxSize.xz;
            vec2 qRim = pLoc - (halfSz - vec2(cornerR));
            float distToEdge = cornerR - (length(max(qRim, 0.0)) + min(max(qRim.x, qRim.y), 0.0));
            float edgeWobble = sin(vLiqWorldPos.x * 2.4 + uSwvTime * 1.6) * cos(vLiqWorldPos.z * 2.4 - uSwvTime * 1.4) * 0.03;
            float outerRim = (1.0 - smoothstep(0.05, 0.28 + edgeWobble, distToEdge)) * topMask;
            float softHalo = (1.0 - smoothstep(0.26, 0.50, distToEdge)) * topMask * 0.22;
            float sideTopRim = smoothstep(0.84, 0.97, yNorm) * (1.0 - topMask);

            // Глубинная пена пересечения вокруг любых погружённых объектов (кубы, лодки, .bbmodel, R6-ноги)
            float contactFoam = 0.0;
            float softShore = 1.0;
            if (hasDepthSample > 0.5) {
              float dWob = (sin(vLiqWorldPos.x * 3.8 + uSwvTime * 2.4) * cos(vLiqWorldPos.z * 3.8 - uSwvTime * 2.0)) * 0.045;
              contactFoam = (1.0 - smoothstep(0.08, 0.36 + dWob, waterDepth)) * topMask;
              softShore = smoothstep(0.0, 0.06, waterDepth);
            }

            // Координаты потока с учётом течения конвейера
            vec2 flowXZ = vLiqWorldPos.xz - uFlowVel * uSwvTime * 0.45;
            float sideCoord = abs(baseN.x) > 0.5 ? vLiqWorldPos.z : vLiqWorldPos.x;

            if (uLiqType < 0.5) {
              // ============ 0. СТИЛИЗОВАННАЯ ВОДА ============
              float caust = waterStylizedPattern(flowXZ, uSwvTime);
              vec3 baseWater = gl_FragColor.rgb;
              vec3 shallowCol = mix(baseWater * 1.18, vec3(0.32, 0.90, 1.0), 0.42);
              vec3 deepWater = baseWater * vec3(0.26, 0.46, 0.94);

              float depthT = hasDepthSample > 0.5 ? clamp(waterDepth / 3.8, 0.0, 1.0) : 0.48;
              vec3 topBase = mix(shallowCol, baseWater * 1.04, smoothstep(0.0, 1.0, depthT));
              // Тонкие ленты ВСЕГДА строго светлее воды
              vec3 veinCol = topBase + vec3(0.14, 0.18, 0.16);
              vec3 topCol = mix(topBase, veinCol, caust * 0.78);

              // Солнечные искры на поверхности
              float sparkles = _wSunSparkles(flowXZ, viewDir, uSunDir, uSwvTime);
              topCol += vec3(1.15, 1.14, 1.05) * sparkles * 0.75;

              // Деликатный Френель до белой пены
              float ndotv = clamp(abs(dot(baseN, viewDir)), 0.0, 1.0);
              float fresnel = pow(1.0 - ndotv, 3.0);
              vec3 skyRefl = mix(uSwvSkyColor, uSwvSkyHorizon, smoothstep(0.2, 0.85, fresnel));
              topCol = mix(topCol, skyRefl, clamp(fresnel * uLiqSkyStrength * 0.22, 0.0, 0.24));

              float allFoam = clamp(max(outerRim * 0.92 + softHalo, contactFoam * 0.94), 0.0, 0.96);
              topCol = mix(topCol, vec3(1.12, 1.17, 1.22), allFoam);

              // Боковые грани + Водопад на высоких блоках
              vec3 sideCol = mix(deepWater, baseWater * 1.10, smoothstep(0.12, 0.84, yNorm));
              float wfFoam = 0.0;
              if (uWaterfall > 0.5 && topMask < 0.35) {
                float s1 = _wNoise(vec2(sideCoord * 2.6, vLiqWorldPos.y * 0.65 + uSwvTime * 4.2));
                float s2 = _wNoise(vec2(sideCoord * 5.2 + 3.1, vLiqWorldPos.y * 1.1 + uSwvTime * 5.8));
                float streak = smoothstep(0.46, 0.78, s1 * 0.65 + s2 * 0.45);
                float botSpray = (1.0 - smoothstep(0.0, 0.26, yNorm)) * 0.85;
                wfFoam = clamp(streak * 0.55 + botSpray, 0.0, 0.92);
                sideCol = mix(sideCol, vec3(1.06, 1.14, 1.20), wfFoam);
              }
              sideCol = mix(sideCol, vec3(1.06, 1.12, 1.18), sideTopRim * 0.84);

              gl_FragColor.rgb = mix(sideCol, topCol, topMask);
              float depthAlpha = hasDepthSample > 0.5 ? mix(0.56, 0.86, clamp(waterDepth / 2.2, 0.0, 1.0)) : 0.80;
              float finalA = mix(0.86 + wfFoam * 0.1, depthAlpha + allFoam * 0.20, topMask) * mix(1.0, softShore, topMask * (1.0 - allFoam));
              gl_FragColor.a = clamp(finalA, 0.05, 0.97);

            } else if (uLiqType < 1.5) {
              // ============ 1. ЛАВА (БАЗАЛЬТОВАЯ КОРКА + РАСКАЛЁННЫЕ ТРЕЩИНЫ) ============
              float flowT = uSwvTime * 0.26;
              vec2 lUv = flowXZ * 0.34;
              float crack = _wSmoothBorder(lUv + vec2(flowT * 0.25, -flowT * 0.15), flowT);
              float nCrust = _wNoise(lUv * 2.2 + vec2(-flowT * 0.3, flowT * 0.2));
              float molten = smoothstep(0.32, 0.72, crack + (nCrust - 0.5) * 0.22);
              float pulse = 0.88 + 0.12 * sin(uSwvTime * 2.6 + nCrust * 6.0);

              vec3 darkBasalt = vec3(0.13, 0.08, 0.09);
              vec3 midLava = vec3(0.95, 0.28, 0.04);
              vec3 hotYellow = vec3(1.35, 0.98, 0.28) * pulse;
              vec3 lavaCol = mix(darkBasalt, midLava, smoothstep(0.18, 0.52, molten));
              lavaCol = mix(lavaCol, hotYellow, smoothstep(0.56, 0.92, molten));

              // Остывшая тёмно-огненная корка вокруг объектов и краёв (вместо белой пены)
              float lavaEdge = clamp(max(outerRim, contactFoam), 0.0, 1.0);
              vec3 crustRimCol = mix(vec3(0.18, 0.09, 0.08), vec3(1.15, 0.42, 0.06), smoothstep(0.35, 0.85, molten));
              lavaCol = mix(lavaCol, crustRimCol, lavaEdge * 0.78);

              // Огненный лавопад на вертикальных гранях
              if (uWaterfall > 0.5 && topMask < 0.35) {
                float lf = _wNoise(vec2(sideCoord * 2.0, vLiqWorldPos.y * 0.55 + uSwvTime * 1.6));
                lavaCol = mix(darkBasalt * 1.2, hotYellow * 0.92, smoothstep(0.28, 0.76, lf));
              }

              gl_FragColor.rgb = lavaCol;
              gl_FragColor.a = 0.97;

            } else if (uLiqType < 2.5) {
              // ============ 2. КИСЛОТА / ТОКСИНЫ (ВИХРИ + ЛОПАЮЩИЕСЯ ПУЗЫРИ) ============
              float swirl = waterStylizedPattern(flowXZ * 1.15, uSwvTime * 1.35);
              float bubbles = _wAcidBubbleRings(flowXZ, uSwvTime);
              vec3 acidBase = mix(gl_FragColor.rgb, vec3(0.08, 0.72, 0.22), 0.45);
              vec3 acidDeep = acidBase * vec3(0.35, 0.52, 0.28);
              float depthT = hasDepthSample > 0.5 ? clamp(waterDepth / 3.0, 0.0, 1.0) : 0.45;
              vec3 aTop = mix(acidBase * 1.18, acidDeep, depthT * 0.55);
              aTop += vec3(0.24, 0.42, 0.08) * swirl * 0.85;
              aTop += vec3(0.45, 0.65, 0.16) * bubbles * 0.85;

              float acidFoam = clamp(max(outerRim * 0.92, contactFoam * 0.95), 0.0, 0.96);
              aTop = mix(aTop, vec3(0.76, 1.15, 0.36), acidFoam);

              vec3 aSide = mix(acidDeep, acidBase * 1.1, yNorm);
              if (uWaterfall > 0.5 && topMask < 0.35) {
                float as1 = _wNoise(vec2(sideCoord * 2.8, vLiqWorldPos.y * 0.7 + uSwvTime * 3.4));
                aSide = mix(aSide, vec3(0.62, 1.08, 0.30), smoothstep(0.45, 0.78, as1) * 0.72);
              }
              aSide = mix(aSide, vec3(0.74, 1.12, 0.35), sideTopRim * 0.82);

              gl_FragColor.rgb = mix(aSide, aTop, topMask);
              gl_FragColor.a = clamp(0.84 + acidFoam * 0.12, 0.1, 0.97);

            } else {
              // ============ 3. КРОВЬ (ГУСТОЙ ГЛЯНЕЦ + РЕЗКАЯ ГЛУБИНА) ============
              float slowPat = waterStylizedPattern(flowXZ * 0.72, uSwvTime * 0.45);
              vec3 brightBlood = vec3(0.76, 0.06, 0.09);
              vec3 deepBlood = vec3(0.14, 0.015, 0.025);
              float depthT = hasDepthSample > 0.5 ? clamp(waterDepth / 1.45, 0.0, 1.0) : 0.65;
              vec3 bTop = mix(brightBlood, deepBlood, smoothstep(0.0, 1.0, depthT));
              bTop += vec3(0.16, 0.025, 0.03) * slowPat * 0.75;

              // Резкий глянцевый блик
              vec3 halfV = normalize(uSunDir + viewDir);
              float spec = pow(max(dot(baseN, halfV), 0.0), 56.0) * 0.62;
              bTop += vec3(1.0, 0.78, 0.78) * spec * topMask;

              float bloodRim = clamp(max(outerRim * 0.88, contactFoam * 0.90), 0.0, 0.94);
              bTop = mix(bTop, vec3(0.95, 0.24, 0.26), bloodRim * 0.75);

              vec3 bSide = mix(deepBlood, brightBlood * 0.85, smoothstep(0.1, 0.88, yNorm));
              bSide = mix(bSide, vec3(0.92, 0.22, 0.25), sideTopRim * 0.72);

              gl_FragColor.rgb = mix(bSide, bTop, topMask);
              gl_FragColor.a = clamp(mix(0.94, mix(0.76, 0.96, depthT), topMask) + bloodRim * 0.12, 0.1, 0.98);
            }
          }
          #include <tonemapping_fragment>
          `
        );
    };
    mat.needsUpdate = true;
  }

  if (sharedUniforms) {
    box.m.renderOrder = 2;
    sharedUniforms.uLiqBoxSize.value.set(box.w || 4, box.h || 1, box.d || 4);
    sharedUniforms.uLiqType.value = classifyLiquidVisualType(box);
    sharedUniforms.uFlowVel.value.set(Number(box.conveyorVx) || 0, Number(box.conveyorVz) || 0);
    const minHoriz = Math.min(box.w || 1, box.d || 1);
    const isTallFall = (box.h || 1) >= 2.0 && ((box.h || 1) > minHoriz * 0.95 || Math.hypot(box.conveyorVx || 0, box.conveyorVz || 0) > 0.2);
    sharedUniforms.uWaterfall.value = isTallFall ? 1.0 : 0.0;
  }
  return sharedUniforms;
}

/* ---------- 4. ГЛОБАЛЬНЫЙ ОКЕАН (1 DRAW CALL, 3D-ВОЛНЫ + КАУСТИКА + ПЕНА ГРЕБНЕЙ) ---------- */

const OCEAN_SIZE = 340;
const OCEAN_SEGS = 64;
const OCEAN_STEP = OCEAN_SIZE / OCEAN_SEGS;

let _oceanMesh = null;
let _oceanUniforms = null;

function ensureGlobalOceanMesh() {
  if (_oceanMesh) return _oceanMesh;

  const geo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, OCEAN_SEGS, OCEAN_SEGS);
  geo.rotateX(-Math.PI / 2);

  _oceanUniforms = {
    uTime: _uWaterTime,
    uAmp: { value: 0.42 },
    uSpeed: { value: 1.3 },
    uFreq: { value: 0.11 },
    uShallowCol: { value: new THREE.Color('#28a8ff') },
    uDeepCol: { value: new THREE.Color('#0c52d6') },
    uOpacity: { value: 0.82 },
    uSkyMid: _uSkyMid,
    uSkyHoriz: _uSkyHoriz,
    uFogColor: { value: new THREE.Color('#88ccff') },
    uFogDensity: { value: 0.0038 },
    uAnchorXZ: { value: new THREE.Vector2(0, 0) },
    uSunDir: _uSunDir,
    uDepthTex: _uDepthTex,
    uScreenSize: _uScreenSize,
    uCamNear: _uCamNear,
    uCamFar: _uCamFar,
    uUseDepth: _uUseDepth
  };

  const mat = new THREE.ShaderMaterial({
    uniforms: _oceanUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      uniform float uTime;
      uniform float uAmp;
      uniform float uSpeed;
      uniform float uFreq;
      varying vec3 vWorldPos;
      varying float vWaveNormH;
      varying vec3 vWaveNorm;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float x = wp.x;
        float z = wp.z;

        float a1 = x * uFreq + uTime * uSpeed;
        float a2 = z * uFreq * 0.82 - uTime * uSpeed * 0.87;
        float a3 = (x * 0.7 + z * 0.7) * uFreq * 1.45 + uTime * uSpeed * 1.32;
        float a4 = (x * 0.5 - z * 0.86) * uFreq * 2.1 - uTime * uSpeed * 1.65;

        float w = (sin(a1) * 0.45 + cos(a2) * 0.32 + sin(a3) * 0.16 + cos(a4) * 0.07);
        wp.y += w * uAmp;

        // Аналитические производные для точной нормали волн (блики и Френель)
        float dwdx = (cos(a1) * 0.45 * uFreq
                    + cos(a3) * 0.16 * 0.7 * uFreq * 1.45
                    - sin(a4) * 0.07 * 0.5 * uFreq * 2.1) * uAmp;
        float dwdz = (-sin(a2) * 0.32 * uFreq * 0.82
                    + cos(a3) * 0.16 * 0.7 * uFreq * 1.45
                    + sin(a4) * 0.07 * 0.86 * uFreq * 2.1) * uAmp;

        vWaveNorm = normalize(vec3(-dwdx, 1.0, -dwdz));
        vWaveNormH = w;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAmp;
      uniform vec3 uShallowCol;
      uniform vec3 uDeepCol;
      uniform float uOpacity;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHoriz;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec2 uAnchorXZ;
      uniform vec3 uSunDir;
      uniform sampler2D uDepthTex;
      uniform vec2 uScreenSize;
      uniform float uCamNear;
      uniform float uCamFar;
      uniform float uUseDepth;
      varying vec3 vWorldPos;
      varying float vWaveNormH;
      varying vec3 vWaveNorm;
      ${GLSL_WATER_CAUSTICS}

      void main() {
        vec3 toCam = cameraPosition - vWorldPos;
        float camDist = length(toCam);
        vec3 viewDir = toCam / max(camDist, 0.001);
        vec3 n = normalize(vWaveNorm);

        // Буфер глубины: идеальная береговая пена и отмели вокруг любых островов, плотов и персонажей
        float waterDepth = 14.0;
        float hasDepthSample = 0.0;
        if (uUseDepth > 0.5 && camDist < 135.0) {
          vec2 sUv = gl_FragCoord.xy / max(uScreenSize, vec2(1.0));
          float rawD = texture2D(uDepthTex, sUv).r;
          if (rawD < 0.99995) {
            float sceneZ = _wLinearDepth(rawD, uCamNear, uCamFar);
            float surfZ = _wLinearDepth(gl_FragCoord.z, uCamNear, uCamFar);
            waterDepth = max(0.0, sceneZ - surfZ);
            hasDepthSample = 1.0;
          }
        }

        // Органические светлые ленты (затухают вдали у горизонта)
        float detailFade = 1.0 - smoothstep(55.0, 155.0, camDist);
        float caust = detailFade > 0.01 ? waterStylizedPattern(vWorldPos.xz, uTime) * detailFade : 0.0;

        // Градиент глубины: бирюзовые отмели у берега -> насыщенная голубая вода -> глубокий синий
        float crest = clamp(vWaveNormH * 0.5 + 0.5, 0.0, 1.0);
        vec3 midOcean = mix(uDeepCol, uShallowCol, 0.62 + crest * 0.38);
        vec3 shoalCol = mix(uShallowCol, vec3(0.35, 0.94, 1.0), 0.45);
        float shoalFactor = hasDepthSample > 0.5 ? (1.0 - smoothstep(0.3, 4.8, waterDepth)) : 0.0;
        vec3 baseCol = mix(midOcean, shoalCol, shoalFactor * 0.68);

        // Лёгкий Френель ДО наложения лент и пены
        float ndotv = clamp(abs(dot(n, viewDir)), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 3.2);
        vec3 skyCol = mix(uSkyMid, uSkyHoriz, smoothstep(0.18, 0.88, fresnel));
        baseCol = mix(baseCol, skyCol, clamp(0.02 + fresnel * 0.18, 0.0, 0.22));

        // Светлые органические ленты (всегда строго светлее основы)
        vec3 veinCol = min(baseCol + vec3(0.14, 0.17, 0.15), vec3(0.96, 0.99, 1.0));
        vec3 col = mix(baseCol, veinCol, caust * 0.78);

        // Идеальная пена-мениск по контуру соприкосновения с любыми объектами и берегами
        float shoreFoam = 0.0;
        float softShore = 1.0;
        if (hasDepthSample > 0.5) {
          float wNoise = (sin(vWorldPos.x * 3.2 + uTime * 2.2) * cos(vWorldPos.z * 3.2 - uTime * 1.9)) * 0.07;
          float mainMeniscus = 1.0 - smoothstep(0.10, 0.44 + wNoise, waterDepth);
          float secondaryWave = smoothstep(0.42, 0.56, sin(waterDepth * 6.5 - uTime * 2.4 + wNoise * 4.0) * 0.5 + 0.5)
                              * (1.0 - smoothstep(0.35, 1.15, waterDepth)) * 0.36;
          shoreFoam = clamp(mainMeniscus * 0.94 + secondaryWave, 0.0, 0.96);
          softShore = smoothstep(0.0, 0.06, waterDepth);
        }

        // Пена на гребнях при сильном волнении и шторме
        float stormFactor = smoothstep(0.55, 1.9, uAmp);
        float whitecap = smoothstep(0.45 - stormFactor * 0.18, 0.78, vWaveNormH + (caust - 0.5) * 0.28) * stormFactor;
        float totalFoam = clamp(max(shoreFoam, whitecap * 0.88), 0.0, 0.96);
        col = mix(col, vec3(0.96, 0.99, 1.0), totalFoam);

        // Солнечные искры + мягкий блик от реального положения Солнца
        float sparkles = _wSunSparkles(vWorldPos.xz, viewDir, uSunDir, uTime) * detailFade;
        vec3 halfV = normalize(uSunDir + viewDir);
        float spec = pow(max(dot(n, halfV), 0.0), 52.0) * 0.42;
        col += vec3(1.0, 0.99, 0.94) * (spec + sparkles * 0.78) * (1.0 - totalFoam * 0.7);

        // Туман горизонта
        float distFogMask = smoothstep(26.0, 175.0, camDist);
        float fogF = (1.0 - exp(-pow(camDist * max(uFogDensity, 0.002), 2.0))) * distFogMask;
        float edgeDist = length(vWorldPos.xz - uAnchorXZ);
        float edgeFade = 1.0 - smoothstep(${(OCEAN_SIZE * 0.38).toFixed(1)}, ${(OCEAN_SIZE * 0.49).toFixed(1)}, edgeDist);
        col = mix(col, uFogColor, clamp(fogF * 0.92, 0.0, 0.95));

        float baseAlpha = hasDepthSample > 0.5
          ? mix(0.54, uOpacity, clamp(waterDepth / 2.2, 0.0, 1.0))
          : uOpacity;
        float alpha = clamp((baseAlpha + totalFoam * 0.18 + fresnel * 0.08) * edgeFade * mix(1.0, softShore, 1.0 - shoreFoam), 0.0, 0.97);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `
  });

  _oceanMesh = new THREE.Mesh(geo, mat);
  _oceanMesh.frustumCulled = false;
  _oceanMesh.renderOrder = 2;
  _oceanMesh.visible = false;
  _oceanMesh.userData.noCollider = true;
  _oceanMesh.raycast = () => {};
  scene.add(_oceanMesh);
  return _oceanMesh;
}

/* ---------- 5. ПЕНА ПЕРЕСЕЧЕНИЯ (МЕНИСК), КАПИЛЛЯРНАЯ РЯБЬ И КАУСТИКА НА ДНЕ ---------- */

const MAX_FOAM_INSTANCES = 192;
const MAX_RIPPLE_INSTANCES = 128;
const MAX_CAUSTIC_INSTANCES = 128;

let _foamMesh = null;
let _foamDataAttr = null;
let _foamDataArr = null;
let _foamClipAttr = null;
let _foamClipArr = null;
let _foamUniforms = null;

let _rippleMesh = null;
let _rippleDataAttr = null;
let _rippleDataArr = null;

let _causticMesh = null;
let _causticDataAttr = null;
let _causticDataArr = null;

const _instDummy = new THREE.Object3D();
const _instColor = new THREE.Color();

function ensureWaterInteractionMeshes() {
  if (_foamMesh) return;

  // А) Intersection Foam / Meniscus (точная метрическая белая каёмка-мениск, повторяющая волны океана)
  const foamGeo = new THREE.PlaneGeometry(1, 1, 12, 12);
  foamGeo.rotateX(-Math.PI / 2);
  _foamDataArr = new Float32Array(MAX_FOAM_INSTANCES * 4);
  _foamDataAttr = new THREE.InstancedBufferAttribute(_foamDataArr, 4);
  _foamDataAttr.setUsage(THREE.DynamicDrawUsage);
  foamGeo.setAttribute('aInstData', _foamDataAttr);

  _foamClipArr = new Float32Array(MAX_FOAM_INSTANCES * 4);
  _foamClipAttr = new THREE.InstancedBufferAttribute(_foamClipArr, 4);
  _foamClipAttr.setUsage(THREE.DynamicDrawUsage);
  foamGeo.setAttribute('aClipRect', _foamClipAttr);

  _foamUniforms = {
    uTime: _uWaterTime,
    uOceanAmp: { value: 0.42 },
    uOceanSpeed: { value: 1.3 },
    uOceanFreq: { value: 0.11 }
  };

  const foamMat = new THREE.ShaderMaterial({
    uniforms: _foamUniforms,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    vertexShader: `
      uniform float uTime;
      uniform float uOceanAmp;
      uniform float uOceanSpeed;
      uniform float uOceanFreq;
      attribute vec4 aInstData; // x = halfW (m), y = halfD (m), z = bandW (m), w = +alpha (box) | -alpha (circle)
      attribute vec4 aClipRect; // minX, maxX, minZ, maxZ (minX < -50000 => глобальный океан)
      varying vec2 vUv;
      varying vec4 vData;
      varying vec4 vClip;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vData = aInstData;
        vClip = aClipRect;
        #ifdef USE_INSTANCING
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 wp = modelMatrix * vec4(position, 1.0);
        #endif
        if (aClipRect.x < -50000.0 && uOceanAmp > 0.001) {
          float x = wp.x;
          float z = wp.z;
          float w = sin(x * uOceanFreq + uTime * uOceanSpeed) * 0.45
                  + cos(z * uOceanFreq * 0.82 - uTime * uOceanSpeed * 0.87) * 0.32
                  + sin((x * 0.7 + z * 0.7) * uOceanFreq * 1.45 + uTime * uOceanSpeed * 1.32) * 0.16
                  + cos((x * 0.5 - z * 0.86) * uOceanFreq * 2.1 - uTime * uOceanSpeed * 1.65) * 0.07;
          wp.y += w * uOceanAmp;
        }
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec4 vData; // x = halfW, y = halfD, z = bandW, w = +/-alpha
      varying vec4 vClip;
      varying vec3 vWorldPos;

      void main() {
        if (vClip.x > -50000.0) {
          if (vWorldPos.x < vClip.x || vWorldPos.x > vClip.y || vWorldPos.z < vClip.z || vWorldPos.z > vClip.w) discard;
        }

        float halfW = vData.x;
        float halfD = vData.y;
        float bandW = max(0.08, vData.z);
        float isCirc = vData.w < 0.0 ? 1.0 : 0.0;
        float strength = abs(vData.w);

        // Переводим UV в реальные метры от центра объекта (работает одинаково для блока 1м и острова 100м!)
        vec2 fullSz = vec2((halfW + bandW) * 2.0, (halfD + bandW) * 2.0);
        vec2 pM = (vUv - 0.5) * fullSz;

        float distM = 0.0;
        if (isCirc > 0.5) {
          float r = length(pM);
          distM = r - halfW;
        } else {
          vec2 q = abs(pM) - vec2(halfW, halfD);
          distM = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
        }

        // Небольшой заход внутрь (-0.08м) гарантирует плотный стык с гранями без щелей
        if (distM < -0.08 || distM > bandW) discard;

        float normD = clamp(distM / bandW, 0.0, 1.0);
        float wobble = (sin(vWorldPos.x * 2.8 + uTime * 2.2) * cos(vWorldPos.z * 2.8 - uTime * 1.9)) * 0.14;

        // Чёткая стилизованная белая каёмка-мениск как на референсе + мягкий наружный край
        float mainRim = 1.0 - smoothstep(0.46 + wobble, 0.72 + wobble, normD);
        float outerFade = 1.0 - smoothstep(0.70 + wobble * 0.5, 0.98, normD);
        float alpha = clamp((mainRim * 0.92 + outerFade * 0.24) * strength, 0.0, 0.96);
        if (alpha < 0.02) discard;

        vec3 col = mix(vec3(0.84, 0.96, 1.0), vec3(0.98, 1.0, 1.0), mainRim);
        gl_FragColor = vec4(col, alpha);
      }
    `
  });

  _foamMesh = new THREE.InstancedMesh(foamGeo, foamMat, MAX_FOAM_INSTANCES);
  _foamMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  _foamMesh.frustumCulled = false;
  _foamMesh.renderOrder = 4;
  _foamMesh.visible = false;
  _foamMesh.userData.noCollider = true;
  _foamMesh.raycast = () => {};
  scene.add(_foamMesh);

  // Б) V-образный пенный кильватер за движущимися персонажами и плотами (без «мишеней»)
  const ripGeo = new THREE.PlaneGeometry(1, 1);
  ripGeo.rotateX(-Math.PI / 2);
  _rippleDataArr = new Float32Array(MAX_RIPPLE_INSTANCES * 4);
  _rippleDataAttr = new THREE.InstancedBufferAttribute(_rippleDataArr, 4);
  _rippleDataAttr.setUsage(THREE.DynamicDrawUsage);
  ripGeo.setAttribute('aInstData', _rippleDataAttr);

  const ripMat = new THREE.ShaderMaterial({
    uniforms: { uTime: _uWaterTime },
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -5,
    vertexShader: `
      attribute vec4 aInstData;
      varying vec2 vUv;
      varying vec4 vData;
      void main() {
        vUv = uv;
        vData = aInstData;
        #ifdef USE_INSTANCING
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 wp = modelMatrix * vec4(position, 1.0);
        #endif
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying vec4 vData; // x = life01 (0..1), y = alpha, z = seed, w = unused
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;
        float ang = atan(p.y, p.x);
        float blob = r + sin(ang * 3.0 + vData.z * 6.28) * 0.10 + cos(ang * 5.0 - uTime * 2.0) * 0.05;
        // Мягкое пенное пятно, раскрывающееся в тонкий ободок по мере растворения
        float outer = 1.0 - smoothstep(0.62, 0.96, blob);
        float hollow = smoothstep(vData.x * 0.55 - 0.15, vData.x * 0.72 + 0.18, blob);
        float alpha = outer * mix(1.0, hollow, vData.x * 0.75) * vData.y;
        if (alpha < 0.015) discard;
        gl_FragColor = vec4(0.95, 0.99, 1.0, alpha);
      }
    `
  });

  _rippleMesh = new THREE.InstancedMesh(ripGeo, ripMat, MAX_RIPPLE_INSTANCES);
  _rippleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  _rippleMesh.frustumCulled = false;
  _rippleMesh.renderOrder = 4;
  _rippleMesh.visible = false;
  _rippleMesh.userData.noCollider = true;
  _rippleMesh.raycast = () => {};
  scene.add(_rippleMesh);

  // В) Каустика на дне (подводные световые контуры на твёрдых поверхностях ниже уровня воды)
  const caustGeo = new THREE.PlaneGeometry(1, 1);
  caustGeo.rotateX(-Math.PI / 2);
  _causticDataArr = new Float32Array(MAX_CAUSTIC_INSTANCES * 4);
  _causticDataAttr = new THREE.InstancedBufferAttribute(_causticDataArr, 4);
  _causticDataAttr.setUsage(THREE.DynamicDrawUsage);
  caustGeo.setAttribute('aInstData', _causticDataAttr);

  const caustMat = new THREE.ShaderMaterial({
    uniforms: { uTime: _uWaterTime },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    vertexShader: `
      attribute vec4 aInstData;
      varying vec3 vWorldPos;
      varying vec4 vData;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vData = aInstData;
        #ifdef USE_INSTANCING
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 wp = modelMatrix * vec4(position, 1.0);
        #endif
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec4 vData; // x = alpha
      varying vec2 vUv;
      ${GLSL_WATER_CAUSTICS}
      void main() {
        vec2 edge = smoothstep(0.0, 0.08, vUv) * smoothstep(1.0, 0.92, vUv);
        float c = waterStylizedPattern(vWorldPos.xz * 1.15, uTime * 1.15);
        float net = smoothstep(0.45, 0.92, c);
        float a = net * edge.x * edge.y * vData.x;
        if (a < 0.015) discard;
        gl_FragColor = vec4(0.55, 0.88, 1.0, a);
      }
    `
  });

  _causticMesh = new THREE.InstancedMesh(caustGeo, caustMat, MAX_CAUSTIC_INSTANCES);
  _causticMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  _causticMesh.frustumCulled = false;
  _causticMesh.renderOrder = 1;
  _causticMesh.visible = false;
  _causticMesh.userData.noCollider = true;
  _causticMesh.raycast = () => {};
  scene.add(_causticMesh);
}

/* ---------- 6. ЛЬДИНКИ, СНЕГ НА ВОДЕ И СОСУЛЬКИ/КАПЛИ НА КОЗЫРЬКАХ ---------- */

const MAX_ICE_FLOES = 180;
const MAX_WATER_SNOW = 160;
const MAX_ICICLES = 220;

let _iceFloeMesh = null;
let _waterSnowMesh = null;
let _icicleMesh = null;

const _iceFloes = [];     // { x, z, radius, rotY, phase, waterBlock, isOcean, scale }
const _waterSnows = [];   // { x, z, radius, rotY, phase, waterBlock, isOcean, scale }
const _eaveSpots = [];    // { x, y, z, block, icicleLen, phase, wetDripCd }
let _envScanTimer = 0;
let _eaveScanTimer = 0;
let _eaveLastBlockCount = -1;

function ensureColdAndEaveMeshes() {
  if (_iceFloeMesh) return;

  // Льдинки на поверхности холодной воды (шестигранные тонкие пластины льда)
  const floeGeo = new THREE.CylinderGeometry(0.5, 0.54, 0.09, 6);
  const floeMat = new THREE.MeshStandardMaterial({
    color: 0xd8f4ff,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.12,
    roughness: 0.14,
    metalness: 0.05,
    transparent: true,
    opacity: 0.86
  });
  _iceFloeMesh = new THREE.InstancedMesh(floeGeo, floeMat, MAX_ICE_FLOES);
  _iceFloeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  _iceFloeMesh.frustumCulled = false;
  _iceFloeMesh.castShadow = false;
  _iceFloeMesh.receiveShadow = true;
  _iceFloeMesh.renderOrder = 4;
  _iceFloeMesh.visible = false;
  _iceFloeMesh.userData.noCollider = true;
  _iceFloeMesh.raycast = () => {};
  scene.add(_iceFloeMesh);

  // Островки осевшего снега на воде
  const wsGeo = new THREE.CylinderGeometry(0.5, 0.55, 0.06, 7);
  const wsMat = new THREE.MeshStandardMaterial({
    color: 0xf4f9ff,
    roughness: 0.88,
    metalness: 0.02,
    transparent: true,
    opacity: 0.88
  });
  _waterSnowMesh = new THREE.InstancedMesh(wsGeo, wsMat, MAX_WATER_SNOW);
  _waterSnowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  _waterSnowMesh.frustumCulled = false;
  _waterSnowMesh.castShadow = false;
  _waterSnowMesh.receiveShadow = true;
  _waterSnowMesh.renderOrder = 4;
  _waterSnowMesh.visible = false;
  _waterSnowMesh.userData.noCollider = true;
  _waterSnowMesh.raycast = () => {};
  scene.add(_waterSnowMesh);

  // Сосульки на краях и козырьках объектов (перевёрнутый конус с пивотом у основания сверху)
  const icicleGeo = new THREE.ConeGeometry(0.065, 1.0, 5);
  icicleGeo.rotateX(Math.PI);
  icicleGeo.translate(0, -0.5, 0);
  const icicleMat = new THREE.MeshStandardMaterial({
    color: 0xdff6ff,
    emissive: 0x7dd3fc,
    emissiveIntensity: 0.16,
    roughness: 0.1,
    metalness: 0.08,
    transparent: true,
    opacity: 0.82
  });
  _icicleMesh = new THREE.InstancedMesh(icicleGeo, icicleMat, MAX_ICICLES);
  _icicleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  _icicleMesh.frustumCulled = false;
  _icicleMesh.castShadow = false;
  _icicleMesh.renderOrder = 3;
  _icicleMesh.visible = false;
  _icicleMesh.userData.noCollider = true;
  _icicleMesh.raycast = () => {};
  scene.add(_icicleMesh);
}

// Проверяет, есть ли под точкой козырька пустое пространство (воздух), чтобы сосульки и капли висели только на свисающих краях
function hasAirBelowEdge(wx, bottomY, wz, ignoreBlk) {
  const blocks = S.allBlocks;
  const checkY = bottomY - 0.55;
  if (checkY < 0.15) return false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b === ignoreBlk || b.isDisabled || b._depletedDisabled || b.matterState !== 'solid') continue;
    if (wx >= b.x0 - 0.1 && wx <= b.x1 + 0.1 && wz >= b.z0 - 0.1 && wz <= b.z1 + 0.1) {
      if (checkY >= b.y0 - 0.1 && checkY <= b.y1 + 0.1) return false;
    }
  }
  return true;
}

function rebuildEaveSpotsAround(anchorPos) {
  const prevLenMap = new Map();
  for (let i = 0; i < _eaveSpots.length; i++) {
    const sp = _eaveSpots[i];
    prevLenMap.set(`${sp.block?.id}_${Math.round(sp.x * 2)}_${Math.round(sp.z * 2)}`, sp.icicleLen);
  }
  _eaveSpots.length = 0;

  const blocks = S.allBlocks;
  const maxScanR = 34;
  for (let i = 0; i < blocks.length && _eaveSpots.length < MAX_ICICLES; i++) {
    const b = blocks[i];
    if (!b || b.isDisabled || b._depletedDisabled || b._isCarriedByPlayer || !b.m) continue;
    if (b.matterState !== 'solid' || b.isDynamicPhysics) continue;
    if (b.components && (!b.components.geometry?.enabled || !b.components.physics?.enabled)) continue;
    if (b.isRotated) continue;
    if (b.y0 < 1.2) continue; // Пол у земли не козырёк

    const dx = Math.max(b.x0 - anchorPos.x, 0, anchorPos.x - b.x1);
    const dz = Math.max(b.z0 - anchorPos.z, 0, anchorPos.z - b.z1);
    if (dx * dx + dz * dz > maxScanR * maxScanR) continue;

    // Проходим по 4 нижним ребрам блока с шагом 1.6м
    const step = 1.6;
    const edgeY = b.y0;
    const tryAdd = (ex, ez) => {
      if (_eaveSpots.length >= MAX_ICICLES) return;
      if (!hasAirBelowEdge(ex, edgeY, ez, b)) return;
      // Должна быть хотя бы частично открыта верхняя грань козырька (крыша/навес)
      if (!isPointExposedToSky(ex, b.y1 + 0.12, ez)) return;
      const k = `${b.id}_${Math.round(ex * 2)}_${Math.round(ez * 2)}`;
      const hSeed = Math.abs(Math.sin(ex * 12.9898 + ez * 78.233)) % 1;
      _eaveSpots.push({
        x: ex,
        y: edgeY,
        z: ez,
        block: b,
        icicleLen: prevLenMap.get(k) || 0,
        maxLen: 0.34 + hSeed * 0.58,
        phase: hSeed * Math.PI * 2,
        wetDripCd: rnd(0.2, 2.2)
      });
    };

    const inset = 0.08;
    for (let x = b.x0 + 0.4; x <= b.x1 - 0.4; x += step) {
      tryAdd(x, b.z0 + inset);
      tryAdd(x, b.z1 - inset);
    }
    for (let z = b.z0 + 1.2; z <= b.z1 - 1.2; z += step) {
      tryAdd(b.x0 + inset, z);
      tryAdd(b.x1 - inset, z);
    }
  }
}

/* ---------- 7. ОБНОВЛЕНИЕ ПЕНЫ, РЯБИ, КАУСТИКИ, ЛЬДИНОК И СОСУЛЕК ---------- */

const _waterBodiesTmp = [];
const _obbCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
const _obbSlicePts = Array.from({ length: 12 }, () => new THREE.Vector3());
const _OBB_EDGES = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7]
];
const _sliceOut = { cx: 0, cz: 0, w: 0, d: 0, yaw: 0, isCircle: false };

// Вычисляет точный 2D-контур пересечения наклонённого/обычного 3D-блока с плоскостью воды Y = wy
function sliceBlockAtWaterPlane(b, wy) {
  const pos = b.m.position;
  if (b.shape === 'sphere') {
    const r = (b.hx + b.hy + b.hz) / 3;
    const dy = wy - pos.y;
    if (Math.abs(dy) >= r) return null;
    const rs = Math.sqrt(Math.max(0, r * r - dy * dy));
    if (rs < 0.08) return null;
    _sliceOut.cx = pos.x;
    _sliceOut.cz = pos.z;
    _sliceOut.w = rs * 2;
    _sliceOut.d = rs * 2;
    _sliceOut.yaw = 0;
    _sliceOut.isCircle = true;
    return _sliceOut;
  }

  if (!b.isRotated) {
    if (b.y0 >= wy + 0.08 || b.y1 <= wy - 0.08) return null;
    _sliceOut.cx = pos.x;
    _sliceOut.cz = pos.z;
    _sliceOut.w = b.w;
    _sliceOut.d = b.d;
    _sliceOut.yaw = 0;
    _sliceOut.isCircle = b.shape === 'cylinder';
    return _sliceOut;
  }

  if (b.y0 >= wy + 0.08 || b.y1 <= wy - 0.08) return null;

  const ax = b.axisX, ay = b.axisY, az = b.axisZ;
  const hx = b.hx, hy = b.hy, hz = b.hz;
  for (let i = 0; i < 8; i++) {
    const sx = (i & 1) ? hx : -hx;
    const sz = (i & 2) ? hz : -hz;
    const sy = (i & 4) ? hy : -hy;
    _obbCorners[i].set(
      pos.x + ax.x * sx + ay.x * sy + az.x * sz,
      pos.y + ax.y * sx + ay.y * sy + az.y * sz,
      pos.z + ax.z * sx + ay.z * sy + az.z * sz
    );
  }

  let ptCount = 0;
  for (let e = 0; e < 12; e++) {
    const a = _obbCorners[_OBB_EDGES[e][0]];
    const c = _obbCorners[_OBB_EDGES[e][1]];
    const da = a.y - wy;
    const dc = c.y - wy;
    if ((da <= 0 && dc >= 0) || (da >= 0 && dc <= 0)) {
      const denom = da - dc;
      if (Math.abs(denom) > 1e-6) {
        const t = da / denom;
        if (ptCount < 12) {
          _obbSlicePts[ptCount++].set(a.x + (c.x - a.x) * t, wy, a.z + (c.z - a.z) * t);
        }
      } else if (Math.abs(da) <= 0.06 && ptCount < 11) {
        _obbSlicePts[ptCount++].set(a.x, wy, a.z);
        _obbSlicePts[ptCount++].set(c.x, wy, c.z);
      }
    }
  }
  if (ptCount < 2) return null;

  const hX = Math.hypot(ax.x, ax.z);
  const hY = Math.hypot(ay.x, ay.z);
  const hZ = Math.hypot(az.x, az.z);
  const sX = hX > 0.25 ? hX * hx : 0;
  const sY = hY > 0.25 ? hY * hy : 0;
  const sZ = hZ > 0.25 ? hZ * hz : 0;
  let ux = 1, uz = 0;
  if (sZ >= sX && sZ >= sY && hZ > 0.01) { ux = az.x / hZ; uz = az.z / hZ; }
  else if (sX >= sY && hX > 0.01) { ux = ax.x / hX; uz = ax.z / hX; }
  else if (hY > 0.01) { ux = ay.x / hY; uz = ay.z / hY; }
  const vx = -uz, vz = ux;

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < ptCount; i++) {
    const p = _obbSlicePts[i];
    const u = p.x * ux + p.z * uz;
    const v = p.x * vx + p.z * vz;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const sw = maxU - minU;
  const sd = maxV - minV;
  if (sw < 0.08 || sd < 0.08) return null;
  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  _sliceOut.cx = midU * ux + midV * vx;
  _sliceOut.cz = midU * uz + midV * vz;
  _sliceOut.w = sw;
  _sliceOut.d = sd;
  _sliceOut.yaw = Math.atan2(-uz, ux);
  _sliceOut.isCircle = false;
  return _sliceOut;
}

function collectActiveWaterBodies(anchorPos, oceanOn, oceanY) {
  _waterBodiesTmp.length = 0;
  const blocks = S.allBlocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.isDisabled || b._depletedDisabled || b._evaporated || b._frozenFromLiquid || !b.m) continue;
    if (b.matterState !== 'liquid') continue;
    if (b.liquidTemp === 'hot' || b.effectSource === 'burn') continue;
    const dx = Math.max(b.x0 - anchorPos.x, 0, anchorPos.x - b.x1);
    const dz = Math.max(b.z0 - anchorPos.z, 0, anchorPos.z - b.z1);
    if (dx * dx + dz * dz > 58 * 58) continue;
    _waterBodiesTmp.push(b);
  }
  return _waterBodiesTmp.length > 0 || oceanOn;
}

const _wakePuffs = []; // { x, y, z, vx, vz, size, age, maxAge, seed, isOcean, waterBlock }
let _wfSprayTimer = 0;

function spawnWaterSplashCrown(x, y, z, power = 1.0, liqType = 0) {
  const count = clamp(Math.round(6 + power * 7), 6, 18);
  const col = liqType === 1 ? '#ff942e'
    : liqType === 2 ? '#86efac'
    : liqType === 3 ? '#dc2626'
    : '#e0f7ff';
  emitParticleBurst(x, y + 0.12, z, count, {
    preset: liqType === 1 ? 'spark' : 'circle',
    color: col,
    sizeStart: clamp(0.18 + power * 0.09, 0.16, 0.42),
    sizeEnd: 0.04,
    speed: clamp(3.2 + power * 2.4, 2.8, 7.5),
    dirX: 0,
    dirY: 1,
    dirZ: 0,
    spread: 1.15,
    gravity: -14.5,
    lifetime: 0.58
  });
}

function pushWakePair(x, wy, z, moveDirX, moveDirZ, halfWidth, speed, isOcean, waterBlock) {
  const sideX = -moveDirZ;
  const sideZ = moveDirX;
  for (let s = -1; s <= 1; s += 2) {
    if (_wakePuffs.length >= MAX_RIPPLE_INSTANCES) _wakePuffs.shift();
    const outSpd = clamp(0.45 + speed * 0.16, 0.45, 1.8);
    _wakePuffs.push({
      x: x - moveDirX * (halfWidth * 0.4) + sideX * s * halfWidth * 0.72,
      y: wy + 0.032,
      z: z - moveDirZ * (halfWidth * 0.4) + sideZ * s * halfWidth * 0.72,
      vx: sideX * s * outSpd - moveDirX * 0.25,
      vz: sideZ * s * outSpd - moveDirZ * 0.25,
      size: clamp(0.42 + halfWidth * 0.35, 0.4, 1.35),
      age: 0,
      maxAge: rnd(0.9, 1.45),
      seed: Math.random(),
      isOcean,
      waterBlock
    });
  }
}

function updateWakeSplashesAndWaterfalls(dt, anchorPos, oceanOn, timeSec) {
  ensureWaterInteractionMeshes();

  // 1. Всплески при входе и V-след для игроков и NPC (строго визуально)
  const trackLiving = ent => {
    if (!ent || ent.isDisabled || ent._deadCooldown > 0 || ent._permanentlyDead) return;
    if (ent.isP && S.playerDead) return;
    const entInWater = Boolean(ent.inLiquid && ent.currentLiquidBlock);
    const wy = ent.currentLiquidBlock
      ? ent.currentLiquidBlock.y1
      : (oceanOn ? sampleGlobalOceanHeight(ent.x, ent.z, timeSec) : -9999);

    if (entInWater && !ent._visWasInWater) {
      const impact = clamp(Math.abs(ent.vy || 0) * 0.12 + 0.45, 0.4, 1.8);
      const lType = ent.currentLiquidBlock?.isGlobalOcean ? 0 : classifyLiquidVisualType(ent.currentLiquidBlock);
      spawnWaterSplashCrown(ent.x, wy, ent.z, impact, lType);
    }
    ent._visWasInWater = entInWater;

    if (entInWater && wy > -9000) {
      const px = ent._visWakeX ?? ent.x;
      const pz = ent._visWakeZ ?? ent.z;
      const mdx = ent.x - px;
      const mdz = ent.z - pz;
      const stepD = Math.hypot(mdx, mdz);
      ent._visWakeX = ent.x;
      ent._visWakeZ = ent.z;
      ent._visWakeCd = (ent._visWakeCd || 0) - dt;
      if (stepD > 0.04 && ent._visWakeCd <= 0) {
        ent._visWakeCd = 0.11;
        const spd = stepD / Math.max(0.008, dt);
        pushWakePair(
          ent.x, wy, ent.z,
          mdx / stepD, mdz / stepD,
          0.48, spd,
          Boolean(ent.currentLiquidBlock?.isGlobalOcean),
          ent.currentLiquidBlock
        );
      }
    }
  };
  if (S.player) trackLiving(S.player);
  for (let i = 0; i < S.customNPCs.length; i++) trackLiving(S.customNPCs[i]);

  // 2. Всплески и V-след для динамических блоков/плотов в воде
  const blocks = S.allBlocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || !b.m || !b.isDynamicPhysics || b.isDisabled || b._depletedDisabled || b.matterState !== 'solid') continue;
    const blkInWater = Boolean(b.physInLiquid);
    const bx = b.m.position.x;
    const bz = b.m.position.z;
    if (Math.hypot(bx - anchorPos.x, bz - anchorPos.z) > 48) continue;

    if (blkInWater && !b._visWasInWater) {
      const wy = oceanOn ? sampleGlobalOceanHeight(bx, bz, timeSec) : b.y0 + 0.3;
      const impact = clamp(Math.abs(b.physVy || 0) * 0.14 + Math.min(1.0, (b.w * b.d) * 0.06), 0.45, 2.0);
      spawnWaterSplashCrown(bx, wy, bz, impact, 0);
    }
    b._visWasInWater = blkInWater;

    if (blkInWater) {
      const hSpd = Math.hypot(b.physVx || 0, b.physVz || 0);
      b._visWakeCd = (b._visWakeCd || 0) - dt;
      if (hSpd > 0.85 && b._visWakeCd <= 0) {
        b._visWakeCd = 0.14;
        const wy = oceanOn ? sampleGlobalOceanHeight(bx, bz, timeSec) : (b.y0 + (b.h || 1) * 0.45);
        pushWakePair(
          bx, wy, bz,
          b.physVx / hSpd, b.physVz / hSpd,
          clamp(Math.min(b.w, b.d) * 0.48, 0.45, 2.2),
          hSpd, oceanOn, null
        );
      }
    }
  }

  // 3. Обновление пула V-следов в InstancedMesh (_rippleMesh)
  let wakeCount = 0;
  for (let i = _wakePuffs.length - 1; i >= 0; i--) {
    const wp = _wakePuffs[i];
    wp.age += dt;
    if (wp.age >= wp.maxAge) {
      _wakePuffs.splice(i, 1);
      continue;
    }
    const t01 = wp.age / wp.maxAge;
    wp.x += wp.vx * dt;
    wp.z += wp.vz * dt;
    wp.vx *= Math.exp(-1.6 * dt);
    wp.vz *= Math.exp(-1.6 * dt);
    const wy = wp.isOcean
      ? sampleGlobalOceanHeight(wp.x, wp.z, timeSec) + 0.036
      : (wp.waterBlock?.y1 !== undefined ? wp.waterBlock.y1 + 0.032 : wp.y);

    const sc = wp.size * (0.75 + t01 * 1.45);
    const alpha = Math.sin(clamp(t01 / 0.18, 0, 1) * Math.PI * 0.5) * (1 - t01) * 0.58;
    if (wakeCount < MAX_RIPPLE_INSTANCES) {
      _instDummy.position.set(wp.x, wy, wp.z);
      _instDummy.rotation.set(0, wp.seed * Math.PI * 2, 0);
      _instDummy.scale.set(sc, 1, sc);
      _instDummy.updateMatrix();
      _rippleMesh.setMatrixAt(wakeCount, _instDummy.matrix);
      const o = wakeCount * 4;
      _rippleDataArr[o] = t01;
      _rippleDataArr[o + 1] = alpha;
      _rippleDataArr[o + 2] = wp.seed;
      _rippleDataArr[o + 3] = 0;
      wakeCount++;
    }
  }
  _rippleMesh.count = wakeCount;
  _rippleMesh.visible = wakeCount > 0;
  if (wakeCount > 0) {
    _rippleMesh.instanceMatrix.needsUpdate = true;
    _rippleDataAttr.needsUpdate = true;
  }

  // 4. Лёгкая дымка брызг у основания высоких водопадов
  _wfSprayTimer -= dt;
  if (_wfSprayTimer <= 0) {
    _wfSprayTimer = 0.22;
    for (let i = 0; i < _waterBodiesTmp.length; i++) {
      const wb = _waterBodiesTmp[i];
      if (!wb || !wb.m || (wb.h || 1) < 2.2) continue;
      if (Math.hypot(wb.m.position.x - anchorPos.x, wb.m.position.z - anchorPos.z) > 36) continue;
      const lType = classifyLiquidVisualType(wb);
      const sprayCol = lType === 2 ? '#86efac' : (lType === 3 ? '#dc2626' : '#e0f7ff');
      emitParticleBurst(
        wb.m.position.x + rnd(-wb.hx, wb.hx),
        wb.y0 + 0.25,
        wb.m.position.z + rnd(-wb.hz, wb.hz),
        1,
        {
          preset: 'smoke',
          color: sprayCol,
          sizeStart: 0.45,
          sizeEnd: 1.25,
          speed: 1.15,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.9,
          gravity: 1.1,
          lifetime: 0.78
        }
      );
    }
  }
}

function updateFoamRipplesAndCaustics(anchorPos, oceanOn, timeSec) {
  ensureWaterInteractionMeshes();

  const os = S.worldSettings?.oceanSettings;
  const oceanBaseY = oceanOn ? (Number(os?.levelY) ?? -1.5) : -99999;
  const useCpuFoamFallback = _uUseDepth.value < 0.5;

  let foamCount = 0;
  let causticCount = 0;

  const pushFoam = (x, y, z, halfW, halfD, bandW, rotY, isCircle, alpha, clipMinX, clipMaxX, clipMinZ, clipMaxZ) => {
    if (!useCpuFoamFallback || foamCount >= MAX_FOAM_INSTANCES) return;
    _instDummy.position.set(x, y, z);
    _instDummy.rotation.set(0, rotY, 0);
    _instDummy.scale.set((halfW + bandW) * 2, 1, (halfD + bandW) * 2);
    _instDummy.updateMatrix();
    _foamMesh.setMatrixAt(foamCount, _instDummy.matrix);
    const o = foamCount * 4;
    _foamDataArr[o] = halfW;
    _foamDataArr[o + 1] = halfD;
    _foamDataArr[o + 2] = bandW;
    _foamDataArr[o + 3] = isCircle ? -alpha : alpha;
    _foamClipArr[o] = clipMinX;
    _foamClipArr[o + 1] = clipMaxX;
    _foamClipArr[o + 2] = clipMinZ;
    _foamClipArr[o + 3] = clipMaxZ;
    foamCount++;
  };

  const pushCaustic = (x, y, z, sx, sz, rotY, alpha) => {
    if (causticCount >= MAX_CAUSTIC_INSTANCES) return;
    _instDummy.position.set(x, y, z);
    _instDummy.rotation.set(0, rotY, 0);
    _instDummy.scale.set(sx, 1, sz);
    _instDummy.updateMatrix();
    _causticMesh.setMatrixAt(causticCount, _instDummy.matrix);
    const o = causticCount * 4;
    _causticDataArr[o] = alpha;
    _causticDataArr[o + 1] = 0;
    _causticDataArr[o + 2] = 0;
    _causticDataArr[o + 3] = 0;
    causticCount++;
  };

  // 1. Твёрдые блоки: точная обводка-мениск без кругов + каустика на погружённом дне
  const blocks = S.allBlocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.isDisabled || b._depletedDisabled || b._isCarriedByPlayer || !b.m) continue;
    if (b.matterState !== 'solid') continue;
    if (b.components && (!b.components.geometry?.enabled || !b.components.physics?.enabled)) continue;

    const dx = Math.max(b.x0 - anchorPos.x, 0, anchorPos.x - b.x1);
    const dz = Math.max(b.z0 - anchorPos.z, 0, anchorPos.z - b.z1);
    if (dx * dx + dz * dz > 58 * 58) continue;

    // 1A. Пересечение с конечными водными блоками (проверка по перекрытию AABB, а не только центра!)
    let coveredByWaterBlock = false;
    for (let wi = 0; wi < _waterBodiesTmp.length; wi++) {
      const wb = _waterBodiesTmp[wi];
      if (b.x1 < wb.x0 - 0.1 || b.x0 > wb.x1 + 0.1 || b.z1 < wb.z0 - 0.1 || b.z0 > wb.z1 + 0.1) continue;
      if (b.y0 < wb.y1 + 0.08 && b.y1 > wb.y1 - 0.08) {
        const sl = sliceBlockAtWaterPlane(b, wb.y1);
        if (sl) {
          const bandW = clamp(Math.min(sl.w, sl.d) * 0.18, 0.24, 0.46);
          pushFoam(sl.cx, wb.y1 + 0.028, sl.cz, sl.w * 0.5, sl.d * 0.5, bandW, sl.yaw, sl.isCircle, 0.94, wb.x0, wb.x1, wb.z0, wb.z1);
          coveredByWaterBlock = true;
        }
      } else if (b.y1 < wb.y1 - 0.08 && b.y1 > wb.y0 - 0.5 && !b.isRotated) {
        const ox0 = Math.max(b.x0, wb.x0);
        const ox1 = Math.min(b.x1, wb.x1);
        const oz0 = Math.max(b.z0, wb.z0);
        const oz1 = Math.min(b.z1, wb.z1);
        if (ox1 - ox0 > 0.2 && oz1 - oz0 > 0.2) {
          const depthFade = clamp(1 - (wb.y1 - b.y1) / 14.0, 0.12, 0.45);
          pushCaustic((ox0 + ox1) * 0.5, b.y1 + 0.025, (oz0 + oz1) * 0.5, ox1 - ox0, oz1 - oz0, 0, depthFade);
        }
      }
    }

    // 1B. Пересечение с Глобальным Океаном (сетка 12×12 повторяет волны океана по всему периметру острова/плота)
    if (oceanOn && !coveredByWaterBlock) {
      const sampleX = clamp(anchorPos.x, b.x0, b.x1);
      const sampleZ = clamp(anchorPos.z, b.z0, b.z1);
      const localOceanY = sampleGlobalOceanHeight(sampleX, sampleZ, timeSec);
      const amp = Math.max(0, Number(os?.amplitude) || 0);

      if (b.y0 < oceanBaseY + amp + 0.15 && b.y1 > oceanBaseY - amp - 0.15) {
        const sl = sliceBlockAtWaterPlane(b, localOceanY);
        if (sl) {
          const bandW = clamp(Math.min(sl.w, sl.d) * 0.16, 0.28, 0.52);
          pushFoam(sl.cx, oceanBaseY + 0.032, sl.cz, sl.w * 0.5, sl.d * 0.5, bandW, sl.yaw, sl.isCircle, 0.94, -99999, 99999, -99999, 99999);
        }
      } else if (b.y1 < localOceanY - 0.1 && b.y1 > localOceanY - 16.0 && !b.isRotated) {
        const depthFade = clamp(1 - (localOceanY - b.y1) / 15.0, 0.12, 0.44);
        pushCaustic(b.m.position.x, b.y1 + 0.025, b.m.position.z, b.w, b.d, 0, depthFade);
      }
    }
  }

  // 2. Игрок и NPC в воде: аккуратная белая каёмка + деликатная рябь ТОЛЬКО при движении
  const processLiving = (ent, idx) => {
    if (!ent || ent.isDisabled || ent._deadCooldown > 0 || ent._permanentlyDead) return;
    if (ent.isP && S.playerDead) return;
    const ph = (ent.colliderHeight || 2.5) * Math.abs(ent.rig?.g?.scale?.y || 1);

    let wy = -Infinity;
    let isOcean = false;
    let clip = [-99999, 99999, -99999, 99999];
    for (let wi = 0; wi < _waterBodiesTmp.length; wi++) {
      const wb = _waterBodiesTmp[wi];
      if (ent.x >= wb.x0 && ent.x <= wb.x1 && ent.z >= wb.z0 && ent.z <= wb.z1) {
        if (wb.y1 >= ent.y - 0.1 && wb.y0 <= ent.y + ph + 0.1 && wb.y1 > wy) {
          wy = wb.y1;
          isOcean = false;
          clip = [wb.x0, wb.x1, wb.z0, wb.z1];
        }
      }
    }
    if (oceanOn) {
      const oy = sampleGlobalOceanHeight(ent.x, ent.z, timeSec);
      if (oy >= ent.y - 0.25 && oy > wy) {
        wy = oy;
        isOcean = true;
        clip = [-99999, 99999, -99999, 99999];
      }
    }
    if (wy <= -90000) return;

    if (ent.y < wy + 0.08 && ent.y + ph > wy - 0.2) {
      const rEnt = (ent.colliderRadius || 0.42) * Math.abs(ent.rig?.g?.scale?.x || 1);
      const foamY = isOcean ? (oceanBaseY + 0.036) : (wy + 0.032);
      pushFoam(ent.x, foamY, ent.z, rEnt, rEnt, 0.34, 0, true, 0.88, clip[0], clip[1], clip[2], clip[3]);
    }
  };

  if (S.player) processLiving(S.player, 0);
  for (let i = 0; i < S.customNPCs.length; i++) processLiving(S.customNPCs[i], i + 1);

  _foamMesh.count = foamCount;
  _foamMesh.visible = foamCount > 0;
  if (foamCount > 0) {
    _foamMesh.instanceMatrix.needsUpdate = true;
    _foamDataAttr.needsUpdate = true;
    _foamClipAttr.needsUpdate = true;
  }

  _causticMesh.count = causticCount;
  _causticMesh.visible = causticCount > 0;
  if (causticCount > 0) {
    _causticMesh.instanceMatrix.needsUpdate = true;
    _causticDataAttr.needsUpdate = true;
  }
}

function updateColdWaterSurfaceAndEaves(dt, anchorPos, oceanOn, timeSec) {
  ensureColdAndEaveMeshes();

  const globalC = S.weatherRuntime?.globalTempC ?? 15;
  const ws = S.worldSettings?.weatherSettings;
  const sub = normalizeWeatherSubstance(ws?.type);
  const phase = S.weatherRuntime?.phase || 'none';
  const pInfo = WEATHER_PHASES[phase] || WEATHER_PHASES.none;
  const intensity = clamp(Number(ws?.intensity) ?? 0.75, 0.1, 1.0);
  const isSnowing = sub !== 'none' && pInfo.kind === 'snow' && phase !== 'ash';
  const isRaining = sub !== 'none' && (pInfo.kind === 'rain' || pInfo.isHail);
  const hasThermal = getActiveThermalSources().length > 0;

  // 1. Периодический спавн плавающих льдинок (при холоде <= 0°C) и снега на воде
  _envScanTimer -= dt;
  if (_envScanTimer <= 0) {
    _envScanTimer = 0.45;

    const pickWaterPoint = () => {
      if (_waterBodiesTmp.length > 0 && (!oceanOn || Math.random() < 0.6)) {
        const wb = _waterBodiesTmp[(Math.random() * _waterBodiesTmp.length) | 0];
        if (!wb || wb._frozenFromLiquid) return null;
        const padX = Math.min(0.4, wb.hx * 0.25);
        const padZ = Math.min(0.4, wb.hz * 0.25);
        const wx = clamp(rnd(wb.x0 + padX, wb.x1 - padX), anchorPos.x - 38, anchorPos.x + 38);
        const wz = clamp(rnd(wb.z0 + padZ, wb.z1 - padZ), anchorPos.z - 38, anchorPos.z + 38);
        return { x: wx, y: wb.y1, z: wz, waterBlock: wb, isOcean: false };
      }
      if (oceanOn) {
        const ang = Math.random() * Math.PI * 2;
        const dist = 3 + Math.random() * 34;
        const wx = anchorPos.x + Math.cos(ang) * dist;
        const wz = anchorPos.z + Math.sin(ang) * dist;
        return { x: wx, y: sampleGlobalOceanHeight(wx, wz, timeSec), z: wz, waterBlock: null, isOcean: true };
      }
      return null;
    };

    // Льдинки на холодной воде (до ~0°C и ниже, пока водоём ещё жидкий)
    if (_iceFloes.length < MAX_ICE_FLOES) {
      for (let k = 0; k < 3; k++) {
        const pt = pickWaterPoint();
        if (!pt) break;
        const tC = hasThermal ? sampleThermalSourcesAt(pt.x, pt.y + 0.2, pt.z, globalC) : globalC;
        const effWaterCold = pt.waterBlock?.liquidTemp === 'cold' ? tC - 8 : tC;
        if (effWaterCold <= 0.5 && isPointExposedToSky(pt.x, pt.y + 0.15, pt.z)) {
          _iceFloes.push({
            x: pt.x,
            z: pt.z,
            radius: rnd(0.55, 1.55),
            rotY: rnd(0, Math.PI * 2),
            phase: rnd(0, Math.PI * 2),
            waterBlock: pt.waterBlock,
            isOcean: pt.isOcean,
            scale: 0.08
          });
        }
      }
    }

    // Падающий снег, оседающий на поверхности воды
    if (isSnowing && _waterSnows.length < MAX_WATER_SNOW) {
      const spawns = Math.max(1, Math.round(intensity * 3));
      for (let k = 0; k < spawns; k++) {
        const pt = pickWaterPoint();
        if (!pt) break;
        const tC = hasThermal ? sampleThermalSourcesAt(pt.x, pt.y + 0.2, pt.z, globalC) : globalC;
        if (tC <= 6 && isPointExposedToSky(pt.x, pt.y + 0.15, pt.z)) {
          _waterSnows.push({
            x: pt.x,
            z: pt.z,
            radius: rnd(0.45, 1.25),
            rotY: rnd(0, Math.PI * 2),
            phase: rnd(0, Math.PI * 2),
            waterBlock: pt.waterBlock,
            isOcean: pt.isOcean,
            scale: 0.1
          });
        }
      }
    }
  }

  // Анимация и обновление льдинок на воде
  let floeCount = 0;
  for (let i = _iceFloes.length - 1; i >= 0; i--) {
    const f = _iceFloes[i];
    if (f.isOcean && !oceanOn) { _iceFloes.splice(i, 1); continue; }
    if (!f.isOcean && (!f.waterBlock || f.waterBlock.isDisabled || f.waterBlock._depletedDisabled || f.waterBlock._frozenFromLiquid || f.waterBlock.matterState !== 'liquid')) {
      _iceFloes.splice(i, 1);
      continue;
    }
    if (Math.hypot(f.x - anchorPos.x, f.z - anchorPos.z) > 46) {
      _iceFloes.splice(i, 1);
      continue;
    }

    const wy = f.isOcean ? sampleGlobalOceanHeight(f.x, f.z, timeSec) : f.waterBlock.y1;
    const tC = hasThermal ? sampleThermalSourcesAt(f.x, wy + 0.2, f.z, globalC) : globalC;
    const effC = f.waterBlock?.liquidTemp === 'cold' ? tC - 8 : tC;

    if (effC <= 0.5) {
      f.scale = Math.min(1.0, f.scale + dt * (effC < -10 ? 0.22 : 0.11));
    } else {
      f.scale -= dt * clamp(0.08 + effC * 0.014, 0.08, 0.55);
      if (f.scale <= 0.04) {
        _iceFloes.splice(i, 1);
        continue;
      }
    }

    const bob = Math.sin(timeSec * 1.9 + f.phase) * 0.025;
    const tilt = Math.cos(timeSec * 1.6 + f.phase) * 0.04;
    _instDummy.position.set(f.x, wy + 0.018 + bob, f.z);
    _instDummy.rotation.set(tilt, f.rotY + Math.sin(timeSec * 0.25 + f.phase) * 0.08, -tilt * 0.8);
    _instDummy.scale.set(f.radius * f.scale, 1.0, f.radius * f.scale * 0.82);
    _instDummy.updateMatrix();
    _iceFloeMesh.setMatrixAt(floeCount++, _instDummy.matrix);
  }
  _iceFloeMesh.count = floeCount;
  _iceFloeMesh.visible = floeCount > 0;
  if (floeCount > 0) _iceFloeMesh.instanceMatrix.needsUpdate = true;

  // Анимация снега на поверхности воды
  let wsCount = 0;
  for (let i = _waterSnows.length - 1; i >= 0; i--) {
    const s = _waterSnows[i];
    if (s.isOcean && !oceanOn) { _waterSnows.splice(i, 1); continue; }
    if (!s.isOcean && (!s.waterBlock || s.waterBlock.isDisabled || s.waterBlock._depletedDisabled || s.waterBlock.matterState !== 'liquid')) {
      _waterSnows.splice(i, 1);
      continue;
    }
    if (Math.hypot(s.x - anchorPos.x, s.z - anchorPos.z) > 44) {
      _waterSnows.splice(i, 1);
      continue;
    }

    const wy = s.isOcean ? sampleGlobalOceanHeight(s.x, s.z, timeSec) : s.waterBlock.y1;
    const tC = hasThermal ? sampleThermalSourcesAt(s.x, wy + 0.2, s.z, globalC) : globalC;
    if (isSnowing && tC <= 4) {
      s.scale = Math.min(1.0, s.scale + dt * 0.16 * intensity);
    } else {
      const melt = tC > 2 ? (0.12 + tC * 0.015) : 0.045;
      s.scale -= dt * melt;
      if (s.scale <= 0.04) {
        _waterSnows.splice(i, 1);
        continue;
      }
    }

    const bob = Math.sin(timeSec * 2.3 + s.phase) * 0.018;
    _instDummy.position.set(s.x, wy + 0.024 + bob, s.z);
    _instDummy.rotation.set(0, s.rotY, 0);
    _instDummy.scale.set(s.radius * s.scale, 1.0, s.radius * s.scale);
    _instDummy.updateMatrix();
    _waterSnowMesh.setMatrixAt(wsCount++, _instDummy.matrix);
  }
  _waterSnowMesh.count = wsCount;
  _waterSnowMesh.visible = wsCount > 0;
  if (wsCount > 0) _waterSnowMesh.instanceMatrix.needsUpdate = true;

  // 2. Сосульки и стекающие капли жидкостей на краях и козырьках объектов
  _eaveScanTimer -= dt;
  if (_eaveScanTimer <= 0 || _eaveLastBlockCount !== S.allBlocks.length) {
    _eaveScanTimer = 0.85;
    _eaveLastBlockCount = S.allBlocks.length;
    rebuildEaveSpotsAround(anchorPos);
  }

  let icicleCount = 0;
  let dripBudget = 4; // Макс. 4 новые капли за кадр (экономия частиц)
  const dripCol = sub === 'blood' ? '#dc2626' : (sub === 'acid' ? '#4ade80' : '#93c5fd');

  for (let i = 0; i < _eaveSpots.length; i++) {
    const sp = _eaveSpots[i];
    if (!sp.block || sp.block.isDisabled || sp.block._depletedDisabled) continue;

    const tC = hasThermal ? sampleThermalSourcesAt(sp.x, sp.y, sp.z, globalC) : globalC;

    // Рост сосулек при отрицательной температуре (<= -2°C) и таяние в тепле
    if (tC <= -2) {
      const growthSpd = (isSnowing || isRaining ? 0.055 : 0.022) * clamp((-tC) / 15, 0.4, 2.2);
      sp.icicleLen = Math.min(sp.maxLen, sp.icicleLen + growthSpd * dt);
    } else if (sp.icicleLen > 0) {
      const meltSpd = clamp(0.02 + tC * 0.008, 0.02, 0.25);
      sp.icicleLen = Math.max(0, sp.icicleLen - meltSpd * dt);
    }

    if (sp.icicleLen > 0.04 && icicleCount < MAX_ICICLES) {
      const wScale = clamp(0.55 + (sp.icicleLen / Math.max(0.2, sp.maxLen)) * 0.75, 0.5, 1.35);
      _instDummy.position.set(sp.x, sp.y + 0.02, sp.z);
      _instDummy.rotation.set(0, sp.phase, 0);
      _instDummy.scale.set(wScale, sp.icicleLen, wScale);
      _instDummy.updateMatrix();
      _icicleMesh.setMatrixAt(icicleCount++, _instDummy.matrix);
    }

    // Стекающие капли с козырьков (при дожде или таянии сосулек)
    const shouldDrip = isRaining || (sp.icicleLen > 0.05 && tC > -1);
    if (shouldDrip && dripBudget > 0) {
      sp.wetDripCd -= dt * (isRaining ? (0.7 + intensity * 1.2) : 0.85);
      if (sp.wetDripCd <= 0) {
        sp.wetDripCd = rnd(0.75, 2.6);
        dripBudget--;
        const dropY = sp.y - Math.max(0.04, sp.icicleLen);
        emitParticleBurst(sp.x, dropY, sp.z, 1, {
          preset: 'circle',
          color: isRaining ? dripCol : '#bae6fd',
          sizeStart: 0.11,
          sizeEnd: 0.05,
          speed: 0.25,
          dirX: 0,
          dirY: -1,
          dirZ: 0,
          spread: 0.06,
          gravity: -14.5,
          lifetime: 0.85
        });
      }
    }
  }

  _icicleMesh.count = icicleCount;
  _icicleMesh.visible = icicleCount > 0;
  if (icicleCount > 0) _icicleMesh.instanceMatrix.needsUpdate = true;
}

/* ---------- 8. ГЛАВНЫЙ КАДРОВЫЙ ТИК МОДУЛЯ ---------- */

let _foamTickAccum = 0;

export function updateWaterAndOcean(dt) {
  const timeSec = S.time || performance.now() * 0.001;
  _uWaterTime.value = timeSec;

  if (S.itemStudioOpen || S.state === 'menu') {
    if (_oceanMesh) _oceanMesh.visible = false;
    if (_foamMesh) _foamMesh.visible = false;
    if (_rippleMesh) _rippleMesh.visible = false;
    if (_causticMesh) _causticMesh.visible = false;
    if (_iceFloeMesh) _iceFloeMesh.visible = false;
    if (_waterSnowMesh) _waterSnowMesh.visible = false;
    if (_icicleMesh) _icicleMesh.visible = false;
    return;
  }

  const os = ensureOceanSettings();
  const anchorPos = (S.state === 'play' && S.player && !S.playerDead)
    ? { x: S.player.x, y: S.player.y, z: S.player.z }
    : { x: camera.position.x, y: camera.position.y, z: camera.position.z };

  getEffectiveSkyColors(_uSkyMid.value, _uSkyHoriz.value);
  const sunS = S.worldSettings?.sunSettings;
  if (sunS) {
    _uSunDir.value.set(Number(sunS.x) || 45, Math.max(8, Number(sunS.y) || 85), Number(sunS.z) || 35).normalize();
  }

  // 1. Обновление Глобального Океана
  const oceanOn = Boolean(os.enabled);
  if (oceanOn) {
    ensureGlobalOceanMesh();
    const snapX = Math.round(anchorPos.x / OCEAN_STEP) * OCEAN_STEP;
    const snapZ = Math.round(anchorPos.z / OCEAN_STEP) * OCEAN_STEP;
    _oceanMesh.position.set(snapX, Number(os.levelY) ?? -1.5, snapZ);
    _oceanMesh.visible = true;

    _oceanUniforms.uAmp.value = Math.max(0, Number(os.amplitude) || 0);
    _oceanUniforms.uSpeed.value = clamp(Number(os.waveSpeed) || 1.3, 0.1, 8.0);
    _oceanUniforms.uFreq.value = clamp(Number(os.waveScale) || 0.11, 0.02, 0.5);
    _oceanUniforms.uShallowCol.value.set(os.color || '#28a8ff');
    _oceanUniforms.uDeepCol.value.set(os.deepColor || '#0c52d6');
    _oceanUniforms.uOpacity.value = clamp(Number(os.opacity) ?? 0.82, 0.25, 0.98);
    _oceanUniforms.uAnchorXZ.value.set(snapX, snapZ);
    if (_foamUniforms) {
      _foamUniforms.uOceanAmp.value = _oceanUniforms.uAmp.value;
      _foamUniforms.uOceanSpeed.value = _oceanUniforms.uSpeed.value;
      _foamUniforms.uOceanFreq.value = _oceanUniforms.uFreq.value;
    }

    const fogCol = S.weatherRuntime?.effectiveFogColor || S.worldSettings?.fogColor || '#88ccff';
    const fogDens = S.weatherRuntime?.effectiveFogDensity ?? S.worldSettings?.fogDensity ?? 0.0038;
    _oceanUniforms.uFogColor.value.set(fogCol);
    _oceanUniforms.uFogDensity.value = fogDens;
  } else if (_oceanMesh && _oceanMesh.visible) {
    _oceanMesh.visible = false;
  }

  // 2. Пена пересечения (мениск), капиллярная рябь и каустика на дне
  const hasWater = collectActiveWaterBodies(anchorPos, oceanOn, Number(os.levelY) ?? -1.5);
  _foamTickAccum += dt;
  if (_foamTickAccum >= 0.06) {
    _foamTickAccum = 0;
    if (hasWater) {
      updateFoamRipplesAndCaustics(anchorPos, oceanOn, timeSec);
    } else if (_foamMesh && (_foamMesh.visible || _rippleMesh.visible || _causticMesh.visible)) {
      _foamMesh.visible = false;
      _rippleMesh.visible = false;
      _causticMesh.visible = false;
    }
  }

  // 2.5. Всплески при входе, V-след на воде и дымка у основания водопадов
  updateWakeSplashesAndWaterfalls(dt, anchorPos, oceanOn, timeSec);

  // 3. Льдинки и снег на воде + сосульки и капли с козырьков
  updateColdWaterSurfaceAndEaves(dt, anchorPos, oceanOn, timeSec);
}

export function clearWaterAndOceanRuntime() {
  _wakePuffs.length = 0;
  _iceFloes.length = 0;
  _waterSnows.length = 0;
  _eaveSpots.length = 0;
  _eaveLastBlockCount = -1;
  for (const m of [_foamMesh, _rippleMesh, _causticMesh, _iceFloeMesh, _waterSnowMesh, _icicleMesh]) {
    if (m) {
      m.count = 0;
      m.visible = false;
    }
  }
}

export function prewarmWaterAndOcean() {
  ensureGlobalOceanMesh();
  ensureWaterInteractionMeshes();
  ensureColdAndEaveMeshes();
  return [_oceanMesh, _foamMesh, _rippleMesh, _causticMesh, _iceFloeMesh, _waterSnowMesh, _icicleMesh].filter(Boolean);
}