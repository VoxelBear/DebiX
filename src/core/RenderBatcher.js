// src/core/RenderBatcher.js
import { S } from './State.js';
import { scene } from './SceneManager.js';
import {
  getBaseStudTexture,
  defaultFaceURL,
  makeTexFromDataURL,
  _placeholderBlockMat,
  createParametricRoundedBoxGeometry,
  applyRoundedBoxShader,
  getSharedBevelDepthMaterial,
  getSharedFluffyGasBoxGeometry,
  applyFluffyGasShader,
  getBaseStudNormalMap,
  isBlockFoliageMatte
} from './TextureFactory.js';
import { R6_PIVOTS } from './CharacterRig.js';

const MAX_R6_LIMBS = 1024;
const MAX_R6_FACES = 192;
const MAX_SOLID_BLOCKS = 1024;
const MAX_METAL_BLOCKS = 512;
const MAX_GAS_BLOCKS = 512;

const _whiteColor = new THREE.Color(0xffffff);
const _idQuat = new THREE.Quaternion();
const _tmpMat4 = new THREE.Matrix4();

// Локальные матрицы конечностей R6 относительно пивотов суставов (для единичного BoxGeometry 1x1x1)
const _LIMB_LOCAL_MATS = {
  legL:  new THREE.Matrix4().compose(new THREE.Vector3(0, R6_PIVOTS.legCenterOffset, 0),   _idQuat, new THREE.Vector3(0.46, 0.95, 0.46)),
  legR:  new THREE.Matrix4().compose(new THREE.Vector3(0, R6_PIVOTS.legCenterOffset, 0),   _idQuat, new THREE.Vector3(0.46, 0.95, 0.46)),
  torso: new THREE.Matrix4().compose(new THREE.Vector3(0, R6_PIVOTS.torsoCenterOffset, 0), _idQuat, new THREE.Vector3(0.98, 1.0,  0.48)),
  armL:  new THREE.Matrix4().compose(new THREE.Vector3(0, R6_PIVOTS.armCenterOffset, 0),   _idQuat, new THREE.Vector3(0.44, 0.96, 0.44)),
  armR:  new THREE.Matrix4().compose(new THREE.Vector3(0, R6_PIVOTS.armCenterOffset, 0),   _idQuat, new THREE.Vector3(0.44, 0.96, 0.44)),
  head:  new THREE.Matrix4().compose(new THREE.Vector3(0, R6_PIVOTS.headCenterOffset, 0),  _idQuat, new THREE.Vector3(0.68, 0.68, 0.68))
};
const _LIMB_KEYS = ['legL', 'legR', 'torso', 'armL', 'armR', 'head'];

let _inited = false;
let _unitBoxGeo = null;
let _facePlaneGeo = null;

let _r6LimbMesh = null;
let _r6FaceMesh = null;
let _solidBlockMesh = null;
let _metalBlockMesh = null;
let _smoothBlockMesh = null;
let _gasBlockMesh = null;
let _matteBlockMesh = null;
let _smoothMatteBlockMesh = null;

// Двойной буфер скрытых оригинальных материалов (гарантирует возврат visible=true без утечек)
let _prevHiddenMats = new Set();
let _currHiddenMats = new Set();
const _seenEntities = new Set();

function _applyInstancedBoxStudShader(mat) {
  mat.customProgramCacheKey = () => 'debix_instanced_box_stud_tiling_v1';
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <uv_vertex>',
      `#include <uv_vertex>
      #ifdef USE_UV
        #ifdef USE_INSTANCING
          vec3 _dbxSize = vec3(
            max(0.5, length(instanceMatrix[0].xyz)),
            max(0.5, length(instanceMatrix[1].xyz)),
            max(0.5, length(instanceMatrix[2].xyz))
          );
          vec2 _dbxRep = vec2(max(0.5, _dbxSize.x * 0.5), max(0.5, _dbxSize.z * 0.5));
          vec3 _dbxN = abs(normal);
          if (_dbxN.x > 0.5) {
            _dbxRep = vec2(max(0.5, _dbxSize.z * 0.5), max(0.5, _dbxSize.y * 0.5));
          } else if (_dbxN.z > 0.5) {
            _dbxRep = vec2(max(0.5, _dbxSize.x * 0.5), max(0.5, _dbxSize.y * 0.5));
          }
          vUv = ( uvTransform * vec3( uv * _dbxRep, 1.0 ) ).xy;
        #endif
      #endif`
    );
  };
  return mat;
}

function _createInstancedBatch(geo, mat, maxCount, castShadow, receiveShadow, useColor, isDynamic) {
  const im = new THREE.InstancedMesh(geo, mat, maxCount);
  im.castShadow = castShadow;
  im.receiveShadow = receiveShadow;
  im.frustumCulled = false;
  im.userData.noCollider = true;
  im.raycast = () => {};
  if (isDynamic && im.instanceMatrix.setUsage) {
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }
  // Выделяем буфер на полные maxCount*3 ДО обнуления im.count (в r128 setColorAt использует this.count)
  if (useColor) {
    im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(maxCount * 3), 3);
    im.setColorAt(0, _whiteColor);
    if (isDynamic && im.instanceColor.setUsage) {
      im.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
  }
  im.visible = false;
  im.count = 0;
  scene.add(im);
  return im;
}

function _ensureBatcherMeshes() {
  if (_inited) return;
  _inited = true;

  _unitBoxGeo = createParametricRoundedBoxGeometry(1, 1, 1, 0);
  _facePlaneGeo = new THREE.PlaneGeometry(0.68, 0.68);

  const r6Mat = applyRoundedBoxShader(new THREE.MeshLambertMaterial({ color: 0xffffff }), { isCharacter: true, studTiling: false });
  _r6LimbMesh = _createInstancedBatch(_unitBoxGeo, r6Mat, MAX_R6_LIMBS, true, true, true, true);
  _r6LimbMesh.customDepthMaterial = getSharedBevelDepthMaterial(true);

  const faceTex = makeTexFromDataURL(defaultFaceURL, false, false);
  const faceMat = new THREE.MeshLambertMaterial({
    map: faceTex,
    color: 0xffffff,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  });
  _r6FaceMesh = _createInstancedBatch(_facePlaneGeo, faceMat, MAX_R6_FACES, false, true, false, true);

  const solidMat = applyRoundedBoxShader(
    new THREE.MeshStandardMaterial({
      map: getBaseStudTexture(false),
      normalMap: getBaseStudNormalMap(false),
      normalScale: new THREE.Vector2(0.85, 0.85),
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.08
    }),
    { isCharacter: false, studTiling: true }
  );
  _solidBlockMesh = _createInstancedBatch(_unitBoxGeo, solidMat, MAX_SOLID_BLOCKS, true, true, true, true);
  _solidBlockMesh.customDepthMaterial = getSharedBevelDepthMaterial(false);

  const metalMat = applyRoundedBoxShader(
    new THREE.MeshStandardMaterial({
      map: getBaseStudTexture(true),
      normalMap: getBaseStudNormalMap(true),
      normalScale: new THREE.Vector2(0.85, 0.85),
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.45
    }),
    { isCharacter: false, studTiling: true }
  );
  _metalBlockMesh = _createInstancedBatch(_unitBoxGeo, metalMat, MAX_METAL_BLOCKS, true, true, true, true);
  _metalBlockMesh.customDepthMaterial = getSharedBevelDepthMaterial(false);

  const smoothMat = applyRoundedBoxShader(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.08
    }),
    { isCharacter: false, studTiling: false }
  );
  _smoothBlockMesh = _createInstancedBatch(_unitBoxGeo, smoothMat, MAX_SOLID_BLOCKS, true, true, true, true);
  _smoothBlockMesh.customDepthMaterial = getSharedBevelDepthMaterial(false);

  const matteMat = applyRoundedBoxShader(
    new THREE.MeshStandardMaterial({
      map: getBaseStudTexture(false),
      normalMap: getBaseStudNormalMap(false),
      normalScale: new THREE.Vector2(0.35, 0.35),
      color: 0xffffff,
      roughness: 0.98,
      metalness: 0.0
    }),
    { isCharacter: false, studTiling: true }
  );
  _matteBlockMesh = _createInstancedBatch(_unitBoxGeo, matteMat, MAX_SOLID_BLOCKS, true, true, true, true);
  _matteBlockMesh.customDepthMaterial = getSharedBevelDepthMaterial(false);

  const smoothMatteMat = applyRoundedBoxShader(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.98,
      metalness: 0.0
    }),
    { isCharacter: false, studTiling: false }
  );
  _smoothMatteBlockMesh = _createInstancedBatch(_unitBoxGeo, smoothMatteMat, MAX_SOLID_BLOCKS, true, true, true, true);
  _smoothMatteBlockMesh.customDepthMaterial = getSharedBevelDepthMaterial(false);

  const gasMat = applyFluffyGasShader(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 0.78
    })
  );
  _gasBlockMesh = _createInstancedBatch(getSharedFluffyGasBoxGeometry(), gasMat, MAX_GAS_BLOCKS, false, false, true, true);
}

// Записывает матрицу и цвет в InstancedMesh и возвращает true, если данные реально изменились
function _writeInstanceIfChanged(im, idx, mat4, color) {
  let dirtyMat = false;
  const mArr = im.instanceMatrix.array;
  const te = mat4.elements;
  const off = idx * 16;
  for (let k = 0; k < 16; k++) {
    if (mArr[off + k] !== te[k]) {
      mArr[off + k] = te[k];
      dirtyMat = true;
    }
  }
  let dirtyCol = false;
  if (color && im.instanceColor) {
    const cArr = im.instanceColor.array;
    const cOff = idx * 3;
    if (cArr[cOff] !== color.r || cArr[cOff + 1] !== color.g || cArr[cOff + 2] !== color.b) {
      cArr[cOff] = color.r;
      cArr[cOff + 1] = color.g;
      cArr[cOff + 2] = color.b;
      dirtyCol = true;
    }
  }
  return (dirtyMat ? 1 : 0) | (dirtyCol ? 2 : 0);
}

function _hideMaterialForBatch(mat) {
  if (!mat) return;
  if (mat.visible) mat.visible = false;
  _currHiddenMats.add(mat);
}

function _restoreUnusedMaterials() {
  _prevHiddenMats.forEach(mat => {
    if (!_currHiddenMats.has(mat)) {
      mat.visible = true;
    }
  });
  _prevHiddenMats.clear();
  const tmp = _prevHiddenMats;
  _prevHiddenMats = _currHiddenMats;
  _currHiddenMats = tmp;
}

export function resetRenderBatcher() {
  _currHiddenMats.clear();
  _prevHiddenMats.forEach(mat => { mat.visible = true; });
  _prevHiddenMats.clear();
  if (!_inited) return;
  _r6LimbMesh.visible = false;
  _r6LimbMesh.count = 0;
  _r6FaceMesh.visible = false;
  _r6FaceMesh.count = 0;
  _solidBlockMesh.visible = false;
  _solidBlockMesh.count = 0;
  _metalBlockMesh.visible = false;
  _metalBlockMesh.count = 0;
  _smoothBlockMesh.visible = false;
  _smoothBlockMesh.count = 0;
  _gasBlockMesh.visible = false;
  _gasBlockMesh.count = 0;
  _matteBlockMesh.visible = false;
  _matteBlockMesh.count = 0;
  _smoothMatteBlockMesh.visible = false;
  _smoothMatteBlockMesh.count = 0;
}

export function prewarmRenderBatcher() {
  _ensureBatcherMeshes();
  const list = [_r6LimbMesh, _r6FaceMesh, _solidBlockMesh, _metalBlockMesh, _smoothBlockMesh, _gasBlockMesh, _matteBlockMesh, _smoothMatteBlockMesh];
  for (let i = 0; i < list.length; i++) {
    list[i].setMatrixAt(0, _tmpMat4.identity());
    list[i].count = 1;
    list[i].instanceMatrix.needsUpdate = true;
    if (list[i].instanceColor) list[i].instanceColor.needsUpdate = true;
  }
  return list;
}

function _isBlockBatchable(b) {
  if (!b || !b.m || !b.m.visible || b.isDisabled || b._depletedDisabled) return false;
  if (b.shape !== 'box' || b.m.children.length > 0 || b.customTexDataURL) return false;
  if (b._isCarriedByPlayer) return false;
  if (b.haloSprite || (b.lightData && b.lightData.mode !== 'none')) return false;
  if (b.logicRuntime?.ghostOpen) return false;
  if (b._charred || b._seTintApplied) return false;
  const se = b.statusEffects;
  if (se && ((se.burn?.stacks || 0) > 0 || (se.freeze?.stacks || 0) > 0 || (se.poison?.stacks || 0) > 0)) {
    return false;
  }
  const c = b.components;
  if (c) {
    if (!c.geometry?.enabled || !c.visual?.enabled) return false;
    if (c.mediaScreen?.enabled || c.soundEmitter?.enabled) return false;
  }
  if (b.matterState !== 'solid' && b.matterState !== 'gas') return false;
  const isSmooth = b.matterState === 'solid' && b.surfaceType === 'smooth';
  if (!isSmooth && b.surfaceType !== 'studs' && b.surfaceType !== 'metal') return false;
  const mat = b.m.material;
  if (!mat || Array.isArray(mat) || mat === _placeholderBlockMat) return false;
  if (b.matterState === 'solid' && (mat.transparent || mat.opacity < 0.99)) return false;
  if (isSmooth && mat.map) return false;
  if (!isSmooth && !mat.userData?.usesSharedStudTex) return false;
  if (mat.emissive && mat.emissiveIntensity > 0.01) return false;
  return true;
}

export function updateRenderBatcher() {
  if (!_inited) _ensureBatcherMeshes();

  // В режиме Студии и меню все объекты рендерятся напрямую без батчинга
  if (S.state !== 'play') {
    if (_prevHiddenMats.size > 0 || _r6LimbMesh.visible || _solidBlockMesh.visible) {
      resetRenderBatcher();
    }
    return;
  }

  // Синхронизируем кастомную дефолтную текстуру пупырышков, если игрок поменял её в 2D Студии
  const baseTex = getBaseStudTexture(false);
  const baseNorm = getBaseStudNormalMap(false);
  if (_solidBlockMesh.material.map !== baseTex || _solidBlockMesh.material.normalMap !== baseNorm) {
    _solidBlockMesh.material.map = baseTex;
    _solidBlockMesh.material.normalMap = baseNorm;
    _solidBlockMesh.material.needsUpdate = true;
    _matteBlockMesh.material.map = baseTex;
    _matteBlockMesh.material.normalMap = baseNorm;
    _matteBlockMesh.material.needsUpdate = true;
  }

  _currHiddenMats.clear();
  _seenEntities.clear();

  // 1. Батчинг конечностей и дефолтных лиц R6-персонажей
  let limbCount = 0;
  let faceCount = 0;

  const processEntity = ent => {
    if (!ent || _seenEntities.has(ent)) return;
    _seenEntities.add(ent);
    if (ent.isDisabled || ent._deadCooldown > 0 || ent._permanentlyDead) return;
    const rig = ent.rig;
    if (!rig || !rig.g || !rig.g.visible) return;

    rig.g.updateMatrixWorld(true);

    for (let k = 0; k < 6; k++) {
      if (limbCount >= MAX_R6_LIMBS) break;
      const key = _LIMB_KEYS[k];
      const limb = rig[key];
      if (!limb || !limb.visible) continue;
      const mat = limb.material;
      if (!mat || Array.isArray(mat) || mat.map || mat.transparent || mat.opacity < 0.99) continue;
      if (mat.emissive && mat.emissiveIntensity > 0.01 && mat.emissive.getHex() !== 0) continue;

      _tmpMat4.multiplyMatrices(limb.matrixWorld, _LIMB_LOCAL_MATS[key]);
      _r6LimbMesh.setMatrixAt(limbCount, _tmpMat4);
      _r6LimbMesh.setColorAt(limbCount, mat.color);
      _hideMaterialForBatch(mat);
      limbCount++;
    }

    if (faceCount < MAX_R6_FACES && rig.head && rig.head.visible && rig.head.userData?.frontSpriteURL === defaultFaceURL) {
      const ch = rig.head.children;
      for (let i = 0; i < ch.length; i++) {
        const d = ch[i];
        if (d.userData?.isFrontSprite && d.visible && d.material && !Array.isArray(d.material)) {
          _r6FaceMesh.setMatrixAt(faceCount, d.matrixWorld);
          _hideMaterialForBatch(d.material);
          faceCount++;
          break;
        }
      }
    }
  };

  if (S.player) processEntity(S.player);
  if (S.archangelEnt) processEntity(S.archangelEnt);
  for (let i = 0; i < (S.queueLine || []).length; i++) processEntity(S.queueLine[i]);
  for (let i = 0; i < (S.customNPCs || []).length; i++) processEntity(S.customNPCs[i]);
  if (S.remotePlayers) {
    for (const rp of Object.values(S.remotePlayers)) processEntity(rp);
  }

  _r6LimbMesh.count = limbCount;
  _r6LimbMesh.visible = limbCount > 0;
  if (limbCount > 0) {
    _r6LimbMesh.instanceMatrix.needsUpdate = true;
    if (_r6LimbMesh.instanceColor) _r6LimbMesh.instanceColor.needsUpdate = true;
  }

  _r6FaceMesh.count = faceCount;
  _r6FaceMesh.visible = faceCount > 0;
  if (faceCount > 0) {
    _r6FaceMesh.instanceMatrix.needsUpdate = true;
  }

  // 2. Батчинг статических и динамических блоков (studs, smooth, metal, matte, smoothMatte, gas)
  let solidCount = 0, solidDirty = 0;
  let metalCount = 0, metalDirty = 0;
  let smoothCount = 0, smoothDirty = 0;
  let gasCount = 0, gasDirty = 0;
  let matteCount = 0, matteDirty = 0;
  let smoothMatteCount = 0, smoothMatteDirty = 0;

  const blocks = S.allBlocks || [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!_isBlockBatchable(b)) continue;

    b.m.updateMatrixWorld();
    const mat = b.m.material;

    if (b.matterState === 'gas') {
      if (gasCount < MAX_GAS_BLOCKS) {
        gasDirty |= _writeInstanceIfChanged(_gasBlockMesh, gasCount, b.m.matrixWorld, mat.color);
        _hideMaterialForBatch(mat);
        gasCount++;
      }
    } else if (isBlockFoliageMatte(b)) {
      if (b.surfaceType === 'smooth') {
        if (smoothMatteCount < MAX_SOLID_BLOCKS) {
          smoothMatteDirty |= _writeInstanceIfChanged(_smoothMatteBlockMesh, smoothMatteCount, b.m.matrixWorld, mat.color);
          _hideMaterialForBatch(mat);
          smoothMatteCount++;
        }
      } else if (matteCount < MAX_SOLID_BLOCKS) {
        matteDirty |= _writeInstanceIfChanged(_matteBlockMesh, matteCount, b.m.matrixWorld, mat.color);
        _hideMaterialForBatch(mat);
        matteCount++;
      }
    } else if (b.surfaceType === 'smooth') {
      if (smoothCount < MAX_SOLID_BLOCKS) {
        smoothDirty |= _writeInstanceIfChanged(_smoothBlockMesh, smoothCount, b.m.matrixWorld, mat.color);
        _hideMaterialForBatch(mat);
        smoothCount++;
      }
    } else if (b.surfaceType === 'metal') {
      if (metalCount < MAX_METAL_BLOCKS) {
        metalDirty |= _writeInstanceIfChanged(_metalBlockMesh, metalCount, b.m.matrixWorld, mat.color);
        _hideMaterialForBatch(mat);
        metalCount++;
      }
    } else {
      if (solidCount < MAX_SOLID_BLOCKS) {
        solidDirty |= _writeInstanceIfChanged(_solidBlockMesh, solidCount, b.m.matrixWorld, mat.color);
        _hideMaterialForBatch(mat);
        solidCount++;
      }
    }
  }

  if (_solidBlockMesh.count !== solidCount) solidDirty |= 3;
  _solidBlockMesh.count = solidCount;
  _solidBlockMesh.visible = solidCount > 0;
  if (solidCount > 0 && (solidDirty & 1)) _solidBlockMesh.instanceMatrix.needsUpdate = true;
  if (solidCount > 0 && (solidDirty & 2) && _solidBlockMesh.instanceColor) _solidBlockMesh.instanceColor.needsUpdate = true;

  if (_metalBlockMesh.count !== metalCount) metalDirty |= 3;
  _metalBlockMesh.count = metalCount;
  _metalBlockMesh.visible = metalCount > 0;
  if (metalCount > 0 && (metalDirty & 1)) _metalBlockMesh.instanceMatrix.needsUpdate = true;
  if (metalCount > 0 && (metalDirty & 2) && _metalBlockMesh.instanceColor) _metalBlockMesh.instanceColor.needsUpdate = true;

  if (_smoothBlockMesh.count !== smoothCount) smoothDirty |= 3;
  _smoothBlockMesh.count = smoothCount;
  _smoothBlockMesh.visible = smoothCount > 0;
  if (smoothCount > 0 && (smoothDirty & 1)) _smoothBlockMesh.instanceMatrix.needsUpdate = true;
  if (smoothCount > 0 && (smoothDirty & 2) && _smoothBlockMesh.instanceColor) _smoothBlockMesh.instanceColor.needsUpdate = true;

  if (_gasBlockMesh.count !== gasCount) gasDirty |= 3;
  _gasBlockMesh.count = gasCount;
  _gasBlockMesh.visible = gasCount > 0;
  if (gasCount > 0 && (gasDirty & 1)) _gasBlockMesh.instanceMatrix.needsUpdate = true;
  if (gasCount > 0 && (gasDirty & 2) && _gasBlockMesh.instanceColor) _gasBlockMesh.instanceColor.needsUpdate = true;

  if (_matteBlockMesh.count !== matteCount) matteDirty |= 3;
  _matteBlockMesh.count = matteCount;
  _matteBlockMesh.visible = matteCount > 0;
  if (matteCount > 0 && (matteDirty & 1)) _matteBlockMesh.instanceMatrix.needsUpdate = true;
  if (matteCount > 0 && (matteDirty & 2) && _matteBlockMesh.instanceColor) _matteBlockMesh.instanceColor.needsUpdate = true;

  if (_smoothMatteBlockMesh.count !== smoothMatteCount) smoothMatteDirty |= 3;
  _smoothMatteBlockMesh.count = smoothMatteCount;
  _smoothMatteBlockMesh.visible = smoothMatteCount > 0;
  if (smoothMatteCount > 0 && (smoothMatteDirty & 1)) _smoothMatteBlockMesh.instanceMatrix.needsUpdate = true;
  if (smoothMatteCount > 0 && (smoothMatteDirty & 2) && _smoothMatteBlockMesh.instanceColor) _smoothMatteBlockMesh.instanceColor.needsUpdate = true;

  _restoreUnusedMaterials();
}