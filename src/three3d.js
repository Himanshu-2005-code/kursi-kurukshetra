// 3D renderer (beta). The fight logic is unchanged: fighters still move on the
// same 2D stage coordinates and produce the same poses. This module turns each
// pose into a real 3D human skeleton, lit and shadowed, while the 2D canvas on
// top keeps drawing the HUD, projectiles, effects and speech bubbles.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { skeleton } from './rig.js';
import { StageRenderer, GROUND, W, H } from './stages.js';

const U = 1.8 / 240; // metres per stage pixel: a 240px fighter is 1.8 m tall
const FOV = 30;
const toX = (x) => (x - W / 2) * U;
const toY = (y) => (GROUND - y) * U;

let base = null; // the loaded glTF
export function loadModel(onProgress) {
  if (base) return Promise.resolve(base);
  const loader = new GLTFLoader();
  const fromFile = () => new Promise((res, rej) => {
    loader.load('assets/models/Xbot.glb', (g) => res(g),
      (e) => { if (e.total && onProgress) onProgress(e.loaded / e.total); }, rej);
  });
  // Hosts that don't serve .glb files get the same model packed in a script.
  const fromScript = async () => {
    const { GLB_BASE64 } = await import('../assets/models/xbot-glb.js');
    const bin = Uint8Array.from(atob(GLB_BASE64), (ch) => ch.charCodeAt(0));
    return new Promise((res, rej) => loader.parse(bin.buffer, '', res, rej));
  };
  return fromFile().catch(fromScript).then((g) => { base = g; return g; });
}

const bone = (root, n) => root.getObjectByName('mixamorig' + n) || root.getObjectByName('mixamorig:' + n);

// ---------- costume painting ----------
// Every vertex of the body is coloured by the body part it belongs to (the bone
// that moves it most), so one body model can wear any fighter's outfit.
function regionOf(name, look, y = 0, waist = 0) {
  const n = name.replace(/^mixamorig:?/, '');
  if (/Hips/.test(n) && !['kurta', 'saree'].includes(look.top.type)) return y > waist ? 'top' : 'bottom';
  if (/Hand|Thumb|Index|Middle|Ring|Pinky/.test(n)) return 'skin';
  if (/Head|Eye|Neck/.test(n)) return 'head';
  if (/Foot|Toe/.test(n)) return 'shoes';
  if (/ForeArm/.test(n)) return look.top.sleeves === 'short' ? 'skin' : 'sleeve';
  if (/Arm|Shoulder/.test(n)) return 'sleeve';
  if (/Spine/.test(n)) return 'top';
  if (/Hips/.test(n)) return ['kurta', 'saree'].includes(look.top.type) ? 'top' : 'bottom';
  if (/UpLeg/.test(n)) return look.top.type === 'kurta' ? 'kurtaHem' : 'bottom';
  if (/Leg/.test(n)) return 'bottom';
  return 'top';
}

function costume(model, look) {
  const C = (hex) => new THREE.Color(hex).convertSRGBToLinear();
  // Film tone mapping deepens dark cloth to black and pushes skin orange, so
  // lift very dark colours a little and calm the skin's saturation.
  const cloth = (hex) => { const c = new THREE.Color(hex); const hsl = {}; c.getHSL(hsl); c.setHSL(hsl.h, hsl.s * 0.9, Math.max(hsl.l, 0.16)); return c.convertSRGBToLinear(); };
  const skinC = (hex) => { const c = new THREE.Color(hex); const hsl = {}; c.getHSL(hsl); c.setHSL(hsl.h, hsl.s * 0.62, Math.min(0.72, hsl.l * 1.06)); return c.convertSRGBToLinear(); };
  const colors = {
    skin: skinC(look.skin),
    hair: C(look.hair.color),
    shoes: cloth(look.shoes),
    top: cloth(look.vest ? look.vest.color : look.top.color),
    sleeve: cloth(look.sleeve || look.top.color),
    bottom: cloth(look.bottom.color),
    kurtaHem: cloth(look.top.color),
  };
  const meshes = [];
  model.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
    const geo = o.geometry.clone();
    const pos = geo.attributes.position, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
    const bones = o.skeleton.bones;
    const hipsBone = bones.find((b) => /Hips$/.test(b.name));
    const waist = (hipsBone ? hipsBone.position.y : 100) + 6; // waistline, in the model's centimetres
    // head bounds, for hair placement
    let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const best = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      let bi = 0, bw = -1;
      for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; bi = si.getComponent(i, k); } }
      best[i] = bi;
      if (regionOf(bones[bi].name, look, 0, 1) === 'head') { const y = pos.getY(i), z = pos.getZ(i); minY = Math.min(minY, y); maxY = Math.max(maxY, y); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    }
    const hy = maxY - minY, zc = (minZ + maxZ) / 2;
    const bald = look.hair.style === 'baldSides';
    const col = new Float32Array(pos.count * 3);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      let r = regionOf(bones[best[i]].name, look, pos.getY(i), waist);
      if (r === 'head') {
        const y = (pos.getY(i) - minY) / hy, z = pos.getZ(i);
        const back = z < zc - (maxZ - minZ) * 0.05;
        const crown = y > (bald ? 2 : 0.78);
        const sides = y > 0.5 && back;
        r = (crown || sides) && y > 0.42 ? 'hair' : 'skin';
        if (bones[best[i]].name.includes('Neck')) r = 'skin';
      }
      tmp.copy(colors[r] || colors.top);
      if (o.name.includes('Joints') || o.material.name?.includes('Joints')) tmp.multiplyScalar(0.82);
      col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    o.geometry = geo;
    o.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.66, metalness: 0.0 });
    meshes.push(o);
  });
  return meshes;
}

// ---------- accessories ----------
function std(hex, rough = 0.6, metal = 0) { return new THREE.MeshStandardMaterial({ color: new THREE.Color(hex).convertSRGBToLinear(), roughness: rough, metalness: metal }); }

function attach(b, obj, worldScale) {
  obj.scale.multiplyScalar(1 / worldScale);
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
  b.add(obj);
  return obj;
}

function accessories(model, look, s) {
  const head = bone(model, 'Head'), neck = bone(model, 'Neck'), spine2 = bone(model, 'Spine2'), hips = bone(model, 'Hips');
  // positions below are in metres in the bone's frame (y up the bone, z forward)
  const g = (o, x, y, z) => { o.position.set(x / s, y / s, z / s); return o; };
  const hw = look.headwear;
  if (hw === 'hardhat') {
    const grp = new THREE.Group();
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.115, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), std('#f2b51c', 0.35));
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.012, 24), std('#e0a414', 0.4));
    brim.position.z = 0.02;
    grp.add(dome, brim);
    attach(head, g(grp, 0, 0.13, 0.01), s);
  } else if (hw === 'cowboy') {
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.2, 0.012, 28), std('#6b3f20', 0.8)));
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.11, 0.12, 20), std('#7a4a26', 0.8)); crown.position.y = 0.06; grp.add(crown);
    attach(head, g(grp, 0, 0.15, 0), s);
  } else if (hw === 'fedora') {
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.01, 28), std('#3f382f', 0.85)));
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.1, 20), std('#4a4238', 0.85)); crown.position.y = 0.05; grp.add(crown);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.111, 0.111, 0.02, 20), std('#1a1612')); band.position.y = 0.012; grp.add(band);
    attach(head, g(grp, 0, 0.16, 0), s);
  } else if (hw === 'policecap') {
    const grp = new THREE.Group();
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.105, 0.07, 24), std('#a8955e', 0.7)); grp.add(top);
    const peak = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.01, 0.08), std('#111', 0.3)); peak.position.set(0, -0.03, 0.11); grp.add(peak);
    const badge = new THREE.Mesh(new THREE.SphereGeometry(0.015, 10, 8), std('#d4af37', 0.25, 0.8)); badge.position.set(0, 0.0, 0.11); grp.add(badge);
    attach(head, g(grp, 0, 0.18, 0.005), s);
  } else if (hw === 'bandana') {
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.016, 8, 24), std(look.capColor || '#b3121b', 0.8));
    band.rotation.x = Math.PI / 2 - 0.15;
    attach(head, g(band, 0, 0.12, 0.005), s);
  }
  // face
  const skin = new THREE.Color(look.skin);
  const eyeL = bone(model, 'LeftEye'), eyeR = bone(model, 'RightEye');
  const white = std('#f2ece2', 0.25), iris = std(look.eyeColor || '#2a160c', 0.15);
  for (const e of [eyeL, eyeR]) {
    if (!e) continue;
    const grp = new THREE.Group();
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.0125, 14, 10), white);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.0062, 10, 8), iris); pupil.position.z = 0.0095;
    const lid = new THREE.Mesh(new THREE.SphereGeometry(0.0135, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.42), std('#' + skin.clone().multiplyScalar(0.9).getHexString(), 0.6)); lid.rotation.x = 0.35;
    grp.add(ball, pupil, lid);
    attach(e, g(grp, 0, 0, 0.026), s);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.0055, 0.008), std(look.hair.brow || look.hair.color, 0.9));
    brow.rotation.z = e === eyeL ? 0.12 : -0.12;
    attach(e, g(brow, 0, 0.024, 0.03), s);
  }
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.04, 10), std('#' + skin.clone().multiplyScalar(0.95).getHexString(), 0.55));
  nose.rotation.x = Math.PI / 2 - 0.35;
  attach(head, g(nose, 0, 0.035, 0.138), s);
  const lips = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.03, 4, 8), std('#' + skin.clone().multiplyScalar(0.72).getHexString(), 0.45));
  lips.rotation.z = Math.PI / 2;
  attach(head, g(lips, 0, -0.012, 0.122), s);
  const fh = look.hair.beard || look.hair.color;
  if (look.moustache) {
    const big = look.moustache === 'thick' ? 1.3 : look.moustache === 'handlebar' ? 1.15 : 0.8;
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.007 * big, 0.045 * big, 4, 8), std(fh, 0.9));
    m.rotation.z = Math.PI / 2;
    attach(head, g(m, 0, 0.002, 0.128), s);
  }
  if (look.beard === 'full' || look.beard === 'goatee') {
    const bd = new THREE.Mesh(new THREE.SphereGeometry(look.beard === 'full' ? 0.07 : 0.03, 16, 10, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.55), std(fh, 0.95));
    attach(head, g(bd, 0, -0.01, 0.07), s);
  }
  if (look.hair.style === 'bun') {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.05, 14, 10), std(look.hair.color, 0.7));
    attach(head, g(bun, 0, 0.12, -0.12), s);
  }
  if (look.bindi) {
    const bi = new THREE.Mesh(new THREE.CircleGeometry(0.006, 12), std('#c0141b', 0.4));
    attach(head, g(bi, 0, 0.1, 0.128), s);
  }
  if (look.glasses) {
    const dark = look.glasses === 'shades';
    const grp = new THREE.Group();
    const lensMat = new THREE.MeshStandardMaterial({ color: dark ? 0x0a0a0e : 0xddeeff, roughness: 0.05, metalness: 0.2, transparent: !dark, opacity: dark ? 1 : 0.25 });
    const frameMat = std(look.glasses === 'gold' ? '#c9a23a' : '#151515', 0.3, look.glasses === 'gold' ? 0.8 : 0);
    for (const sx of [-1, 1]) {
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.026, 20), lensMat); lens.position.set(sx * 0.034, 0, 0.002);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.003, 6, 20), frameMat); rim.position.set(sx * 0.034, 0, 0);
      grp.add(lens, rim);
    }
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.004, 0.004), frameMat); grp.add(bridge);
    attach(head, g(grp, 0, 0.064, 0.14), s);
  }
  if (look.garland) {
    const grp = new THREE.Group();
    const m1 = std('#ff8c1a', 0.7), m2 = std('#ffd23f', 0.7);
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * Math.PI * 2;
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), i % 3 ? m1 : m2);
      b.position.set(Math.sin(a) * 0.13, -Math.max(0, Math.cos(a)) * 0.18, Math.cos(a) * 0.1);
      grp.add(b);
    }
    attach(neck, g(grp, 0, -0.02, 0.02), s);
  }
  if (look.chain) {
    const ch = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.008, 6, 30), std('#e8c547', 0.2, 1));
    ch.rotation.x = Math.PI / 2 + 0.6;
    attach(neck, g(ch, 0, -0.06, 0.05), s);
  }
  // long garments: a kurta hem or a saree skirt hanging from the hips
  if (look.top.type === 'kurta' || look.bottom.type === 'saree') {
    const saree = look.bottom.type === 'saree';
    const len = saree ? 0.86 : 0.34;
    const prof = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const r = saree ? 0.15 + 0.03 * Math.sin(t * Math.PI) + 0.1 * t * t : 0.15 + 0.035 * Math.sin(t * 2.2) + 0.02 * t;
      prof.push(new THREE.Vector2(r, -t * len));
    }
    const skirt = new THREE.Mesh(new THREE.LatheGeometry(prof, 32), std(saree ? look.bottom.color : look.top.color, 0.85));
    skirt.material.side = THREE.DoubleSide;
    skirt.scale.set(1, 1, 0.78); // flatter front to back, like cloth on a body
    attach(hips, g(skirt, 0, 0.1, 0.01), s);
    skirt.userData.followLegs = true;
  }
}

// ---------- one 3D fighter ----------
class Fighter3D {
  constructor(scene, f) {
    this.f = f;
    this.outer = new THREE.Group(); // stage position, knockdown roll
    this.inner = new THREE.Group(); // facing
    this.outer.add(this.inner); scene.add(this.outer);
    const model = cloneSkinned(base.scene);
    this.model = model;
    this.meshes = costume(model, f.look);
    this.inner.add(model);
    model.updateMatrixWorld(true);
    this.b = {};
    for (const n of ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'HeadTop_End', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot']) this.b[n] = bone(model, n);
    this.fingers = { Left: [], Right: [] };
    for (const side of ['Left', 'Right']) for (const fg of ['Index', 'Middle', 'Ring', 'Pinky']) for (let j = 1; j <= 3; j++) { const fb = bone(model, side + 'Hand' + fg + j); if (fb) this.fingers[side].push([fb, j]); }
    this.rest = new Map();
    model.traverse((o) => { if (o.isBone) this.rest.set(o, o.quaternion.clone()); });
    // measure the model, then scale it to this fighter's height
    const v = new THREE.Vector3(), w = new THREE.Vector3();
    const top = this.b.HeadTop_End.getWorldPosition(v).y;
    const foot = this.b.LeftFoot.getWorldPosition(w).y;
    const target = 1.8 * (f.look.height || 1);
    const sc = target / (top - 0);
    model.scale.multiplyScalar(sc);
    model.updateMatrixWorld(true);
    const len = (a, b) => this.b[a].getWorldPosition(v).distanceTo(this.b[b].getWorldPosition(w));
    this.thigh = len('LeftUpLeg', 'LeftLeg'); this.shin = len('LeftLeg', 'LeftFoot');
    this.ankle = this.b.LeftFoot.getWorldPosition(v).y;
    this.hipsRestWorld = this.b.Hips.getWorldPosition(new THREE.Vector3()).clone();
    const s = new THREE.Vector3(); this.b.Head.getWorldScale(s);
    accessories(model, f.look, s.x);
    // build: wider body for heavier characters
    const build = f.look.build || 1;
    const wide = 1 + (build - 1) * 0.6;
    this.inner.scale.set(wide, 1, wide * (1 + (f.look.belly || 0) * 0.05));
    this.tmp = { v1: new THREE.Vector3(), v2: new THREE.Vector3(), q1: new THREE.Quaternion(), q2: new THREE.Quaternion(), q3: new THREE.Quaternion(), d: new THREE.Vector3() };
  }

  // Rotate `bone` so the direction from it to `child` points along `dir` (world).
  aim(bone, child, dir) {
    const { v1, v2, q1, q2, q3 } = this.tmp;
    bone.getWorldPosition(v1); child.getWorldPosition(v2);
    const cur = v2.sub(v1).normalize();
    q1.setFromUnitVectors(cur, dir);
    bone.getWorldQuaternion(q2);
    q1.multiply(q2);
    bone.parent.getWorldQuaternion(q3).invert();
    bone.quaternion.copy(q3.multiply(q1));
    bone.updateMatrixWorld(true);
  }

  update() {
    const f = this.f, pose = f.pose(), S = skeleton(pose, f.look), fc = f.facing;
    // outer: feet position, knockdown roll, lift
    this.outer.position.set(toX(f.x), toY(f.y) + (pose.lift || 0) * U, 0);
    this.outer.rotation.z = -(pose.rot || 0) * fc;
    this.inner.rotation.y = fc > 0 ? Math.PI / 2 - 0.6 : -Math.PI / 2 + 0.6; // a 3/4 turn toward the camera
    for (const [o, q] of this.rest) o.quaternion.copy(q);
    // curl fingers into fists (left hand fingers point +x, right hand -x; curl about local z)
    const fistFront = pose.fistF ?? 1, fistBack = pose.fistB ?? 1;
    for (const side of ['Left', 'Right']) {
      const amt = (side === (fc > 0 ? 'Right' : 'Left')) ? fistFront : fistBack;
      const sgn = side === 'Left' ? -1 : 1;
      for (const [fb, j] of this.fingers[side]) fb.rotateZ(sgn * amt * (j === 1 ? 1.35 : j === 2 ? 1.55 : 1.1));
    }
    this.model.updateMatrixWorld(true);
    // hips height from this model's own leg lengths at the pose's leg angles
    const lh = (t, s) => this.thigh * Math.cos(t) + this.shin * Math.cos(s);
    const hipH = pose.rot ? this.thigh * 0.35 : Math.max(lh(pose.thF, pose.shF), lh(pose.thB, pose.shB), 0.1);
    const hips = this.b.Hips;
    const want = this.tmp.v1.set(0, this.ankle + hipH, 0);
    this.outer.localToWorld(want);
    hips.parent.worldToLocal(want);
    hips.position.copy(want);
    this.model.updateMatrixWorld(true);
    // aim each limb along the 2D pose, in the stage plane
    const oq = this.outer.quaternion;
    const D = (a, b) => this.tmp.d.set((b[0] - a[0]) * fc, -(b[1] - a[1]), 0).normalize().applyQuaternion(oq);
    const front = fc > 0 ? 'Right' : 'Left', back = fc > 0 ? 'Left' : 'Right';
    this.aim(this.b.Spine, this.b.Neck, D(S.hip, S.neck).clone());
    this.aim(this.b.Neck, this.b.HeadTop_End, D(S.neck, S.headC).clone());
    this.aim(this.b[front + 'UpLeg'], this.b[front + 'Leg'], D(S.hipF, S.kneeF).clone());
    this.aim(this.b[front + 'Leg'], this.b[front + 'Foot'], D(S.kneeF, S.footF).clone());
    this.aim(this.b[back + 'UpLeg'], this.b[back + 'Leg'], D(S.hipB, S.kneeB).clone());
    this.aim(this.b[back + 'Leg'], this.b[back + 'Foot'], D(S.kneeB, S.footB).clone());
    this.aim(this.b[front + 'Arm'], this.b[front + 'ForeArm'], D(S.shF, S.elF).clone());
    this.aim(this.b[front + 'ForeArm'], this.b[front + 'Hand'], D(S.elF, S.hdF).clone());
    this.aim(this.b[back + 'Arm'], this.b[back + 'ForeArm'], D(S.shB, S.elB).clone());
    this.aim(this.b[back + 'ForeArm'], this.b[back + 'Hand'], D(S.elB, S.hdB).clone());
    // hit flash, invisibility (teleports), super glow
    const flash = Math.max(0, f.flash || 0);
    const glow = f.state === 'super' ? 0.25 + 0.15 * Math.sin(f.t * 0.4) : 0;
    for (const m of this.meshes) {
      const mat = m.material;
      if (flash > 0.01) mat.emissive.set(f.flashColor || '#ffffff').multiplyScalar(flash * 0.8);
      else if (glow) mat.emissive.set(f.char.color).multiplyScalar(glow);
      else mat.emissive.setRGB(0, 0, 0);
      const a = f.alpha ?? 1;
      mat.transparent = a < 1; mat.opacity = a;
    }
    this.outer.visible = (f.alpha ?? 1) > 0.05;
  }
}

// ---------- floors ----------
function floorTexture(id) {
  const c = document.createElement('canvas'); c.width = c.height = 1024;
  const g = c.getContext('2d');
  const noise = (n, a) => { for (let i = 0; i < n; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * a})`; g.fillRect(Math.random() * 1024, Math.random() * 1024, 2 + Math.random() * 3, 2 + Math.random() * 3); } };
  if (id === 'house') {
    g.fillStyle = '#3d2414'; g.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 32; i++) { g.fillStyle = i % 2 ? '#43281a' : '#382113'; g.fillRect(i * 32, 0, 31, 1024); }
    g.fillStyle = '#7d1b1b'; g.fillRect(352, 0, 320, 1024);
    g.fillStyle = '#d4a63c'; g.fillRect(360, 0, 8, 1024); g.fillRect(656, 0, 8, 1024);
    noise(4000, 0.12);
  } else if (id === 'rally') {
    g.fillStyle = '#5e4632'; g.fillRect(0, 0, 1024, 1024); noise(9000, 0.25);
    for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(255,240,210,${Math.random() * 0.08})`; g.fillRect(Math.random() * 1024, Math.random() * 1024, 4, 3); }
  } else if (id === 'gully') {
    g.fillStyle = '#4b4743'; g.fillRect(0, 0, 1024, 1024); noise(12000, 0.2);
    g.fillStyle = 'rgba(240,240,220,.55)'; for (let i = 0; i < 8; i++) g.fillRect(i * 140 + 20, 600, 80, 10);
    for (let i = 0; i < 6; i++) { const x = Math.random() * 1024, y = Math.random() * 1024, r = 30 + Math.random() * 40; g.fillStyle = '#1e1b19'; g.beginPath(); g.ellipse(x, y, r, r * 0.6, 0, 0, 7); g.fill(); g.fillStyle = 'rgba(120,160,190,.35)'; g.beginPath(); g.ellipse(x, y, r * 0.7, r * 0.35, 0, 0, 7); g.fill(); }
  } else {
    g.fillStyle = '#2c2832'; g.fillRect(0, 0, 1024, 1024); noise(5000, 0.15);
    ['#ff4f7a', '#ffcc33', '#4fc3ff'].forEach((col, i) => { g.fillStyle = col; const x = 300 + i * 200; g.fillRect(x - 20, 500, 40, 6); g.fillRect(x - 3, 480, 6, 46); });
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

const LIGHTS = {
  house: { key: 0xffe2b8, keyI: 3.0, fill: 0xb08a6a, sky: 0xfff0dd, ground: 0x5a3a20, fog: 0x2a1a0e, exp: 1.25 },
  rally: { key: 0xdfe6ff, keyI: 2.8, fill: 0x8a6aff, sky: 0xb0b8ff, ground: 0x3a2818, fog: 0x0e0a1c, exp: 1.25 },
  gully: { key: 0xffc890, keyI: 3.0, fill: 0x8aa0c8, sky: 0xffd2a8, ground: 0x4a4038, fog: 0x7a5a48, exp: 1.2 },
  filmset: { key: 0xfff4e0, keyI: 3.2, fill: 0x7080a0, sky: 0xe8e8f0, ground: 0x33303a, fog: 0x14121a, exp: 1.2 },
};

// ---------- the whole scene ----------
export class Scene3D {
  constructor(canvas, fight, renderScale) {
    this.fight = fight;
    // Phones get lighter settings: no multisample anti-aliasing and a smaller
    // shadow map, which is most of the 3D cost on mobile graphics chips.
    const phone = matchMedia('(pointer: coarse)').matches;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !phone, alpha: false, powerPreference: 'high-performance' });
    r.setPixelRatio(1);
    r.setSize(W * renderScale, H * renderScale, false);
    r.shadowMap.enabled = true; r.shadowMap.type = phone ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    const L = LIGHTS[fight.stageId] || LIGHTS.house;
    r.toneMappingExposure = L.exp;
    const sc = this.scene = new THREE.Scene();
    sc.fog = new THREE.Fog(L.fog, 14, 30);
    this.camera = new THREE.PerspectiveCamera(FOV, W / H, 0.1, 80);

    // lights
    this.hemi = new THREE.HemisphereLight(L.sky, L.ground, 1.3); sc.add(this.hemi);
    const key = this.key = new THREE.DirectionalLight(L.key, L.keyI);
    key.position.set(-3, 7, 6); key.castShadow = true;
    key.shadow.mapSize.set(phone ? 1024 : 2048, phone ? 1024 : 2048); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
    Object.assign(key.shadow.camera, { left: -7, right: 7, top: 5, bottom: -1, near: 1, far: 25 });
    sc.add(key);
    const rim = this.rim = new THREE.DirectionalLight(L.fill, 1.6); rim.position.set(4, 4, -6); sc.add(rim);
    const front = new THREE.DirectionalLight(0xfff2e0, 0.9); front.position.set(0, 2.5, 8); sc.add(front);
    this.baseI = { hemi: 1.3, key: L.keyI, rim: 1.6 };

    // floor
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(22, 16), new THREE.MeshStandardMaterial({ map: floorTexture(fight.stageId), roughness: fight.stageId === 'filmset' ? 0.45 : 0.85 }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(0, 0, 2); floor.receiveShadow = true;
    sc.add(floor);
    // backdrop: the stage's painted, animated scenery on a wall behind the fighters
    this.stage2d = new StageRenderer(fight.stageId);
    this.bgCanvas = document.createElement('canvas'); this.bgCanvas.width = W; this.bgCanvas.height = 470;
    this.bgCtx = this.bgCanvas.getContext('2d');
    this.bgTex = new THREE.CanvasTexture(this.bgCanvas); this.bgTex.colorSpace = THREE.SRGBColorSpace;
    const wallW = 18, wallH = wallW * 470 / W;
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(wallW, wallH), new THREE.MeshBasicMaterial({ map: this.bgTex, fog: false }));
    wall.position.set(0, wallH / 2 - 0.02, -6);
    sc.add(wall);

    this.fighters = fight.f.map((f) => new Fighter3D(sc, f));
    this.frame = 0;
  }

  render() {
    const f = this.fight;
    this.frame++;
    // backdrop animation (crowds, lights, the cow) at 30 fps
    if (this.frame % 2 === 0) {
      this.bgCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.stage2d.draw(this.bgCtx, 0, 0, f.excite);
      this.bgTex.needsUpdate = true;
    }
    for (const x of this.fighters) x.update();
    // camera: matches the 2D overlay's camera exactly on the fighters' plane
    const c = f.cam, sx = (Math.random() - 0.5) * f.shakeAmt, sy = (Math.random() - 0.5) * f.shakeAmt;
    const dist = (H * U / c.z) / 2 / Math.tan((FOV / 2) * Math.PI / 180);
    const cx = toX(c.x - sx), cy = toY(c.y - sy);
    this.camera.position.set(cx, cy, dist);
    this.camera.lookAt(cx, cy, 0);
    // supers darken the arena; noir supers drain the colour
    const dim = 1 - (f.dark || 0) * 0.85;
    this.hemi.intensity = this.baseI.hemi * dim; this.key.intensity = this.baseI.key * dim; this.rim.intensity = this.baseI.rim * (0.6 + 0.4 * dim);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.renderer.dispose();
    this.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.map?.dispose(); m.dispose(); }); });
  }
}
