// src/core/TextureFactory.js
import { S, TAU } from './State.js';

// Глобальные uniforms параметрического скругления граней (меняются мгновенно без пересборки сцены)
const _uBevelBlockRadius = { value: 0.08 };
const _uBevelCharRadius = { value: 0.034 };
const _bevelDepthMatCache = new Map();

export function syncWorldBevelSettings() {
  const bs = S.worldSettings?.bevelSettings;
  const enabled = bs ? bs.enabled !== false : true;
  const r = enabled ? Math.max(0, Math.min(0.35, Number(bs?.radius ?? 0.08) || 0)) : 0;
  const chScale = Math.max(0, Math.min(1.0, Number(bs?.charScale ?? 0.42) || 0.42));
  _uBevelBlockRadius.value = r;
  _uBevelCharRadius.value = r * chScale;
}

// Единая геометрия куба 3×3×3: на CPU это точный куб (для Raycaster и BoxHelper),
// а в вершинном шейдере углы и рёбра складываются в идеальную метрическую 2-сегментную дугу
export function createParametricRoundedBoxGeometry(w = 1, h = 1, d = 1, offsetY = 0) {
  const geo = new THREE.BoxGeometry(w, h, d, 3, 3, 3);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const count = pos.count;

  const halfArr = new Float32Array(count * 4);
  const dirArr = new Float32Array(count * 3);
  const faceArr = new Float32Array(count * 3);
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;

  for (let i = 0; i < count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);

    const sx = px >= 0 ? 1 : -1;
    const sy = py >= 0 ? 1 : -1;
    const sz = pz >= 0 ? 1 : -1;

    const o4 = i * 4;
    halfArr[o4]     = sx * hw;
    halfArr[o4 + 1] = sy * hh;
    halfArr[o4 + 2] = sz * hd;
    halfArr[o4 + 3] = offsetY;

    // Вершины на внешнем контуре грани (|coord / half| > 0.75) образуют гладкий скос 45° и скруглённый угол
    const bx = Math.abs(px / (hw || 1)) > 0.75 ? sx : 0;
    const by = Math.abs(py / (hh || 1)) > 0.75 ? sy : 0;
    const bz = Math.abs(pz / (hd || 1)) > 0.75 ? sz : 0;
    const bLen = Math.hypot(bx, by, bz) || 1;

    const o3 = i * 3;
    dirArr[o3]     = bx / bLen;
    dirArr[o3 + 1] = by / bLen;
    dirArr[o3 + 2] = bz / bLen;

    faceArr[o3]     = norm.getX(i);
    faceArr[o3 + 1] = norm.getY(i);
    faceArr[o3 + 2] = norm.getZ(i);
  }

  geo.setAttribute('aBevelHalf', new THREE.BufferAttribute(halfArr, 4));
  geo.setAttribute('aBevelDir', new THREE.BufferAttribute(dirArr, 3));
  geo.setAttribute('aFaceNorm', new THREE.BufferAttribute(faceArr, 3));

  if (offsetY !== 0) {
    geo.translate(0, offsetY, 0);
  }
  geo.userData.isParametricRoundedBox = true;
  return geo;
}

const _GLSL_BEVEL_CALC = `
  #ifdef USE_INSTANCING
    vec3 _bvScale = vec3(
      max(0.001, length(instanceMatrix[0].xyz)),
      max(0.001, length(instanceMatrix[1].xyz)),
      max(0.001, length(instanceMatrix[2].xyz))
    );
  #else
    vec3 _bvScale = vec3(
      max(0.001, length(modelMatrix[0].xyz)),
      max(0.001, length(modelMatrix[1].xyz)),
      max(0.001, length(modelMatrix[2].xyz))
    );
  #endif
  float _bvHasAttr = step(0.0001, dot(aBevelHalf.xyz, aBevelHalf.xyz));
  vec3 _bvHalfAbs = max(abs(aBevelHalf.xyz), vec3(0.0005));
  vec3 _bvSign = vec3(
    aBevelHalf.x >= 0.0 ? 1.0 : -1.0,
    aBevelHalf.y >= 0.0 ? 1.0 : -1.0,
    aBevelHalf.z >= 0.0 ? 1.0 : -1.0
  );
  vec3 _bvWorldSize = _bvHalfAbs * 2.0 * _bvScale;
  float _bvMinDim = min(_bvWorldSize.x, min(_bvWorldSize.y, _bvWorldSize.z));
  float _bvR = min(max(0.0, uBevelRadius), _bvMinDim * 0.42) * _bvHasAttr;
  vec3 _bvRLoc = vec3(_bvR) / _bvScale;
  vec3 _bvCentered = _bvSign * (_bvHalfAbs - _bvRLoc) + aBevelDir * _bvRLoc;
  vec3 _bvPos = mix(position, _bvCentered + vec3(0.0, aBevelHalf.w, 0.0), _bvHasAttr);
`;

export function applyRoundedBoxShader(mat, opts = {}) {
  if (!mat) return mat;
  const isCharacter = Boolean(opts.isCharacter);
  const studTiling = Boolean(opts.studTiling);
  const radiusUniform = isCharacter ? _uBevelCharRadius : _uBevelBlockRadius;

  if (!mat.userData) mat.userData = {};
  mat.userData.hasRoundedBoxShader = true;

  mat.customProgramCacheKey = () =>
    `debix_rbox_v1_${studTiling ? 'stud' : 'plain'}`;

  mat.onBeforeCompile = shader => {
    shader.uniforms.uBevelRadius = radiusUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBevelHalf;
        attribute vec3 aBevelDir;
        attribute vec3 aFaceNorm;
        uniform float uBevelRadius;`
      )
      .replace(
        '#include <uv_vertex>',
        `${_GLSL_BEVEL_CALC}
        #include <uv_vertex>
        ${studTiling ? `
        #ifdef USE_UV
          vec3 _bvNormP = _bvCentered / (_bvHalfAbs * 2.0);
          vec3 _bvAN = abs(aFaceNorm);
          vec2 _bvBaseUv;
          vec2 _bvRep;
          if (_bvAN.x > 0.5) {
            _bvBaseUv = vec2(aFaceNorm.x > 0.0 ? (0.5 - _bvNormP.z) : (_bvNormP.z + 0.5), _bvNormP.y + 0.5);
            _bvRep = vec2(max(0.5, _bvWorldSize.z * 0.5), max(0.5, _bvWorldSize.y * 0.5));
          } else if (_bvAN.y > 0.5) {
            _bvBaseUv = vec2(_bvNormP.x + 0.5, aFaceNorm.y > 0.0 ? (0.5 - _bvNormP.z) : (_bvNormP.z + 0.5));
            _bvRep = vec2(max(0.5, _bvWorldSize.x * 0.5), max(0.5, _bvWorldSize.z * 0.5));
          } else {
            _bvBaseUv = vec2(aFaceNorm.z > 0.0 ? (_bvNormP.x + 0.5) : (0.5 - _bvNormP.x), _bvNormP.y + 0.5);
            _bvRep = vec2(max(0.5, _bvWorldSize.x * 0.5), max(0.5, _bvWorldSize.y * 0.5));
          }
          if (_bvHasAttr > 0.5) {
            vUv = ( uvTransform * vec3( _bvBaseUv * _bvRep, 1.0 ) ).xy;
          }
        #endif` : ''}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed = _bvPos;`
      );

    if (shader.vertexShader.indexOf('#include <beginnormal_vertex>') !== -1) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        if (_bvHasAttr > 0.5) {
          objectNormal = _bvR > 0.0002 ? normalize(aBevelDir * _bvScale) : aFaceNorm;
        }`
      );
    }
  };
  return mat;
}

// Общий DepthMaterial для теней (убирает self-shadow артефакты на фасках, всего 2 шейдера на всю игру)
export function getSharedBevelDepthMaterial(isCharacter = false) {
  const key = isCharacter ? 'char' : 'block';
  let dm = _bevelDepthMatCache.get(key);
  if (dm) return dm;

  const radiusUniform = isCharacter ? _uBevelCharRadius : _uBevelBlockRadius;
  dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  dm.customProgramCacheKey = () => 'debix_rbox_depth_v1';
  dm.onBeforeCompile = shader => {
    shader.uniforms.uBevelRadius = radiusUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBevelHalf;
        attribute vec3 aBevelDir;
        uniform float uBevelRadius;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${_GLSL_BEVEL_CALC}
        transformed = _bvPos;`
      );
  };
  _bevelDepthMatCache.set(key, dm);
  return dm;
}

const _uGasTime = { value: 0 };
const _uGasSunDir = { value: new THREE.Vector3(0.45, 0.78, 0.38).normalize() };
let _cachedFluffyGasGeo = null;

export function updateFluffyGasUniforms(timeSec = 0) {
  _uGasTime.value = timeSec || 0;
  const ss = S.worldSettings?.sunSettings;
  if (ss) {
    _uGasSunDir.value
      .set(Number(ss.x) || 45, Math.max(8, Number(ss.y) || 85), Number(ss.z) || 35)
      .normalize();
  }
}

export function getSharedFluffyGasBoxGeometry() {
  if (_cachedFluffyGasGeo) return _cachedFluffyGasGeo;
  _cachedFluffyGasGeo = createParametricRoundedBoxGeometry(1, 1, 1, 0);
  _cachedFluffyGasGeo.userData.isFluffyGasBox = true;
  return _cachedFluffyGasGeo;
}

// Пушистый газовый/облачный шейдер, строго сохраняющий прямоугольную форму блока
export function applyFluffyGasShader(mat, opts = {}) {
  if (!mat) return mat;
  const softCornerRatio = opts.softCornerRatio ?? 0.34;
  if (!mat.userData) mat.userData = {};
  mat.userData.hasFluffyGasShader = true;
  mat.transparent = true;
  mat.depthWrite = false;

  mat.customProgramCacheKey = () => 'debix_fluffy_rect_gas_v3';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uGasTime = _uGasTime;
    shader.uniforms.uGasSunDir = _uGasSunDir;
    shader.uniforms.uGasCornerRatio = { value: softCornerRatio };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBevelHalf;
        attribute vec3 aBevelDir;
        attribute vec3 aFaceNorm;
        uniform float uGasTime;
        uniform float uGasCornerRatio;
        varying vec3 vGasWorldPos;
        varying vec3 vGasWorldNorm;
        varying vec3 vGasLocalNorm;
        varying float vGasFluff;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        #ifdef USE_INSTANCING
          mat4 _gM = modelMatrix * instanceMatrix;
        #else
          mat4 _gM = modelMatrix;
        #endif
        vec3 _gScale = vec3(
          max(0.001, length(_gM[0].xyz)),
          max(0.001, length(_gM[1].xyz)),
          max(0.001, length(_gM[2].xyz))
        );
        float _gHas = step(0.0001, dot(aBevelHalf.xyz, aBevelHalf.xyz));
        vec3 _gHalfAbs = max(abs(aBevelHalf.xyz), vec3(0.0005));
        vec3 _gSign = vec3(
          aBevelHalf.x >= 0.0 ? 1.0 : -1.0,
          aBevelHalf.y >= 0.0 ? 1.0 : -1.0,
          aBevelHalf.z >= 0.0 ? 1.0 : -1.0
        );
        vec3 _gWorldSz = _gHalfAbs * 2.0 * _gScale;
        float _gMinDim = min(_gWorldSz.x, min(_gWorldSz.y, _gWorldSz.z));
        float _gR = clamp(_gMinDim * uGasCornerRatio, 0.0, _gMinDim * 0.45) * _gHas;
        vec3 _gRLoc = vec3(_gR) / _gScale;
        vec3 _gPos = mix(position, _gSign * (_gHalfAbs - _gRLoc) + aBevelDir * _gRLoc, _gHas);
        if (_gHas > 0.5) {
          objectNormal = _gR > 0.0002 ? normalize(aBevelDir * _gScale) : aFaceNorm;
        }
        vGasLocalNorm = _gHas > 0.5 ? aBevelDir : normal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 _gWp0 = _gM * vec4(_gPos, 1.0);
        // Очень мягкое живое «дыхание» поверхности без искажения прямоугольного силуэта
        float _gWob = sin(_gWp0.x * 0.55 + uGasTime * 0.55) * cos(_gWp0.z * 0.52 - uGasTime * 0.42) * cos(_gWp0.y * 0.7 + uGasTime * 0.3);
        float _gAmp = min(0.14, _gMinDim * 0.055);
        transformed = _gPos + (vGasLocalNorm * (_gWob * _gAmp)) / _gScale;
        vec4 _gWp = _gM * vec4(transformed, 1.0);
        vGasWorldPos = _gWp.xyz;
        vec3 _gWn = (_gM[0].xyz / _gScale.x) * objectNormal.x
                  + (_gM[1].xyz / _gScale.y) * objectNormal.y
                  + (_gM[2].xyz / _gScale.z) * objectNormal.z;
        vGasWorldNorm = length(_gWn) > 0.0001 ? normalize(_gWn) : vec3(0.0, 1.0, 0.0);
        vGasFluff = _gWob * 0.5 + 0.5;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uGasTime;
        uniform vec3 uGasSunDir;
        varying vec3 vGasWorldPos;
        varying vec3 vGasWorldNorm;
        varying float vGasFluff;

        float _gfHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float _gfNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(_gfHash(i + vec3(0,0,0)), _gfHash(i + vec3(1,0,0)), f.x),
                mix(_gfHash(i + vec3(0,1,0)), _gfHash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(_gfHash(i + vec3(0,0,1)), _gfHash(i + vec3(1,0,1)), f.x),
                mix(_gfHash(i + vec3(0,1,1)), _gfHash(i + vec3(1,1,1)), f.x), f.y), f.z
          );
        }`
      )
      .replace(
        '#include <map_fragment>',
        `// Пушистый газ/облако без текстуры пупырышков`
      )
      .replace(
        '#include <tonemapping_fragment>',
        `vec3 _gView = normalize(cameraPosition - vGasWorldPos);
        vec3 _gN = normalize(vGasWorldNorm);
        float _gNdotV = clamp(abs(dot(_gN, _gView)), 0.0, 1.0);
        // Процедурная пушистая облачная фактура на поверхности прямоугольного блока
        vec3 _gNp = vGasWorldPos * 0.28 + vec3(uGasTime * 0.08, 0.0, -uGasTime * 0.05);
        float _gFbm = _gfNoise(_gNp) * 0.62 + _gfNoise(_gNp * 2.15 + vec3(3.1, 1.7, 5.4)) * 0.38;
        float _gEdge = smoothstep(0.02, 0.42, _gNdotV + (_gFbm - 0.5) * 0.22);
        float _gUp = smoothstep(-0.75, 0.85, _gN.y);
        float _gSun = clamp(dot(_gN, uGasSunDir) * 0.5 + 0.5, 0.0, 1.0);
        float _gRim = pow(1.0 - _gNdotV, 2.2) * (0.28 + 0.72 * pow(max(dot(-_gView, uGasSunDir), 0.0), 2.5));

        vec3 _gBase = diffuseColor.rgb;
        vec3 _gLit = _gBase * mix(0.80, 1.12, _gUp * 0.62 + _gSun * 0.38);
        _gLit += _gBase * ((_gFbm - 0.35) * 0.22);
        _gLit += vec3(0.24, 0.24, 0.22) * _gRim;

        gl_FragColor.rgb = mix(gl_FragColor.rgb, _gLit, 0.78) + totalEmissiveRadiance * 0.6;
        gl_FragColor.a = clamp(diffuseColor.a * (0.28 + 0.74 * _gEdge) * (0.86 + 0.22 * _gFbm), 0.0, 0.94);
        if (gl_FragColor.a < 0.02) discard;
        #include <tonemapping_fragment>`
      );
  };
  return mat;
}

export function drawStudPatternOnCtx(g, bgHex, lineHex, style = 'square') {
  const w = g.canvas ? g.canvas.width : 128;
  const h = g.canvas ? g.canvas.height : 128;
  g.save();
  g.scale(w / 128, h / 128);
  g.clearRect(0, 0, 128, 128);
  g.fillStyle = bgHex;
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = lineHex;
  g.lineWidth = 3;
  g.strokeRect(2, 2, 124, 124);
  for (const [x, y] of [[32, 32], [96, 32], [32, 96], [96, 96]]) {
    if (style === 'round') {
      g.beginPath();
      g.arc(x, y, 16, 0, TAU);
      g.fillStyle = 'rgba(255,255,255,.16)';
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,.22)';
      g.lineWidth = 2.5;
      g.stroke();
    } else if (style === 'square') {
      g.fillStyle = 'rgba(255,255,255,.18)';
      g.fillRect(x - 15, y - 15, 30, 30);
      g.strokeStyle = 'rgba(0,0,0,.25)';
      g.lineWidth = 2.5;
      g.strokeRect(x - 15, y - 15, 30, 30);
    } else if (style === 'neonGrid') {
      g.strokeStyle = '#00f2fe';
      g.lineWidth = 2;
      g.strokeRect(x - 18, y - 18, 36, 36);
      g.beginPath();
      g.arc(x, y, 6, 0, TAU);
      g.fillStyle = '#00f2fe';
      g.fill();
    }
  }
  g.restore();
}

export function makeStudTex(bgHex, lineHex, style = 'square') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  drawStudPatternOnCtx(g, bgHex, lineHex, style);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.userData = { dataURL: c.toDataURL() };
  return t;
}

let _cachedCustomStudURL = null;
let _cachedCustomStudTex = null;
export const _placeholderBlockMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9 });

export function getBaseStudTexture(gold) {
  if (gold) return studGold;
  if (S.customDefaultStudDataURL) {
    if (_cachedCustomStudURL !== S.customDefaultStudDataURL || !_cachedCustomStudTex) {
      _cachedCustomStudURL = S.customDefaultStudDataURL;
      _cachedCustomStudTex = makeTexFromDataURL(S.customDefaultStudDataURL, true);
    }
    return _cachedCustomStudTex;
  }
  return studWhite;
}

// 6-гранный пропорциональный 3D-тайлинг в 1 Draw Call (без массива из 6 материалов и клонов текстур)
function applyBoxStudTilingShader(mat, w = 4, h = 4, d = 4, isCube = true) {
  const uniforms = {
    uBoxTileSize: {
      value: new THREE.Vector3(
        Math.max(0.5, Number(w) || 4),
        Math.max(0.5, Number(h) || 4),
        Math.max(0.5, Number(d) || 4)
      )
    },
    uBoxIsCube: { value: isCube ? 1.0 : 0.0 }
  };
  if (!mat.userData) mat.userData = {};
  mat.userData.boxTileUniforms = uniforms;
  mat.customProgramCacheKey = () => 'debix_box_stud_tiling_v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uBoxTileSize = uniforms.uBoxTileSize;
    shader.uniforms.uBoxIsCube = uniforms.uBoxIsCube;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uBoxTileSize;\nuniform float uBoxIsCube;'
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        #ifdef USE_UV
          vec2 _dbxRep = vec2(max(0.5, uBoxTileSize.x * 0.5), max(0.5, uBoxTileSize.z * 0.5));
          if (uBoxIsCube > 0.5) {
            vec3 _dbxN = abs(normal);
            if (_dbxN.x > 0.5) {
              _dbxRep = vec2(max(0.5, uBoxTileSize.z * 0.5), max(0.5, uBoxTileSize.y * 0.5));
            } else if (_dbxN.z > 0.5) {
              _dbxRep = vec2(max(0.5, uBoxTileSize.x * 0.5), max(0.5, uBoxTileSize.y * 0.5));
            }
          }
          vUv = ( uvTransform * vec3( uv * _dbxRep, 1.0 ) ).xy;
        #endif`
      );
  };
  return mat;
}

// Синхронизирует тайлинг текстуры на всех 6 сторонах куба через единый материал (1 Draw Call)
export function syncBoxMaterialTiling(mesh, w = 4, h = 4, d = 4) {
  if (!mesh || !mesh.material) return;
  const nw = Math.max(0.5, Number(w) || 1);
  const nh = Math.max(0.5, Number(h) || 1);
  const nd = Math.max(0.5, Number(d) || 1);
  const rx = Math.max(0.5, nw / 2);
  const ry = Math.max(0.5, nh / 2);
  const rz = Math.max(0.5, nd / 2);

  if (Array.isArray(mesh.material) && mesh.material.length === 6) {
    const pairs = [[rz, ry], [rz, ry], [rx, rz], [rx, rz], [rx, ry], [rx, ry]];
    for (let i = 0; i < 6; i++) {
      const m = mesh.material[i];
      if (m && m.map) m.map.repeat.set(pairs[i][0], pairs[i][1]);
    }
    return;
  }

  const singleMat = mesh.material;
  const tileU = singleMat?.userData?.boxTileUniforms;
  if (tileU) {
    tileU.uBoxTileSize.value.set(nw, nh, nd);
    tileU.uBoxIsCube.value = mesh.geometry && mesh.geometry.type === 'BoxGeometry' ? 1.0 : 0.0;
    return;
  }

  if (singleMat?.userData?.hasRoundedBoxShader) return;

  if (singleMat && singleMat.map && !singleMat.userData?.usesSharedStudTex) {
    singleMat.map.repeat.set(rx, rz);
  }
}

const _dataURLTexCache = new Map();

export function makeTexFromDataURL(dataURL, repeat = true, pixelArt = false) {
  const cacheKey = `${repeat ? 1 : 0}|${pixelArt ? 1 : 0}|${dataURL}`;
  const cached = _dataURLTexCache.get(cacheKey);
  if (cached) return cached;

  const defaultSize = pixelArt ? 16 : 128;
  const c = document.createElement('canvas');
  c.width = c.height = defaultSize;
  const g = c.getContext('2d');
  const t = new THREE.CanvasTexture(c);
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
  }
  if (pixelArt) {
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
  }
  t.userData = { dataURL };
  const img = new Image();
  img.onload = () => {
    const w = img.width || defaultSize;
    const h = img.height || defaultSize;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    g.clearRect(0, 0, w, h);
    g.imageSmoothingEnabled = !pixelArt;
    g.drawImage(img, 0, 0, w, h);
    t.needsUpdate = true;
  };
  img.src = dataURL;
  _dataURLTexCache.set(cacheKey, t);
  return t;
}

export const studWhite = makeStudTex('#f2f6ff', 'rgba(160,185,220,.4)');
export const studGold = makeStudTex('#ffd24c', 'rgba(180,120,0,.45)');

// Единая процедурная tangent-space карта нормалей для выпуклых лего-пупырышков (128×128, 0 лишних Draw Calls)
export function makeStudNormalTex(style = 'square') {
  const N = 128;
  const height = new Float32Array(N * N);

  for (let y = 0; y < N; y++) {
    const cy = y < 64 ? 32 : 96;
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const cx = x < 64 ? 32 : 96;

      // Лёгкая фаска-канавка по стыку плиток (2.5px от края)
      const edgeD = Math.min(x, N - 1 - x, y, N - 1 - y);
      const edgeT = Math.max(0, Math.min(1, edgeD / 3.2));
      let h = 0.14 + 0.21 * (edgeT * edgeT * (3 - 2 * edgeT));

      // Выпуклый пупырышек с плавным скосом стенок (совпадает с drawStudPatternOnCtx 30×30px)
      let sd;
      if (style === 'round') {
        sd = Math.hypot(x - cx, y - cy) - 16.0;
      } else {
        const qx = Math.abs(x - cx) - 12.5;
        const qy = Math.abs(y - cy) - 12.5;
        sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 3.0;
      }

      if (sd < 2.2) {
        const t = Math.max(0, Math.min(1, (2.2 - sd) / 4.6));
        const bevel = t * t * (3 - 2 * t);
        h = Math.max(h, 0.35 + bevel * 0.65);
      }

      height[row + x] = h;
    }
  }

  const c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(N, N);
  const d = img.data;
  const strength = 2.6;

  for (let y = 0; y < N; y++) {
    const ym = (y - 1 + N) & 127;
    const yp = (y + 1) & 127;
    const row = y * N;
    const rowU = ym * N;
    const rowD = yp * N;
    for (let x = 0; x < N; x++) {
      const xm = (x - 1 + N) & 127;
      const xp = (x + 1) & 127;

      const dX = (height[rowU + xp] + 2 * height[row + xp] + height[rowD + xp])
               - (height[rowU + xm] + 2 * height[row + xm] + height[rowD + xm]);
      // В CanvasTexture (flipY = true) ось +V направлена вверх (к меньшему y)
      const dV = (height[rowU + xm] + 2 * height[rowU + x] + height[rowU + xp])
               - (height[rowD + xm] + 2 * height[rowD + x] + height[rowD + xp]);

      let nx = -dX * strength;
      let ny = -dV * strength;
      let nz = 1.0;
      const invL = 1 / Math.hypot(nx, ny, nz);
      nx *= invL;
      ny *= invL;
      nz *= invL;

      const o = (row + x) * 4;
      d[o]     = Math.round((nx * 0.5 + 0.5) * 255);
      d[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      d[o + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export const studNormalMap = makeStudNormalTex('square');

export function getBaseStudNormalMap(gold = false) {
  if (gold) return studNormalMap;
  return S.customDefaultStudDataURL ? null : studNormalMap;
}

// Возвращает true, если поверхность блока покрыта растительностью/ворсом и должна быть матовой
export function isBlockFoliageMatte(box) {
  if (!box || !box.components?.foliage?.enabled || !box.foliageData) return false;
  const fd = box.foliageData;
  return Boolean(fd.coverSurface || (Array.isArray(fd.paintedStamps) && fd.paintedStamps.length > 0));
}

export function createBlockMaterial(
  colorHex,
  repX = 2,
  repZ = 2,
  gold = false,
  customTexDataURL = null,
  matterState = 'solid',
  isBoxShape = true,
  isMatte = false
) {
  const isLiquid = matterState === 'liquid';
  const isGas = matterState === 'gas';
  let t;
  if (isLiquid) {
    // Жидкости анимируют map.offset и используют отдельный Френель-шейдер отражения неба
    t = getBaseStudTexture(gold).clone();
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(Math.max(0.5, repX), Math.max(0.5, repZ));
    t.needsUpdate = true;
  } else {
    // Общая текстура без клонирования: тайлинг выполняется в вершинном шейдере (1 Draw Call на блок)
    t = getBaseStudTexture(gold);
  }

  const useStudNorm = !isLiquid && !isGas;
  const normTex = useStudNorm ? getBaseStudNormalMap(gold) : null;
  const normStr = isMatte ? 0.35 : 0.85;

  const mat = new THREE.MeshStandardMaterial({
    map: t,
    normalMap: normTex,
    normalScale: new THREE.Vector2(normStr, normStr),
    color: colorHex,
    emissive: 0x000000,
    emissiveIntensity: 0,
    roughness: isLiquid ? 0.15 : isGas ? 0.9 : (isMatte ? 0.98 : 0.45),
    metalness: isMatte ? 0.0 : (gold ? 0.45 : isLiquid ? 0.2 : 0.08),
    transparent: isLiquid || isGas,
    opacity: isLiquid ? 0.72 : isGas ? 0.78 : 1.0
  });
  mat.userData = {
    gold: Boolean(gold),
    customTexDataURL,
    isLiquidMat: isLiquid,
    usesSharedStudTex: !isLiquid,
    isGasMat: isGas
  };

  if (!isLiquid) {
    if (isGas && isBoxShape) {
      applyFluffyGasShader(mat);
    } else if (isBoxShape) {
      applyRoundedBoxShader(mat, { isCharacter: false, studTiling: true });
    } else {
      applyBoxStudTilingShader(mat, Math.max(1, repX * 2), 4, Math.max(1, repZ * 2), false);
    }
  }
  return mat;
}

/* ---------- Прозрачные шаблоны лиц (100% Alpha фон — видна голова под лицом) ---------- */
export function drawFacePresetOnCtx(g, _unusedBgHex = null, preset = 'classic') {
  const w = g.canvas.width;
  const h = g.canvas.height;
  g.clearRect(0, 0, w, h);
  g.save();
  g.scale(w / 128, h / 128);

  g.fillStyle = '#111111';
  g.strokeStyle = '#111111';
  g.lineCap = 'round';

  if (preset === 'classic') {
    g.beginPath();
    g.arc(44, 50, 8, 0, TAU);
    g.arc(84, 50, 8, 0, TAU);
    g.fill();
    g.lineWidth = 6;
    g.beginPath();
    g.arc(64, 62, 24, 0.18 * Math.PI, 0.82 * Math.PI);
    g.stroke();
  } else if (preset === 'cool') {
    g.fillStyle = '#111111';
    g.fillRect(22, 38, 38, 20);
    g.fillRect(68, 38, 38, 20);
    g.fillRect(58, 42, 12, 6);
    g.fillStyle = '#56f0ff';
    g.fillRect(26, 42, 12, 6);
    g.fillRect(72, 42, 12, 6);
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(46, 84);
    g.quadraticCurveTo(64, 96, 86, 78);
    g.stroke();
  } else if (preset === 'angry') {
    g.beginPath();
    g.arc(44, 54, 8, 0, TAU);
    g.arc(84, 54, 8, 0, TAU);
    g.fill();
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(28, 36);
    g.lineTo(54, 46);
    g.moveTo(100, 36);
    g.lineTo(74, 46);
    g.stroke();
    g.beginPath();
    g.arc(64, 94, 20, 1.15 * Math.PI, 1.85 * Math.PI);
    g.stroke();
  } else if (preset === 'angel') {
    g.fillStyle = '#ff9ff3';
    g.beginPath();
    g.arc(30, 66, 10, 0, TAU);
    g.arc(98, 66, 10, 0, TAU);
    g.fill();
    g.fillStyle = '#111111';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(44, 50, 10, Math.PI, TAU);
    g.stroke();
    g.beginPath();
    g.arc(84, 50, 10, Math.PI, TAU);
    g.stroke();
    g.beginPath();
    g.arc(64, 64, 20, 0.2 * Math.PI, 0.8 * Math.PI);
    g.stroke();
  }
  g.restore();
}

export function makeDefaultFaceDataURL() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  drawFacePresetOnCtx(c.getContext('2d'), null, 'classic');
  return c.toDataURL();
}
export const defaultFaceURL = makeDefaultFaceDataURL();

// Базовый материал части тела — всегда непрозрачный, чтобы объект был виден под прозрачным спрайтом
export function makePartMat(colorHex) {
  const m = new THREE.MeshLambertMaterial({
    color: colorHex,
    transparent: false
  });
  m.userData = { baseColor: colorHex };
  applyRoundedBoxShader(m, { isCharacter: true, studTiling: false });
  return m;
}

// Наложение 2D-спрайта с честной альфой ТОЛЬКО на переднюю сторону (+Z) любого меша (с учётом смещения пивота сустава)
const _frontSpriteGeoCache = new Map();

export function setMeshFrontSprite(mesh, texDataURL) {
  if (!mesh) return;
  const oldDecals = mesh.children.filter(c => c.userData && c.userData.isFrontSprite);
  for (const old of oldDecals) {
    mesh.remove(old);
    if (old.material) old.material.dispose();
  }
  mesh.userData.frontSpriteURL = texDataURL || null;
  if (!texDataURL) return;

  const params = (mesh.geometry && mesh.geometry.parameters) || {};
  const w = params.width || (params.radius ? params.radius * 1.4 : 1);
  const h = params.height || (params.radius ? params.radius * 1.4 : 1);
  const d = params.depth !== undefined ? params.depth : (params.radius ? params.radius * 2 : 1);
  const pivotOffsetY = (mesh.userData && mesh.userData.pivotOffsetY) || 0;

  const geoKey = `${w.toFixed(3)}|${h.toFixed(3)}`;
  let planeGeo = _frontSpriteGeoCache.get(geoKey);
  if (!planeGeo) {
    planeGeo = new THREE.PlaneGeometry(w, h);
    _frontSpriteGeoCache.set(geoKey, planeGeo);
  }
  const tex = makeTexFromDataURL(texDataURL, false, false);
  const mat = new THREE.MeshLambertMaterial({
    map: tex,
    color: 0xffffff,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  });

  const decal = new THREE.Mesh(planeGeo, mat);
  decal.position.set(0, pivotOffsetY, d * 0.5 + 0.0025);
  decal.castShadow = false;
  decal.receiveShadow = true;
  decal.userData = { isFrontSprite: true };
  if (mesh.userData.editorRef) {
    decal.userData.editorRef = mesh.userData.editorRef;
  }
  if (mesh.userData.cosmeticItem) {
    decal.userData.cosmeticItem = mesh.userData.cosmeticItem;
  }

  mesh.add(decal);
}

/* ---------- 16x16 Пиксельные Шаблоны Партиклов ---------- */
const particleTexCache = new Map();

export function drawParticlePreset16(g, preset = 'spark') {
  const w = g.canvas.width;
  const h = g.canvas.height;
  g.clearRect(0, 0, w, h);
  g.save();
  g.scale(w / 16, h / 16);

  const px = (x, y, col) => {
    g.fillStyle = col;
    g.fillRect(x, y, 1, 1);
  };

  if (preset === 'spark' || preset === 'star') {
    const c1 = preset === 'star' ? '#ffce3a' : '#56f0ff';
    const c2 = '#ffffff';
    for (let i = 2; i < 14; i++) {
      px(7, i, c1);
      px(8, i, c1);
      px(i, 7, c1);
      px(i, 8, c1);
    }
    for (let x = 5; x <= 10; x++) {
      for (let y = 5; y <= 10; y++) {
        if (Math.abs(x - 7.5) + Math.abs(y - 7.5) < 4) px(x, y, c2);
      }
    }
  } else if (preset === 'heart') {
    const rows = [
      '................',
      '..xxxx....xxxx..',
      '.xxxxxx..xxxxxx.',
      'xxxxxxxxxxxxxxxx',
      'xxxxxxxxxxxxxxxx',
      'xxxxxxxxxxxxxxxx',
      '.xxxxxxxxxxxxxx.',
      '..xxxxxxxxxxxx..',
      '...xxxxxxxxxx...',
      '....xxxxxxxx....',
      '.....xxxxxx.....',
      '......xxxx......',
      '.......xx.......',
      '................',
      '................',
      '................'
    ];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        if (rows[y][x] === 'x') {
          px(x, y, (x < 6 && y < 6) ? '#ff8a80' : '#ff2a55');
        }
      }
    }
  } else if (preset === 'fire') {
    for (let y = 1; y < 15; y++) {
      const t = (y - 1) / 14;
      const half = Math.max(1, Math.round(Math.sin(Math.pow(t, 0.72) * Math.PI) * 6.2));
      for (let x = 8 - half; x < 8 + half; x++) {
        const distC = Math.abs(x - 7.5) / Math.max(1, half);
        let col = '#ff3b14';
        if (y > 9 && distC < 0.55) col = '#fff7b2';
        else if (y > 6 && distC < 0.78) col = '#ffbe2e';
        else if (y > 3) col = '#ff6a00';
        px(x, y, col);
      }
    }
  } else if (preset === 'smoke') {
    for (let y = 2; y < 14; y++) {
      for (let x = 2; x < 14; x++) {
        const d = Math.hypot(x - 7.5, y - 7.5);
        if (d < 5.8) {
          px(x, y, d < 3.2 ? 'rgba(235,240,248,0.88)' : 'rgba(180,192,208,0.46)');
        }
      }
    }
  } else if (preset === 'circle') {
    for (let y = 2; y < 14; y++) {
      for (let x = 2; x < 14; x++) {
        const d = Math.hypot(x - 7.5, y - 7.5);
        if (d < 5.2) {
          px(x, y, d < 3.4 ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.55)');
        }
      }
    }
  } else if (preset === 'bubble') {
    // Глянцевый полупрозрачный пузырь яда с ярким ободком и бликом (тонируется цветом cfg.color)
    for (let y = 1; y < 15; y++) {
      for (let x = 1; x < 15; x++) {
        const d = Math.hypot(x - 7.5, y - 7.5);
        if (d >= 4.7 && d <= 6.4) {
          px(x, y, 'rgba(255,255,255,0.94)');
        } else if (d < 4.7) {
          px(x, y, 'rgba(255,255,255,0.34)');
        }
      }
    }
    px(5, 4, '#ffffff');
    px(6, 4, '#ffffff');
    px(4, 5, '#ffffff');
    px(5, 5, '#ffffff');
  } else if (preset === 'snow') {
    // Пиксельная снежинка
    for (let i = 2; i < 14; i++) {
      px(7, i, '#ffffff');
      px(8, i, '#ffffff');
      px(i, 7, '#ffffff');
      px(i, 8, '#ffffff');
    }
    for (let i = 3; i < 13; i++) {
      px(i, i, 'rgba(255,255,255,0.88)');
      px(i, 15 - i, 'rgba(255,255,255,0.88)');
    }
    // Ответвления на лучах
    for (const [bx, by] of [[6, 3], [9, 3], [6, 12], [9, 12], [3, 6], [3, 9], [12, 6], [12, 9]]) {
      px(bx, by, 'rgba(230,247,255,0.85)');
    }
  } else if (preset === 'frost_cloud') {
    // Мягкое объёмное облачко морозного пара («из морозилки»)
    const puffs = [[5.5, 8.5, 4.3], [10.2, 8.8, 4.1], [7.8, 6.2, 4.5], [7.6, 9.8, 3.9]];
    for (let y = 1; y < 15; y++) {
      for (let x = 1; x < 15; x++) {
        let maxCov = 0;
        for (let k = 0; k < puffs.length; k++) {
          const pf = puffs[k];
          const d = Math.hypot(x - pf[0], y - pf[1]);
          if (d < pf[2]) {
            const cov = 1 - d / pf[2];
            if (cov > maxCov) maxCov = cov;
          }
        }
        if (maxCov > 0.05) {
          const a = Math.min(0.76, maxCov * 0.95);
          px(x, y, `rgba(255,255,255,${a.toFixed(2)})`);
        }
      }
    }
  } else if (preset === 'hit') {
    for (let i = 2; i < 14; i++) {
      px(i, i, '#ff1e1e');
      px(i, 15 - i, '#ff1e1e');
      if (i > 4 && i < 11) {
        px(i, i - 1, '#ffffff');
        px(15 - i, i - 1, '#ff9e9e');
      }
    }
    px(3, 8, '#ffce3a');
    px(12, 7, '#ffce3a');
    px(7, 3, '#ffce3a');
    px(8, 12, '#ffce3a');
  }
  g.restore();
}

export function makeParticleTex(customDataURL = null, preset = 'spark') {
  const key = customDataURL || ('preset:' + preset);
  if (particleTexCache.has(key)) {
    return particleTexCache.get(key);
  }
  if (customDataURL) {
    const t = makeTexFromDataURL(customDataURL, false, true);
    particleTexCache.set(key, t);
    return t;
  }
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d');
  drawParticlePreset16(g, preset);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.userData = { dataURL: c.toDataURL() };
  particleTexCache.set(key, t);
  return t;
}

/* ---------- Оптическая система Гало (Световые ореолы / Light Halo Corona) ---------- */
let sharedHaloTexture = null;

export function getSharedHaloTexture() {
  if (sharedHaloTexture) return sharedHaloTexture;
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;
  const radius = size / 2;

  // Радиальный градиент: сверкающее ядро -> мягкая рассеянная корона -> гладкий сход в прозрачность
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  grad.addColorStop(0.00, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.08, 'rgba(255, 255, 255, 0.94)');
  grad.addColorStop(0.22, 'rgba(255, 255, 255, 0.68)');
  grad.addColorStop(0.42, 'rgba(255, 255, 255, 0.32)');
  grad.addColorStop(0.66, 'rgba(255, 255, 255, 0.11)');
  grad.addColorStop(0.86, 'rgba(255, 255, 255, 0.025)');
  grad.addColorStop(1.00, 'rgba(255, 255, 255, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Мягкий концентрированный центр для эффекта интенсивного источника света
  const centerGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 0.38);
  centerGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.6)');
  centerGrad.addColorStop(0.35, 'rgba(255, 255, 255, 0.22)');
  centerGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = centerGrad;
  ctx.fillRect(0, 0, size, size);

  sharedHaloTexture = new THREE.CanvasTexture(cv);
  sharedHaloTexture.generateMipmaps = true;
  sharedHaloTexture.minFilter = THREE.LinearMipmapLinearFilter;
  sharedHaloTexture.magFilter = THREE.LinearFilter;
  return sharedHaloTexture;
}

export function createHaloSprite(colorHex = '#ffffff', size = 3.0, opacity = 0.75) {
  const tex = getSharedHaloTexture();
  const mat = new THREE.SpriteMaterial({
    map: tex,
    color: new THREE.Color(colorHex || '#ffffff'),
    blending: THREE.AdditiveBlending,
    transparent: true,
    opacity: Math.max(0.05, Math.min(1.0, opacity)),
    depthWrite: false,
    depthTest: true
  });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(size, size, 1);
  spr.userData.isHaloSprite = true;
  spr.userData.noCollider = true;
  spr.raycast = () => {}; // Полное исключение из рэйкастинга мыши и оружия
  return spr;
}

// Утилита горизонтального отзеркаливания канваса (для принтов конечностей R6)
export function flipCanvasHorizontally(sourceCanvas) {
  if (!sourceCanvas) return null;
  const c = document.createElement('canvas');
  c.width = sourceCanvas.width;
  c.height = sourceCanvas.height;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(sourceCanvas, 0, 0);
  return c.toDataURL();
}

// Асинхронное отзеркаливание DataURL изображения
export function flipImageURLHorizontally(dataURL) {
  return new Promise((resolve) => {
    if (!dataURL) return resolve(null);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width || 128;
      c.height = img.height || 128;
      const ctx = c.getContext('2d');
      ctx.translate(c.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(img, 0, 0);
      resolve(c.toDataURL());
    };
    img.onerror = () => resolve(dataURL);
    img.src = dataURL;
  });
}

