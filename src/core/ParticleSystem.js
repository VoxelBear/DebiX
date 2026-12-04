// src/core/ParticleSystem.js
import { S, TAU, clamp, rnd } from './State.js';
import { scene, camera } from './SceneManager.js';
import { makeParticleTex } from './TextureFactory.js';

const activeParticles = [];
const ragdollLimbs = [];
const MAX_PARTICLES = 800;
const _vPartEmitPos = new THREE.Vector3();
const _charredLimbMat = new THREE.MeshLambertMaterial({
  color: 0x141416,
  emissive: 0x220700
});
const _charredDebrisGeo = new THREE.BoxGeometry(1, 1, 1);

// Батчинг частиц по ключу текстуры: 1 Draw Call на тип текстуры вместо 1 на каждую частицу
const _psBatches = new Map();
const _psCamRight = new THREE.Vector3(1, 0, 0);
const _psCamUp = new THREE.Vector3(0, 1, 0);
const _psColorTmp = new THREE.Color();

const _PS_VERT_SHADER = `
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = uv;
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const _PS_FRAG_SHADER = `
uniform sampler2D uMap;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 tex = texture2D(uMap, vUv);
  vec4 outCol = tex * vColor;
  if (outCol.a < 0.015) discard;
  gl_FragColor = outCol;
}
`;

function _psGetOrCreateBatch(texKey, tex) {
  let batch = _psBatches.get(texKey);
  if (batch) {
    if (batch.mesh.parent !== scene) scene.add(batch.mesh);
    return batch;
  }

  const maxQuads = MAX_PARTICLES;
  const pos = new Float32Array(maxQuads * 4 * 3);
  const uv = new Float32Array(maxQuads * 4 * 2);
  const col = new Float32Array(maxQuads * 4 * 4);
  const indices = new Uint16Array(maxQuads * 6);

  for (let q = 0; q < maxQuads; q++) {
    const v = q * 4;
    const i = q * 6;
    const u = v * 2;
    uv[u] = 0;     uv[u + 1] = 0;
    uv[u + 2] = 1; uv[u + 3] = 0;
    uv[u + 4] = 1; uv[u + 5] = 1;
    uv[u + 6] = 0; uv[u + 7] = 1;

    indices[i] = v;
    indices[i + 1] = v + 1;
    indices[i + 2] = v + 2;
    indices[i + 3] = v;
    indices[i + 4] = v + 2;
    indices[i + 5] = v + 3;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  const colAttr = new THREE.BufferAttribute(col, 4);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  colAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aColor', colAttr);
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.setDrawRange(0, 0);

  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tex } },
    vertexShader: _PS_VERT_SHADER,
    fragmentShader: _PS_FRAG_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 6;
  mesh.visible = false;
  mesh.userData.noCollider = true;
  mesh.raycast = () => {};
  scene.add(mesh);

  batch = { mesh, geo, pos, col, posAttr, colAttr, count: 0 };
  _psBatches.set(texKey, batch);
  return batch;
}

export function prewarmParticleSystem() {
  const presets = ['spark', 'fire', 'smoke', 'bubble', 'snow', 'frost_cloud', 'circle'];
  const meshes = [];
  for (let i = 0; i < presets.length; i++) {
    const p = presets[i];
    const batch = _psGetOrCreateBatch('preset:' + p, makeParticleTex(null, p));
    meshes.push(batch.mesh);
  }
  return meshes;
}

export function createDefaultParticleData() {
  return {
    enabled: false,
    preset: 'spark',     // 'spark' | 'fire' | 'heart' | 'star' | 'smoke' | 'hit' | 'custom'
    texDataURL: null,
    color: '#ffffff',
    rate: 12,
    lifetime: 1.6,
    sizeStart: 0.45,
    sizeEnd: 0.08,
    speed: 3.2,
    dirX: 0,
    dirY: 1,
    dirZ: 0,
    spread: 0.65,
    gravity: -1.5,
    rotSpeed: 2.5,
    flicker: 0.0,
    fadeOut: true
  };
}

export function clearAllParticles() {
  activeParticles.length = 0;
  for (const batch of _psBatches.values()) {
    batch.count = 0;
    batch.geo.setDrawRange(0, 0);
    batch.mesh.visible = false;
  }

  for (const limb of ragdollLimbs) {
    scene.remove(limb.mesh);
  }
  ragdollLimbs.length = 0;
}

export function spawnSingleParticle(x, y, z, cfg) {
  const preset = cfg.preset || 'spark';
  const texKey = cfg.texDataURL || ('preset:' + preset);
  const tex = makeParticleTex(cfg.texDataURL, preset);
  const batch = _psGetOrCreateBatch(texKey, tex);

  const s0 = Math.max(0.02, Number(cfg.sizeStart) ?? 0.4);
  _psColorTmp.set(cfg.color || '#ffffff');

  let dx = Number(cfg.dirX) ?? 0;
  let dy = Number(cfg.dirY) ?? 1;
  let dz = Number(cfg.dirZ) ?? 0;
  const dLen = Math.hypot(dx, dy, dz) || 1;
  dx /= dLen;
  dy /= dLen;
  dz /= dLen;

  const spread = Number(cfg.spread) ?? 0.5;
  const spd = (Number(cfg.speed) ?? 3.0) * rnd(0.75, 1.25);

  const rx = dx + rnd(-spread, spread);
  const ry = dy + rnd(-spread, spread);
  const rz = dz + rnd(-spread, spread);
  const rLen = Math.hypot(rx, ry, rz) || 1;

  const rotSpd = (Number(cfg.rotSpeed) ?? 0) * (Math.random() < 0.5 ? -1 : 1);

  let p;
  if (activeParticles.length >= MAX_PARTICLES) {
    p = activeParticles.shift();
  } else {
    p = {};
  }

  p.batch = batch;
  p.x = x;
  p.y = y;
  p.z = z;
  p.vx = (rx / rLen) * spd;
  p.vy = (ry / rLen) * spd;
  p.vz = (rz / rLen) * spd;
  p.gravity = Number(cfg.gravity) ?? 0;
  p.rot = rnd(0, TAU);
  p.rotSpeed = rotSpd;
  p.age = 0;
  p.maxAge = Math.max(0.15, (Number(cfg.lifetime) ?? 1.5) * rnd(0.85, 1.15));
  p.sizeStart = s0;
  p.sizeEnd = Math.max(0, Number(cfg.sizeEnd) ?? 0.05);
  p.r = _psColorTmp.r;
  p.g = _psColorTmp.g;
  p.b = _psColorTmp.b;
  p.flicker = clamp(Number(cfg.flicker) ?? 0, 0, 1);
  p.fadeOut = cfg.fadeOut !== false;

  activeParticles.push(p);
}

export function emitParticleBurst(x, y, z, count = 12, customCfg = {}) {
  const cfg = Object.assign(createDefaultParticleData(), customCfg);
  for (let i = 0; i < count; i++) {
    spawnSingleParticle(
      x + rnd(-0.35, 0.35),
      y + rnd(-0.35, 0.35),
      z + rnd(-0.35, 0.35),
      cfg
    );
  }
}

export function spawnDamageParticles(target) {
  if (!target) return;
  emitParticleBurst(target.x, target.y + 1.45, target.z, 14, {
    preset: 'hit',
    color: '#ff3e3e',
    sizeStart: 0.42,
    sizeEnd: 0.08,
    speed: 4.8,
    dirX: 0,
    dirY: 1,
    dirZ: 0,
    spread: 1.35,
    gravity: -9.5,
    rotSpeed: 6.0,
    lifetime: 0.65,
    flicker: 0.25,
    fadeOut: true
  });
}

// Безопасное клонирование 3D-дерева конечности без копирования циклических ссылок в userData
function cloneVisualTreeSafe(srcObj, charred = false, ownedMats = null) {
  let copy;
  if (srcObj.isMesh) {
    let mat = srcObj.material;
    if (charred) {
      if (srcObj.userData?.isFrontSprite && mat && !Array.isArray(mat)) {
        const dm = mat.clone();
        if (dm.color) dm.color.setHex(0x28282c);
        mat = dm;
        if (ownedMats) ownedMats.push(dm);
      } else {
        mat = _charredLimbMat;
      }
    }
    copy = new THREE.Mesh(srcObj.geometry, mat);
    copy.castShadow = srcObj.castShadow;
    copy.receiveShadow = srcObj.receiveShadow;
  } else {
    copy = new THREE.Group();
  }
  copy.visible = srcObj.visible;
  copy.position.copy(srcObj.position);
  copy.quaternion.copy(srcObj.quaternion);
  copy.scale.copy(srcObj.scale);

  for (const child of srcObj.children) {
    if (!child.visible) continue;
    if (child.userData?.isGripMarker || child.userData?.isMuzzleMarker || child.userData?.isCharPickMesh || child.userData?.isHaloSprite) continue;
    copy.add(cloneVisualTreeSafe(child, charred, ownedMats));
  }
  return copy;
}

// Рассыпание персонажа/бота на 6 отдельных физических частей тела R6 с компенсацией суставных пивотов
export function spawnDeathShatter(ent, opts = null) {
  if (!ent || !ent.rig) return;
  const charred = Boolean(opts && opts.charred);

  // 1. Всплеск частиц разрушения в момент разваливания
  if (charred) {
    emitParticleBurst(ent.x, ent.y + 1.35, ent.z, 18, {
      preset: 'smoke',
      color: '#22252b',
      sizeStart: 0.55,
      sizeEnd: 1.45,
      speed: 2.8,
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      spread: 1.15,
      gravity: 1.9,
      rotSpeed: 1.5,
      lifetime: 1.35,
      fadeOut: true
    });
    emitParticleBurst(ent.x, ent.y + 1.3, ent.z, 16, {
      preset: 'fire',
      color: '#ffffff',
      sizeStart: 0.55,
      sizeEnd: 0.12,
      speed: 4.5,
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      spread: 1.25,
      gravity: 2.5,
      rotSpeed: 4.0,
      lifetime: 0.65,
      flicker: 0.25,
      fadeOut: true
    });
  } else {
    emitParticleBurst(ent.x, ent.y + 1.4, ent.z, 20, {
      preset: 'hit',
      color: '#ff3e3e',
      sizeStart: 0.55,
      sizeEnd: 0.1,
      speed: 6.5,
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      spread: 1.5,
      gravity: -12,
      rotSpeed: 8.0,
      lifetime: 0.95,
      flicker: 0.2,
      fadeOut: true
    });

    emitParticleBurst(ent.x, ent.y + 1.5, ent.z, 14, {
      preset: 'spark',
      color: '#ffce3a',
      sizeStart: 0.48,
      sizeEnd: 0.05,
      speed: 5.5,
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      spread: 1.4,
      gravity: -8,
      rotSpeed: 5.0,
      lifetime: 1.1,
      flicker: 0.35,
      fadeOut: true
    });
  }

  // 2. Безопасно клонируем 6 конечностей R6 с центрированием вокруг их геометрического центра масс
  const partKeys = ['head', 'torso', 'armL', 'armR', 'legL', 'legR'];
  const floorY = Math.max(-15, ent.y);
  const rigScale = ent.rig.g.scale.x || 1;

  ent.rig.g.updateMatrixWorld(true);

  for (const key of partKeys) {
    const srcPart = ent.rig[key];
    if (!srcPart) continue;

    const pivotOffsetY = (srcPart.userData && srcPart.userData.pivotOffsetY) || 0;
    const worldCenter = new THREE.Vector3(0, pivotOffsetY, 0).applyMatrix4(srcPart.matrixWorld);
    const worldQuat = new THREE.Quaternion();
    srcPart.getWorldQuaternion(worldQuat);

    const ownedMats = charred ? [] : null;
    const innerClone = cloneVisualTreeSafe(srcPart, charred, ownedMats);
    innerClone.position.set(0, -pivotOffsetY, 0);
    innerClone.rotation.set(0, 0, 0);
    innerClone.scale.set(1, 1, 1);

    const wrapper = new THREE.Group();
    wrapper.add(innerClone);
    wrapper.position.copy(worldCenter);
    wrapper.quaternion.copy(worldQuat);
    wrapper.scale.setScalar(rigScale);
    scene.add(wrapper);

    const outAngle = rnd(0, TAU);
    const outSpd = rnd(2.2, charred ? 5.2 : 6.8);
    ragdollLimbs.push({
      mesh: wrapper,
      vx: Math.cos(outAngle) * outSpd,
      vy: rnd(3.8, charred ? 7.2 : 9.2),
      vz: Math.sin(outAngle) * outSpd,
      rx: rnd(-9, 9),
      ry: rnd(-9, 9),
      rz: rnd(-9, 9),
      baseScale: rigScale,
      floorY: floorY + 0.28 * rigScale,
      age: 0,
      maxAge: charred ? 6.8 : 2.8,
      charred,
      smokeCd: rnd(0.05, 0.25),
      ownedMats
    });
  }
}

// Разлёт обугленных дымящихся осколков при сгорании блока или предмета
export function spawnCharredDebris(x, y, z, w = 1, h = 1, d = 1, count = 6) {
  const n = clamp(count, 2, 10);
  const baseSize = clamp(Math.min(w, h, d) * 0.28, 0.16, 0.55);
  const floorY = Math.max(-15, y - h * 0.5);
  for (let i = 0; i < n; i++) {
    const chunk = new THREE.Mesh(_charredDebrisGeo, _charredLimbMat);
    const sc = baseSize * rnd(0.75, 1.35);
    chunk.position.set(
      x + rnd(-w * 0.35, w * 0.35),
      y + rnd(-h * 0.25, h * 0.35),
      z + rnd(-d * 0.35, d * 0.35)
    );
    chunk.scale.set(sc * rnd(0.8, 1.3), sc * rnd(0.6, 1.1), sc * rnd(0.8, 1.3));
    chunk.rotation.set(rnd(0, TAU), rnd(0, TAU), rnd(0, TAU));
    chunk.castShadow = false;
    chunk.userData.noCollider = true;
    scene.add(chunk);

    const ang = rnd(0, TAU);
    const spd = rnd(1.8, 4.8);
    ragdollLimbs.push({
      mesh: chunk,
      vx: Math.cos(ang) * spd,
      vy: rnd(2.8, 6.4),
      vz: Math.sin(ang) * spd,
      rx: rnd(-8, 8),
      ry: rnd(-8, 8),
      rz: rnd(-8, 8),
      baseScale: sc,
      scaleVec: chunk.scale.clone(),
      floorY: floorY + sc * 0.45,
      age: 0,
      maxAge: rnd(5.2, 7.2),
      charred: true,
      smokeCd: rnd(0.08, 0.3)
    });
  }
}

function emitFromObjectGroup(group, dt) {
  if (!group || !group.visible) return;
  const ownerItem = group.userData?.itemData;
  if (
    ownerItem &&
    ownerItem.useType === 'torch' &&
    ownerItem.lightData &&
    !ownerItem.lightData.realLight &&
    !ownerItem.lightData.pseudoLight &&
    !ownerItem.lightData.enabled
  ) {
    return;
  }

  const partMeshes = group.userData?.partMeshes;
  if (Array.isArray(partMeshes)) {
    for (let i = 0; i < partMeshes.length; i++) {
      const pm = partMeshes[i];
      if (!pm || !pm.visible) continue;
      const pt = pm.userData?.effectPart || pm.userData?.itemPart || pm.userData?.cosmeticPart;
      const pd = pt && pt.particleData;
      if (pd && pd.enabled) {
        pm._pAccum = (pm._pAccum || 0) + dt * clamp(pd.rate || 10, 0.5, 100);
        while (pm._pAccum >= 1) {
          pm._pAccum -= 1;
          pm.getWorldPosition(_vPartEmitPos);
          const rx = (pt.sx || 0.3) * 0.25;
          const ry = (pt.sy || 0.3) * 0.25;
          const rz = (pt.sz || 0.3) * 0.25;
          spawnSingleParticle(
            _vPartEmitPos.x + rnd(-rx, rx),
            _vPartEmitPos.y + rnd(-ry, ry),
            _vPartEmitPos.z + rnd(-rz, rz),
            pd
          );
        }
      }
    }
  }

  // Эмиттер частиц всего предмета в целом (в разделе «Свойства предмета»)
  if (ownerItem && ownerItem.particleData && ownerItem.particleData.enabled) {
    const ipd = ownerItem.particleData;
    group._pAccum = (group._pAccum || 0) + dt * clamp(ipd.rate || 10, 0.5, 100);
    while (group._pAccum >= 1) {
      group._pAccum -= 1;
      group.getWorldPosition(_vPartEmitPos);
      spawnSingleParticle(
        _vPartEmitPos.x + rnd(-0.22, 0.22),
        _vPartEmitPos.y + rnd(-0.22, 0.22),
        _vPartEmitPos.z + rnd(-0.22, 0.22),
        ipd
      );
    }
  }
}

export function updateParticles(dt) {
  // 1. Спавн новых частиц из эмиттеров блоков
  for (const box of S.allBlocks) {
    if (box.isDisabled || box._depletedDisabled) continue;
    const pd = box.particleData;
    if (!pd || !pd.enabled) continue;

    box._pAccum = (box._pAccum || 0) + dt * clamp(pd.rate || 10, 0.5, 120);
    while (box._pAccum >= 1) {
      box._pAccum -= 1;
      const pos = box.m.position;
      const ox = rnd(-box.w * 0.4, box.w * 0.4);
      const oy = rnd(-box.h * 0.4, box.h * 0.4);
      const oz = rnd(-box.d * 0.4, box.d * 0.4);
      spawnSingleParticle(pos.x + ox, pos.y + oy, pos.z + oz, pd);
    }
  }

  // 1б. Спавн частиц из частей предметов, оружия, снарядов и аксессуаров/питомцев
  for (const wi of S.worldItems) {
    if (wi && !wi.isDisabled && wi.group) emitFromObjectGroup(wi.group, dt);
  }
  for (const prj of S.activeProjectiles || []) {
    if (prj && (prj.mesh || prj.m || prj.group)) emitFromObjectGroup(prj.mesh || prj.m || prj.group, dt);
  }

  const emitFromEntity = ent => {
    if (!ent || !ent.rig || ent.isDisabled || ent._deadCooldown > 0 || ent._permanentlyDead) return;
    if (ent.rig.heldItemMesh) emitFromObjectGroup(ent.rig.heldItemMesh, dt);
    if (ent.rig.carriedItemMesh) emitFromObjectGroup(ent.rig.carriedItemMesh, dt);
    if (Array.isArray(ent.rig.customCosMeshes)) {
      for (const cg of ent.rig.customCosMeshes) {
        emitFromObjectGroup(cg, dt);
      }
    }
  };

  if (S.player) emitFromEntity(S.player);
  for (const npc of S.customNPCs) emitFromEntity(npc);
  for (const q of S.queueLine) {
    if (!q.isP) emitFromEntity(q);
  }
  if (S.archangelEnt) emitFromEntity(S.archangelEnt);
  if (S.workbenchPreviewGroup) emitFromObjectGroup(S.workbenchPreviewGroup, dt);
  if (S.studioMannequinRig && Array.isArray(S.studioMannequinRig.customCosMeshes)) {
    for (const cg of S.studioMannequinRig.customCosMeshes) {
      emitFromObjectGroup(cg, dt);
    }
  }

  // 2. Обновление 2D-частиц в объединённых билборд-батчах (1 Draw Call на текстуру)
  for (const batch of _psBatches.values()) {
    batch.count = 0;
  }

  if (activeParticles.length > 0) {
    _psCamRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _psCamUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const crx = _psCamRight.x, cry = _psCamRight.y, crz = _psCamRight.z;
    const cux = _psCamUp.x, cuy = _psCamUp.y, cuz = _psCamUp.z;

    for (let i = activeParticles.length - 1; i >= 0; i--) {
      const p = activeParticles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        const last = activeParticles.pop();
        if (i < activeParticles.length) activeParticles[i] = last;
        continue;
      }

      const t = p.age / p.maxAge;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rot += p.rotSpeed * dt;

      const hs = (p.sizeStart + (p.sizeEnd - p.sizeStart) * t) * 0.5;
      if (hs <= 0.001) continue;

      let alpha = p.fadeOut ? 1.0 - t : 1.0;
      if (p.flicker > 0) {
        alpha *= 1.0 - p.flicker * (0.5 + 0.5 * Math.sin(p.age * 42 + i));
      }
      alpha = clamp(alpha, 0, 1);
      if (alpha < 0.015) continue;

      const batch = p.batch;
      if (!batch || batch.count >= MAX_PARTICLES) continue;

      const cs = Math.cos(p.rot) * hs;
      const sn = Math.sin(p.rot) * hs;
      const ax = crx * cs + cux * sn;
      const ay = cry * cs + cuy * sn;
      const az = crz * cs + cuz * sn;
      const bx = -crx * sn + cux * cs;
      const by = -cry * sn + cuy * cs;
      const bz = -crz * sn + cuz * cs;

      const px = p.x, py = p.y, pz = p.z;
      const p3 = batch.count * 12;
      const pos = batch.pos;
      pos[p3]      = px - ax - bx; pos[p3 + 1]  = py - ay - by; pos[p3 + 2]  = pz - az - bz;
      pos[p3 + 3]  = px + ax - bx; pos[p3 + 4]  = py + ay - by; pos[p3 + 5]  = pz + az - bz;
      pos[p3 + 6]  = px + ax + bx; pos[p3 + 7]  = py + ay + by; pos[p3 + 8]  = pz + az + bz;
      pos[p3 + 9]  = px - ax + bx; pos[p3 + 10] = py - ay + by; pos[p3 + 11] = pz - az + bz;

      const c4 = batch.count * 16;
      const col = batch.col;
      const r = p.r, g = p.g, b = p.b;
      col[c4]      = r; col[c4 + 1]  = g; col[c4 + 2]  = b; col[c4 + 3]  = alpha;
      col[c4 + 4]  = r; col[c4 + 5]  = g; col[c4 + 6]  = b; col[c4 + 7]  = alpha;
      col[c4 + 8]  = r; col[c4 + 9]  = g; col[c4 + 10] = b; col[c4 + 11] = alpha;
      col[c4 + 12] = r; col[c4 + 13] = g; col[c4 + 14] = b; col[c4 + 15] = alpha;

      batch.count++;
    }
  }

  for (const batch of _psBatches.values()) {
    if (batch.count > 0) {
      batch.geo.setDrawRange(0, batch.count * 6);
      batch.posAttr.needsUpdate = true;
      batch.colAttr.needsUpdate = true;
      batch.mesh.visible = true;
    } else if (batch.mesh.visible) {
      batch.geo.setDrawRange(0, 0);
      batch.mesh.visible = false;
    }
  }

  // 3. Физика разлетевшихся частей тела R6 и обугленных осколков (Ragdoll Shatter)
  const grav = S.worldSettings.gravity || 22;
  for (let i = ragdollLimbs.length - 1; i >= 0; i--) {
    const limb = ragdollLimbs[i];
    limb.age += dt;
    if (limb.age >= limb.maxAge) {
      scene.remove(limb.mesh);
      if (Array.isArray(limb.ownedMats)) {
        for (let m = 0; m < limb.ownedMats.length; m++) limb.ownedMats[m]?.dispose?.();
      }
      ragdollLimbs.splice(i, 1);
      continue;
    }

    limb.vy -= grav * dt;
    limb.mesh.position.x += limb.vx * dt;
    limb.mesh.position.y += limb.vy * dt;
    limb.mesh.position.z += limb.vz * dt;

    limb.mesh.rotation.x += limb.rx * dt;
    limb.mesh.rotation.y += limb.ry * dt;
    limb.mesh.rotation.z += limb.rz * dt;

    if (limb.mesh.position.y < limb.floorY && limb.vy < 0) {
      limb.mesh.position.y = limb.floorY;
      limb.vy = -limb.vy * 0.42;
      limb.vx *= 0.72;
      limb.vz *= 0.72;
      limb.rx *= 0.65;
      limb.ry *= 0.65;
      limb.rz *= 0.65;
    }

    // Дымление обугленных частей на протяжении их жизни
    if (limb.charred && limb.age < limb.maxAge - 0.8) {
      limb.smokeCd = (limb.smokeCd || 0) - dt;
      if (limb.smokeCd <= 0) {
        const lifeFrac = 1 - limb.age / limb.maxAge;
        limb.smokeCd = rnd(0.14, 0.34) / Math.max(0.35, lifeFrac);
        const pos = limb.mesh.position;
        spawnSingleParticle(pos.x + rnd(-0.14, 0.14), pos.y + 0.14, pos.z + rnd(-0.14, 0.14), {
          preset: 'smoke',
          color: Math.random() < 0.5 ? '#23262e' : '#3b4252',
          sizeStart: 0.24,
          sizeEnd: 0.78,
          speed: 0.95,
          dirX: 0,
          dirY: 1,
          dirZ: 0,
          spread: 0.35,
          gravity: 1.4,
          rotSpeed: 1.2,
          lifetime: 1.05,
          fadeOut: true
        });
        if (limb.age < 1.8 && Math.random() < 0.32) {
          spawnSingleParticle(pos.x, pos.y + 0.1, pos.z, {
            preset: 'spark',
            color: '#ff7b00',
            sizeStart: 0.16,
            sizeEnd: 0.03,
            speed: 1.6,
            dirX: 0,
            dirY: 1,
            dirZ: 0,
            spread: 0.65,
            gravity: 1.8,
            lifetime: 0.45,
            flicker: 0.3,
            fadeOut: true
          });
        }
      }
    }

    if (limb.age > limb.maxAge - 0.5) {
      const shrink = Math.max(0.01, (limb.maxAge - limb.age) / 0.5);
      if (limb.scaleVec) {
        limb.mesh.scale.copy(limb.scaleVec).multiplyScalar(shrink);
      } else {
        limb.mesh.scale.setScalar((limb.baseScale || 1) * shrink);
      }
    }
  }
}
