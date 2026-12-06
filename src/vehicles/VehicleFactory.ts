import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { type VehicleConfig } from "./VehicleConfig";

export interface WheelMesh {
  group: THREE.Group;
  tire: THREE.Mesh;
}

export interface VehicleVisual {
  chassis: THREE.Group;
  wheels: WheelMesh[];
  brakeLights: THREE.Mesh[];
  /** The body's paint materials (primary + accent), exposed so a dynamic
   * reflection probe can be wired onto them for the player's car. */
  paintMaterials: THREE.MeshPhysicalMaterial[];
}

function paintMaterial(color: string) {
  return new THREE.MeshPhysicalMaterial({
    color,
    metalness: 0.5,
    roughness: 0.28,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.6,
  });
}

const carbon = new THREE.MeshStandardMaterial({
  color: 0x0c0d10,
  metalness: 0.2,
  roughness: 0.45,
});

const darkTrim = new THREE.MeshStandardMaterial({
  color: 0x111214,
  metalness: 0.6,
  roughness: 0.4,
});

const glass = new THREE.MeshPhysicalMaterial({
  color: 0x0b1620,
  metalness: 0,
  roughness: 0.05,
  transmission: 0.85,
  thickness: 0.05,
  transparent: true,
  opacity: 0.55,
});

const headlightMat = new THREE.MeshStandardMaterial({
  color: 0xfff6d8,
  emissive: 0xfff6d8,
  emissiveIntensity: 0.5,
  roughness: 0.3,
});

/** Front-facing headlight pair - open-wheelers skip this (real single-
 * seaters don't carry headlights); rally builds its own spotlight pair
 * since those sit higher/further apart for off-road visibility. */
function addHeadlights(g: THREE.Group, size: number, spacing: number, y: number, z: number) {
  for (const side of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.CylinderGeometry(size, size, 0.02, 12), headlightMat);
    hl.rotation.x = Math.PI / 2;
    hl.position.set(side * spacing, y, z);
    g.add(hl);
  }
}

/** A procedural multi-spoke alloy wheel: outer barrel ring + N radial
 * spokes + a hub cap, instead of the 6-sided cylinder (a visible hexagon)
 * the previous version used as a "rim". The spoke offset is baked into the
 * geometry (not the mesh position) so rotating each spoke mesh about its
 * local X axis - the wheel's spin axis - actually distributes it radially
 * around the hub instead of merely sliding it along the parent's Z axis. */
function buildRim(radius: number, width: number, mat: THREE.Material): THREE.Group {
  const rim = new THREE.Group();
  const barrelOuter = radius * 0.62;
  const barrelInner = radius * 0.5;
  const hubRadius = radius * 0.16;
  // Wider than the tire itself so the rim pokes out past the tire's own
  // flat end-caps instead of being hidden inside them.
  const depth = width * 1.06;

  const barrelGeo = new THREE.CylinderGeometry(barrelOuter, barrelOuter, depth, 28, 1, true);
  barrelGeo.rotateZ(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, mat);
  rim.add(barrel);

  // No solid face disc here on purpose: a ring spanning hub-to-barrel would
  // bury the spokes under a flat disc, leaving no open gaps between them -
  // the barrel + hub + spokes alone is what actually reads as a wheel.
  const hubGeo = new THREE.CylinderGeometry(hubRadius, hubRadius, depth * 1.02, 16);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, mat);
  rim.add(hub);

  const spokeCount = 5;
  const spokeLen = barrelInner - hubRadius;
  const spokeGeo = new THREE.BoxGeometry(depth * 0.62, radius * 0.1, spokeLen);
  spokeGeo.translate(0, 0, hubRadius + spokeLen / 2);
  for (let i = 0; i < spokeCount; i++) {
    const spoke = new THREE.Mesh(spokeGeo, mat);
    spoke.rotation.x = (i / spokeCount) * Math.PI * 2;
    rim.add(spoke);
  }

  rim.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = true;
  });
  return rim;
}

function makeWheel(radius: number, width: number): WheelMesh {
  const group = new THREE.Group();
  const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 32, 1, false);
  tireGeo.rotateZ(Math.PI / 2);
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.85, metalness: 0.05 });
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  group.add(tire);

  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd7d9dc, metalness: 0.9, roughness: 0.22 });
  group.add(buildRim(radius, width, rimMat));

  return { group, tire };
}

function box(
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0
): THREE.Mesh {
  const smallest = Math.min(w, h, d);
  const radius = Math.min(smallest * 0.18, smallest * 0.45, 0.05);
  const geo = new RoundedBoxGeometry(w, h, d, 3, Math.max(0.002, radius));
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** A silhouette point: [lengthPos, height, cornerRadius?]. lengthPos ranges
 * roughly -halfLength (rear) to +halfLength (front, +Z is forward); height
 * is measured up from the body's local ground/sill line. An omitted radius
 * falls back to the shell's default. */
type ProfilePt = [number, number, number?];

/** Traces a closed polygon through `points`, replacing every sharp vertex
 * with a short quadratic-bezier fillet - a cheap way to turn a hand-picked
 * silhouette polygon into a smooth continuous body line instead of the
 * sharp-cornered panels a plain Shape would give. */
function roundedPolygonShape(points: ProfilePt[], defaultRadius: number): THREE.Shape {
  const n = points.length;
  const shape = new THREE.Shape();
  const get = (i: number) => points[((i % n) + n) % n];
  for (let i = 0; i < n; i++) {
    const prev = get(i - 1);
    const cur = get(i);
    const next = get(i + 1);
    const toPrev = new THREE.Vector2(prev[0] - cur[0], prev[1] - cur[1]);
    const toNext = new THREE.Vector2(next[0] - cur[0], next[1] - cur[1]);
    const dPrev = toPrev.length();
    const dNext = toNext.length();
    const radius = cur[2] ?? defaultRadius;
    const r = Math.max(0.001, Math.min(radius, dPrev * 0.45, dNext * 0.45));
    const beforePt = new THREE.Vector2(cur[0], cur[1]).addScaledVector(toPrev.normalize(), r);
    const afterPt = new THREE.Vector2(cur[0], cur[1]).addScaledVector(toNext.normalize(), r);
    if (i === 0) shape.moveTo(beforePt.x, beforePt.y);
    else shape.lineTo(beforePt.x, beforePt.y);
    shape.quadraticCurveTo(cur[0], cur[1], afterPt.x, afterPt.y);
  }
  shape.closePath();
  return shape;
}

/** Scales the width (local X, post-rotation) of vertices toward the
 * centerline as they approach the nose or tail tip, so the body narrows in
 * plan view instead of staying a constant-width slab all the way to the
 * bumpers - the single biggest giveaway of a "boxy" procedural car. */
function applyLengthTaper(
  geo: THREE.BufferGeometry,
  halfLength: number,
  noseStart: number,
  noseAmt: number,
  tailStart: number,
  tailAmt: number
) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const zt = halfLength > 0 ? z / halfLength : 0;
    let scale = 1;
    if (zt > noseStart) {
      const k = Math.min(1, (zt - noseStart) / Math.max(0.001, 1 - noseStart));
      scale = 1 - noseAmt * k * k;
    } else if (zt < -tailStart) {
      const k = Math.min(1, (-zt - tailStart) / Math.max(0.001, 1 - tailStart));
      scale = 1 - tailAmt * k * k;
    }
    pos.setX(i, x * scale);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

interface TaperOptions {
  halfLength: number;
  noseStart: number;
  noseAmt: number;
  tailStart: number;
  tailAmt: number;
}

/** Builds one continuous body shell by extruding a rounded side-profile
 * silhouette across the car's width, instead of the disconnected stacked
 * boxes the previous version used - the panels now read as one modeled
 * surface rather than a pile of crates. */
function buildShell(
  profile: ProfilePt[],
  defaultRadius: number,
  width: number,
  mat: THREE.Material,
  taper?: TaperOptions
): THREE.Mesh {
  const shape = roundedPolygonShape(profile, defaultRadius);
  const bevel = Math.min(0.045, width * 0.1);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 8,
  });
  geo.translate(0, 0, -width / 2);
  geo.rotateY(-Math.PI / 2);
  if (taper) {
    applyLengthTaper(geo, taper.halfLength, taper.noseStart, taper.noseAmt, taper.tailStart, taper.tailAmt);
  } else {
    geo.computeVertexNormals();
  }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Builds a distinct silhouette per discipline. All shapes are procedural
 * (extruded profiles, boxes, cylinders, cones) so no external, licensed 3D
 * assets are used. */
function buildBody(config: VehicleConfig): {
  group: THREE.Group;
  brakeLights: THREE.Mesh[];
  paintMaterials: THREE.MeshPhysicalMaterial[];
} {
  const g = new THREE.Group();
  const paint = paintMaterial(config.livery.primary);
  const accent = paintMaterial(config.livery.secondary);
  const brakeLights: THREE.Mesh[] = [];
  const L = config.length;
  const W = config.width;
  const H = config.height;
  const hl = L / 2;

  switch (config.discipline) {
    case "openwheel": {
      const tubProfile: ProfilePt[] = [
        [-hl * 0.5, H * 0.12, 0.03],
        [-hl * 0.42, H * 0.3, 0.05],
        [-hl * 0.1, H * 0.34, 0.08],
        [hl * 0.3, H * 0.3, 0.08],
        [hl * 0.5, H * 0.14, 0.03],
        [hl * 0.46, H * 0.04, 0.02],
        [-hl * 0.46, H * 0.04, 0.02],
      ];
      const tub = buildShell(tubProfile, H * 0.06, W * 0.4, paint, {
        halfLength: hl,
        noseStart: 0.5,
        noseAmt: 0.55,
        tailStart: 0.6,
        tailAmt: 0.4,
      });
      g.add(tub);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(W * 0.16, L * 0.32, 8), paint);
      nose.rotation.x = Math.PI / 2;
      nose.position.set(0, H * 0.08, L * 0.42);
      nose.castShadow = true;
      g.add(nose);
      const cockpit = box(W * 0.24, H * 0.22, L * 0.18, carbon, 0, H * 0.42, -L * 0.02);
      g.add(cockpit);
      const halo = new THREE.Mesh(new THREE.TorusGeometry(W * 0.18, 0.02, 6, 12, Math.PI), darkTrim);
      halo.rotation.x = Math.PI / 2;
      halo.position.set(0, H * 0.58, -L * 0.02);
      g.add(halo);
      const frontWing = box(W * 0.95, 0.05, L * 0.12, accent, 0, H * 0.02, L * 0.5);
      g.add(frontWing);
      const rearWing = box(W * 0.85, 0.06, L * 0.1, accent, 0, H * 0.62, -L * 0.42);
      g.add(rearWing);
      const wingPylonL = box(0.04, H * 0.25, 0.04, darkTrim, -W * 0.3, H * 0.45, -L * 0.42);
      const wingPylonR = box(0.04, H * 0.25, 0.04, darkTrim, W * 0.3, H * 0.45, -L * 0.42);
      g.add(wingPylonL, wingPylonR);
      const sidepodL = box(W * 0.14, H * 0.28, L * 0.28, accent, -W * 0.32, H * 0.18, -L * 0.05);
      const sidepodR = box(W * 0.14, H * 0.28, L * 0.28, accent, W * 0.32, H * 0.18, -L * 0.05);
      g.add(sidepodL, sidepodR);
      break;
    }
    case "gt": {
      const profile: ProfilePt[] = [
        [-hl * 0.97, H * 0.08, 0.03],
        [-hl * 1.0, H * 0.24, 0.04],
        [-hl * 0.8, H * 0.46, 0.09],
        [-hl * 0.56, H * 0.52, 0.09],
        [-hl * 0.34, H * 0.68, 0.17],
        [hl * 0.04, H * 0.7, 0.17],
        [hl * 0.24, H * 0.46, 0.15],
        [hl * 0.56, H * 0.3, 0.09],
        [hl * 0.88, H * 0.22, 0.07],
        [hl * 1.0, H * 0.12, 0.04],
        [hl * 0.95, H * 0.04, 0.03],
        [-hl * 0.95, H * 0.04, 0.03],
      ];
      const shell = buildShell(profile, H * 0.08, W * 0.96, paint, {
        halfLength: hl,
        noseStart: 0.58,
        noseAmt: 0.3,
        tailStart: 0.65,
        tailAmt: 0.22,
      });
      g.add(shell);
      const wshield = box(W * 0.78, H * 0.3, 0.05, glass, 0, H * 0.68, L * 0.2);
      wshield.rotation.x = -0.35;
      g.add(wshield);
      const rearGlass = box(W * 0.78, H * 0.26, 0.05, glass, 0, H * 0.66, -L * 0.22);
      rearGlass.rotation.x = 0.35;
      g.add(rearGlass);
      addHeadlights(g, W * 0.07, W * 0.3, H * 0.26, L * 0.49);
      const splitter = box(W * 0.98, 0.04, L * 0.08, darkTrim, 0, H * 0.06, L * 0.46);
      g.add(splitter);
      const wingDeck = box(W * 0.9, 0.03, L * 0.16, darkTrim, 0, H * 0.78, -L * 0.42);
      const wingL = box(0.04, H * 0.18, 0.04, darkTrim, -W * 0.35, H * 0.68, -L * 0.42);
      const wingR = box(0.04, H * 0.18, 0.04, darkTrim, W * 0.35, H * 0.68, -L * 0.42);
      g.add(wingDeck, wingL, wingR);
      for (const side of [-1, 1]) {
        const bl = box(0.12, 0.08, 0.03, new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0x660000, emissiveIntensity: 0.6 }), side * W * 0.36, H * 0.56, -L * 0.48);
        g.add(bl);
        brakeLights.push(bl);
      }
      const stripe = box(W * 0.18, H * 0.03, L * 0.95, accent, 0, H * 0.82, 0);
      g.add(stripe);
      break;
    }
    case "rally": {
      const profile: ProfilePt[] = [
        [-hl * 0.92, H * 0.1, 0.04],
        [-hl * 0.95, H * 0.3, 0.06],
        [-hl * 0.78, H * 0.52, 0.08],
        [-hl * 0.5, H * 0.58, 0.07],
        [-hl * 0.3, H * 0.78, 0.14],
        [hl * 0.08, H * 0.8, 0.14],
        [hl * 0.26, H * 0.56, 0.12],
        [hl * 0.5, H * 0.42, 0.08],
        [hl * 0.8, H * 0.3, 0.06],
        [hl * 0.95, H * 0.16, 0.05],
        [hl * 0.9, H * 0.04, 0.03],
        [-hl * 0.9, H * 0.04, 0.03],
      ];
      const shell = buildShell(profile, H * 0.07, W * 0.94, paint, {
        halfLength: hl,
        noseStart: 0.62,
        noseAmt: 0.22,
        tailStart: 0.68,
        tailAmt: 0.18,
      });
      g.add(shell);
      const scoop = box(W * 0.18, H * 0.08, L * 0.16, darkTrim, 0, H * 0.94, L * 0.08);
      g.add(scoop);
      const wshield = box(W * 0.7, H * 0.22, 0.05, glass, 0, H * 0.72, L * 0.22);
      wshield.rotation.x = -0.3;
      g.add(wshield);
      const rearGlass = box(W * 0.68, H * 0.2, 0.05, glass, 0, H * 0.7, -L * 0.2);
      rearGlass.rotation.x = 0.3;
      g.add(rearGlass);
      const wingDeck = box(W * 0.7, 0.03, L * 0.12, accent, 0, H * 0.84, -L * 0.4);
      const wingPylonL = box(0.04, H * 0.14, 0.04, darkTrim, -W * 0.28, H * 0.76, -L * 0.4);
      const wingPylonR = box(0.04, H * 0.14, 0.04, darkTrim, W * 0.28, H * 0.76, -L * 0.4);
      g.add(wingDeck, wingPylonL, wingPylonR);
      const guardMat = darkTrim;
      const wheelbase = config.wheelbase;
      for (const s of [-1, 1]) {
        for (const zSign of [1, -1]) {
          const arch = box(0.06, H * 0.22, 0.5, guardMat, (s * W) / 2, H * 0.34, (zSign * wheelbase) / 2);
          g.add(arch);
        }
      }
      for (const side of [-1, 1]) {
        const bl = box(0.14, 0.1, 0.03, new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0x660000, emissiveIntensity: 0.6 }), side * W * 0.34, H * 0.5, -L * 0.44);
        g.add(bl);
        brakeLights.push(bl);
      }
      const spot1 = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 10), new THREE.MeshStandardMaterial({ color: 0xfff3c4, emissive: 0xfff3c4, emissiveIntensity: 0.4 }));
      spot1.rotation.x = Math.PI / 2;
      spot1.position.set(-W * 0.18, H * 0.36, L * 0.46);
      const spot2 = spot1.clone();
      spot2.position.x = W * 0.18;
      g.add(spot1, spot2);
      break;
    }
    case "prototype": {
      const profile: ProfilePt[] = [
        [-hl * 0.9, H * 0.06, 0.03],
        [-hl * 0.95, H * 0.2, 0.05],
        [-hl * 0.7, H * 0.4, 0.09],
        [-hl * 0.3, H * 0.46, 0.1],
        [-hl * 0.08, H * 0.56, 0.12],
        [hl * 0.1, H * 0.56, 0.12],
        [hl * 0.3, H * 0.4, 0.1],
        [hl * 0.65, H * 0.26, 0.08],
        [hl * 0.95, H * 0.14, 0.04],
        [hl * 0.98, H * 0.04, 0.02],
        [-hl * 0.95, H * 0.04, 0.02],
      ];
      const shell = buildShell(profile, H * 0.07, W * 0.56, paint, {
        halfLength: hl,
        noseStart: 0.5,
        noseAmt: 0.45,
        tailStart: 0.55,
        tailAmt: 0.3,
      });
      g.add(shell);
      addHeadlights(g, W * 0.05, W * 0.24, H * 0.18, L * 0.47);
      const canopy = box(W * 0.34, H * 0.22, L * 0.26, glass, 0, H * 0.5, L * 0.02);
      g.add(canopy);
      const fenderL = box(W * 0.2, H * 0.22, L * 0.9, accent, -W * 0.4, H * 0.24, 0);
      const fenderR = box(W * 0.2, H * 0.22, L * 0.9, accent, W * 0.4, H * 0.24, 0);
      g.add(fenderL, fenderR);
      const wingDeck = box(W * 0.92, 0.03, L * 0.14, darkTrim, 0, H * 0.7, -L * 0.44);
      const wingL = box(0.04, H * 0.2, 0.04, darkTrim, -W * 0.36, H * 0.6, -L * 0.44);
      const wingR = box(0.04, H * 0.2, 0.04, darkTrim, W * 0.36, H * 0.6, -L * 0.44);
      g.add(wingDeck, wingL, wingR);
      for (const side of [-1, 1]) {
        const bl = box(0.14, 0.06, 0.03, new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0x660000, emissiveIntensity: 0.6 }), side * W * 0.3, H * 0.42, -L * 0.46);
        g.add(bl);
        brakeLights.push(bl);
      }
      break;
    }
    case "stockcar": {
      const profile: ProfilePt[] = [
        [-hl * 0.95, H * 0.08, 0.04],
        [-hl * 0.98, H * 0.3, 0.06],
        [-hl * 0.78, H * 0.5, 0.08],
        [-hl * 0.5, H * 0.56, 0.07],
        [-hl * 0.28, H * 0.74, 0.12],
        [hl * 0.08, H * 0.76, 0.12],
        [hl * 0.26, H * 0.52, 0.1],
        [hl * 0.55, H * 0.36, 0.08],
        [hl * 0.85, H * 0.26, 0.06],
        [hl * 1.0, H * 0.14, 0.04],
        [hl * 0.96, H * 0.04, 0.03],
        [-hl * 0.96, H * 0.04, 0.03],
      ];
      const shell = buildShell(profile, H * 0.08, W * 0.98, paint, {
        halfLength: hl,
        noseStart: 0.6,
        noseAmt: 0.2,
        tailStart: 0.65,
        tailAmt: 0.15,
      });
      g.add(shell);
      const wshield = box(W * 0.72, H * 0.24, 0.05, glass, 0, H * 0.66, L * 0.2);
      wshield.rotation.x = -0.32;
      g.add(wshield);
      const rearGlass = box(W * 0.7, H * 0.22, 0.05, glass, 0, H * 0.64, -L * 0.2);
      rearGlass.rotation.x = 0.32;
      g.add(rearGlass);
      addHeadlights(g, W * 0.07, W * 0.32, H * 0.3, L * 0.49);
      const grille = box(W * 0.7, H * 0.14, 0.04, darkTrim, 0, H * 0.24, L * 0.46);
      g.add(grille);
      const wingDeck = box(W * 0.92, 0.04, L * 0.12, accent, 0, H * 0.72, -L * 0.42);
      const wingL = box(0.04, H * 0.14, 0.04, darkTrim, -W * 0.36, H * 0.65, -L * 0.42);
      const wingR = box(0.04, H * 0.14, 0.04, darkTrim, W * 0.36, H * 0.65, -L * 0.42);
      g.add(wingDeck, wingL, wingR);
      const numberPlate = box(W * 0.3, H * 0.2, 0.02, accent, -W * 0.28, H * 0.5, 0.02);
      numberPlate.rotation.y = Math.PI / 2;
      g.add(numberPlate);
      for (const side of [-1, 1]) {
        const bl = box(0.16, 0.08, 0.03, new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0x660000, emissiveIntensity: 0.6 }), side * W * 0.32, H * 0.42, -L * 0.47);
        g.add(bl);
        brakeLights.push(bl);
      }
      break;
    }
  }

  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return { group: g, brakeLights, paintMaterials: [paint, accent] };
}

export function buildVehicleVisual(config: VehicleConfig): VehicleVisual {
  const { group: chassis, brakeLights, paintMaterials } = buildBody(config);

  const wheels: WheelMesh[] = [];
  for (let i = 0; i < 4; i++) {
    const isFront = i < 2;
    const tire = isFront ? config.tireFront : config.tireRear;
    const wm = makeWheel(tire.radius, tire.width);
    wheels.push(wm);
  }

  return { chassis, wheels, brakeLights, paintMaterials };
}
