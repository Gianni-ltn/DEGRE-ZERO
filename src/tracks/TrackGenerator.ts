import * as THREE from "three";
import * as CANNON from "cannon-es";
import { PhysicsWorld, SURFACES, type SurfaceInfo } from "../physics/PhysicsWorld";
import { getSurfaceTextures, getFacadeTexture } from "../engine/Textures";

export type TrackStyle = "circuit" | "street" | "oval" | "rally";

export interface TrackDefinition {
  id: string;
  name: string;
  style: TrackStyle;
  visualGroup: THREE.Group;
  centerline: THREE.Vector3[]; // dense, closed loop, world space
  rightVectors: THREE.Vector3[]; // matches centerline, track-right unit vector
  width: number;
  lengthMeters: number;
  startPosition: THREE.Vector3;
  startHeading: number;
  surfaceName: SurfaceInfo["name"];
}

function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface StyleParams {
  numPoints: number;
  baseRadius: number;
  radiusVariance: number;
  elevationVariance: number;
  width: number;
  surface: SurfaceInfo["name"];
  maxBankDeg: number;
  treeDensity: number;
  buildingDensity: number;
  barrierStyle: "tire" | "armco" | "fence" | "wall";
}

const STYLE_PARAMS: Record<TrackStyle, StyleParams> = {
  circuit: {
    numPoints: 16,
    baseRadius: 190,
    radiusVariance: 0.38,
    elevationVariance: 4,
    width: 13,
    surface: "asphalt",
    maxBankDeg: 5,
    treeDensity: 0.5,
    buildingDensity: 0.05,
    barrierStyle: "tire",
  },
  street: {
    numPoints: 20,
    baseRadius: 140,
    radiusVariance: 0.14,
    elevationVariance: 1.2,
    width: 9.5,
    surface: "asphalt",
    maxBankDeg: 1,
    treeDensity: 0.05,
    buildingDensity: 0.85,
    barrierStyle: "wall",
  },
  oval: {
    numPoints: 2, // unused, oval built explicitly
    baseRadius: 180,
    radiusVariance: 0,
    elevationVariance: 0,
    width: 16,
    surface: "asphalt",
    maxBankDeg: 22,
    treeDensity: 0.1,
    buildingDensity: 0.1,
    barrierStyle: "fence",
  },
  rally: {
    numPoints: 22,
    baseRadius: 210,
    radiusVariance: 0.5,
    elevationVariance: 11,
    width: 7,
    surface: "gravel",
    maxBankDeg: 0,
    treeDensity: 0.95,
    buildingDensity: 0,
    barrierStyle: "armco",
  },
};

const NAMES: Record<TrackStyle, string[]> = {
  circuit: ["Circuit de Vireval", "Autodrome des Cimes", "Piste Solano", "Circuit Nordkall"],
  street: ["Grand Prix de Marloc", "Circuit Urbain d'Estoria", "Nightline Street Circuit"],
  oval: ["Highbanks Superspeedway", "Ironpoint Motor Speedway", "Coastal Tri-Oval"],
  rally: ["Étape de Brumeval", "Col des Ardennes Rally Stage", "Stage Ridgepine Forest"],
};

function smoothNoise(seed: number, x: number) {
  return (
    Math.sin(x * 1.3 + seed) * 0.5 +
    Math.sin(x * 2.7 + seed * 1.7) * 0.3 +
    Math.sin(x * 5.1 + seed * 0.4) * 0.2
  );
}

export class TrackGenerator {
  private world: PhysicsWorld;

  constructor(world: PhysicsWorld) {
    this.world = world;
  }

  generate(style: TrackStyle, seed = Math.floor(Math.random() * 100000)): TrackDefinition {
    const params = STYLE_PARAMS[style];
    const rng = mulberry32(seed);
    const group = new THREE.Group();

    const controlPoints =
      style === "oval"
        ? this.buildOvalControlPoints(params)
        : this.buildLoopControlPoints(params, rng, seed);

    const curve = new THREE.CatmullRomCurve3(controlPoints, true, "catmullrom", 0.5);
    const visualSamples = 480;
    const centerline = curve.getSpacedPoints(visualSamples);
    centerline.pop(); // duplicate of first point when closed

    const { rights, banks } = this.buildFrames(centerline, params, style);

    const roadGeo = this.buildRoadGeometry(centerline, rights, banks, params.width);
    const surface = SURFACES[params.surface];
    const roadTex = getSurfaceTextures(params.surface === "gravel" ? "gravel" : "asphalt");
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex.map,
      normalMap: roadTex.normalMap,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughnessMap: roadTex.roughnessMap,
      roughness: params.surface === "gravel" ? 1 : 0.9,
      metalness: 0.0,
      envMapIntensity: 0.3,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    roadMesh.castShadow = false;
    group.add(roadMesh);

    this.addCurbs(group, centerline, rights, banks, params);
    this.addRoadMarkings(group, centerline, rights, banks, params);
    this.addGround(group, params);
    this.addScenery(group, centerline, rights, params, rng);

    // -- Physics: collision mesh at lower resolution for performance --
    const physSamples = 160;
    const physCenter = curve.getSpacedPoints(physSamples);
    physCenter.pop();
    const { rights: physRights, banks: physBanks } = this.buildFrames(physCenter, params, style);
    this.buildRoadCollider(physCenter, physRights, physBanks, params.width, surface);
    this.buildGroundCollider(style, params);

    const startPosition = centerline[0].clone();
    const dir = centerline[1].clone().sub(centerline[0]).normalize();
    const startHeading = Math.atan2(dir.x, dir.z);

    let length = 0;
    for (let i = 0; i < centerline.length; i++) {
      length += centerline[i].distanceTo(centerline[(i + 1) % centerline.length]);
    }

    const names = NAMES[style];
    const name = names[Math.floor(rng() * names.length)];

    return {
      id: `${style}-${seed}`,
      name,
      style,
      visualGroup: group,
      centerline,
      rightVectors: rights,
      width: params.width,
      lengthMeters: length,
      startPosition: startPosition.add(new THREE.Vector3(0, 0.05, 0)),
      startHeading,
      surfaceName: params.surface,
    };
  }

  private buildLoopControlPoints(params: StyleParams, rng: () => number, seed: number) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < params.numPoints; i++) {
      const angle = (i / params.numPoints) * Math.PI * 2;
      const jitter = (rng() - 0.5) * params.radiusVariance;
      const radius = params.baseRadius * (1 + jitter);
      // Phase step kept small so even the highest-frequency term in
      // smoothNoise (coefficient 5.1) stays under a quarter-turn between
      // adjacent control points - at the old 0.9 step it could swing
      // through more than half a cycle control-point to control-point,
      // producing a steep enough local grade change for the Catmull-Rom
      // spline to overshoot into a ramp that launched cars into a rollover.
      const elevation =
        smoothNoise(seed * 0.01, i * 0.25) * params.elevationVariance;
      pts.push(
        new THREE.Vector3(Math.cos(angle) * radius, elevation, Math.sin(angle) * radius)
      );
    }
    return pts;
  }

  private buildOvalControlPoints(params: StyleParams) {
    // Stadium shape: two straights joined by two semicircular ends.
    const r = params.baseRadius * 0.45;
    const straight = params.baseRadius * 1.15;
    const pts: THREE.Vector3[] = [];
    const half = straight / 2;
    pts.push(new THREE.Vector3(-half, 0, -r));
    pts.push(new THREE.Vector3(half, 0, -r));
    const turns = 8;
    // Right-hand turn: semicircle centered at (half, 0, 0), sweeping from
    // (half, 0, -r) outward through (half + r, 0, 0) to (half, 0, r).
    for (let i = 1; i <= turns; i++) {
      const a = (Math.PI * i) / (turns + 1) - Math.PI / 2;
      pts.push(new THREE.Vector3(half + Math.cos(a) * r, 0, Math.sin(a) * r));
    }
    pts.push(new THREE.Vector3(half, 0, r));
    pts.push(new THREE.Vector3(-half, 0, r));
    // Left-hand turn: mirrored semicircle centered at (-half, 0, 0), sweeping
    // from (-half, 0, r) outward through (-half - r, 0, 0) to (-half, 0, -r).
    for (let i = 1; i <= turns; i++) {
      const a = (Math.PI * i) / (turns + 1) - Math.PI / 2;
      pts.push(new THREE.Vector3(-half - Math.cos(a) * r, 0, -Math.sin(a) * r));
    }
    return pts;
  }

  private buildFrames(centerline: THREE.Vector3[], params: StyleParams, style: TrackStyle) {
    const n = centerline.length;
    const rights: THREE.Vector3[] = [];
    const curvatures: number[] = [];
    const worldUp = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < n; i++) {
      const prev = centerline[(i - 1 + n) % n];
      const next = centerline[(i + 1) % n];
      const tangent = next.clone().sub(prev).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, worldUp).normalize();
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      rights.push(right);

      const t0 = centerline[i].clone().sub(prev).normalize();
      const t1 = next.clone().sub(centerline[i]).normalize();
      const cross = new THREE.Vector3().crossVectors(t0, t1);
      curvatures.push(cross.y);
    }

    // Smooth curvature for gentle banking transitions.
    const smoothed = curvatures.map((_, i) => {
      let sum = 0;
      let count = 0;
      for (let k = -3; k <= 3; k++) {
        sum += curvatures[(i + k + n) % n];
        count++;
      }
      return sum / count;
    });

    let banks: number[];
    if (style === "oval") {
      const maxBank = (params.maxBankDeg * Math.PI) / 180;
      banks = smoothed.map((c) => {
        const t = THREE.MathUtils.clamp(Math.abs(c) * 40, 0, 1);
        return Math.sign(c) * t * maxBank;
      });
    } else {
      const maxBank = (params.maxBankDeg * Math.PI) / 180;
      banks = smoothed.map((c) => THREE.MathUtils.clamp(c * 25, -1, 1) * maxBank);
    }

    return { rights, banks };
  }

  private buildRoadGeometry(
    centerline: THREE.Vector3[],
    rights: THREE.Vector3[],
    banks: number[],
    width: number
  ) {
    const n = centerline.length;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    // World-space texel density: one texture tile every ~4m along the
    // centerline and every ~4m across the road, so tiling scale stays
    // consistent regardless of sample density or track width.
    const tileSize = 4;
    const uRepeat = Math.max(1, width / tileSize);
    let arcLength = 0;

    for (let i = 0; i < n; i++) {
      const c = centerline[i];
      const right = rights[i].clone();
      const bank = banks[i];
      const up = new THREE.Vector3(0, 1, 0).applyAxisAngle(right, bank);
      const halfW = width / 2;
      const left = c.clone().addScaledVector(right, -halfW).addScaledVector(up, 0.02);
      const rgt = c.clone().addScaledVector(right, halfW).addScaledVector(up, 0.02);
      positions.push(left.x, left.y, left.z, rgt.x, rgt.y, rgt.z);
      normals.push(up.x, up.y, up.z, up.x, up.y, up.z);
      if (i > 0) arcLength += c.distanceTo(centerline[i - 1]);
      const v = arcLength / tileSize;
      uvs.push(0, v, uRepeat, v);
    }

    for (let i = 0; i < n; i++) {
      const a = i * 2;
      const b = i * 2 + 1;
      const c = ((i + 1) % n) * 2;
      const d = ((i + 1) % n) * 2 + 1;
      indices.push(a, b, c, b, d, c);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  private addCurbs(
    group: THREE.Group,
    centerline: THREE.Vector3[],
    rights: THREE.Vector3[],
    banks: number[],
    params: StyleParams
  ) {
    if (params.surface === "gravel") return; // rally stages use dirt shoulders, not painted curbs
    const n = centerline.length;
    const curbWidth = 1.1;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    let vi = 0;

    for (let side = -1; side <= 1; side += 2) {
      for (let i = 0; i < n; i++) {
        const c = centerline[i];
        const right = rights[i];
        const up = new THREE.Vector3(0, 1, 0).applyAxisAngle(right, banks[i]);
        const innerD = side * (params.width / 2);
        const outerD = side * (params.width / 2 + curbWidth);
        const inner = c.clone().addScaledVector(right, innerD).addScaledVector(up, 0.03);
        const outer = c.clone().addScaledVector(right, outerD).addScaledVector(up, 0.05);
        positions.push(inner.x, inner.y, inner.z, outer.x, outer.y, outer.z);
        const stripe = Math.floor(i / 4) % 2 === 0 ? [0.85, 0.1, 0.08] : [0.9, 0.9, 0.9];
        colors.push(...stripe, ...stripe);
        vi += 2;
      }
    }

    const perSide = n * 2;
    for (let side = 0; side < 2; side++) {
      const base = side * perSide;
      for (let i = 0; i < n; i++) {
        const a = base + i * 2;
        const b = base + i * 2 + 1;
        const c = base + ((i + 1) % n) * 2;
        const d = base + ((i + 1) % n) * 2 + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  /** Dashed center line + a checkered start/finish line - the kind of small
   * detail that reads as "real road" rather than a bare textured ribbon. */
  private addRoadMarkings(
    group: THREE.Group,
    centerline: THREE.Vector3[],
    rights: THREE.Vector3[],
    banks: number[],
    params: StyleParams
  ) {
    if (params.surface === "gravel") return; // no painted lines on a rally stage
    const n = centerline.length;
    const paintMat = new THREE.MeshStandardMaterial({
      color: 0xf2f0e6,
      roughness: 0.6,
      emissive: 0x111111,
      emissiveIntensity: 0.15,
    });

    const dashLength = 3;
    const dashGeo = new THREE.BoxGeometry(0.18, 0.015, dashLength);
    const dashCount = Math.floor(n / 3);
    const dashes = new THREE.InstancedMesh(dashGeo, paintMat, dashCount);
    dashes.receiveShadow = true;
    const dummy = new THREE.Object3D();
    let di = 0;
    for (let i = 0; i < n && di < dashCount; i += 6) {
      const c = centerline[i];
      const next = centerline[(i + 1) % n];
      const right = rights[i];
      const up = new THREE.Vector3(0, 1, 0).applyAxisAngle(right, banks[i]);
      const pos = c.clone().addScaledVector(up, 0.025);
      dummy.position.copy(pos);
      const tangent = next.clone().sub(c).normalize();
      dummy.rotation.y = Math.atan2(tangent.x, tangent.z);
      dummy.updateMatrix();
      dashes.setMatrixAt(di++, dummy.matrix);
    }
    dashes.count = di;
    dashes.instanceMatrix.needsUpdate = true;
    group.add(dashes);

    // Checkered start/finish line spanning the road width at centerline[0].
    const checkRows = 2;
    const checkCols = Math.max(4, Math.round(params.width));
    const cellW = params.width / checkCols;
    const cellD = 0.7;
    const checkGeo = new THREE.BoxGeometry(cellW * 0.98, 0.02, cellD * 0.98);
    const checkCount = checkRows * checkCols;
    const checkers = new THREE.InstancedMesh(
      checkGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }),
      checkCount
    );
    const right0 = rights[0];
    const up0 = new THREE.Vector3(0, 1, 0).applyAxisAngle(right0, banks[0]);
    const tangent0 = centerline[1].clone().sub(centerline[0]).normalize();
    const yaw0 = Math.atan2(tangent0.x, tangent0.z);
    let ci = 0;
    for (let row = 0; row < checkRows; row++) {
      for (let col = 0; col < checkCols; col++) {
        if ((row + col) % 2 === 0) continue; // only paint alternating cells; base line mesh is separate
        const across = (col - checkCols / 2 + 0.5) * cellW;
        const along = (row - checkRows / 2 + 0.5) * cellD;
        const pos = centerline[0]
          .clone()
          .addScaledVector(right0, across)
          .addScaledVector(tangent0, along)
          .addScaledVector(up0, 0.03);
        dummy.position.copy(pos);
        dummy.rotation.y = yaw0;
        dummy.updateMatrix();
        checkers.setMatrixAt(ci++, dummy.matrix);
      }
    }
    checkers.count = ci;
    checkers.instanceMatrix.needsUpdate = true;
    checkers.receiveShadow = true;
    group.add(checkers);

    // Solid dark base strip under the checkers so gaps don't show bare asphalt.
    const baseGeo = new THREE.BoxGeometry(params.width * 0.98, 0.015, checkRows * cellD);
    const base = new THREE.Mesh(baseGeo, new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.6 }));
    base.position.copy(centerline[0]).addScaledVector(up0, 0.02);
    base.rotation.y = yaw0;
    base.receiveShadow = true;
    group.add(base);
  }

  private groundLevel(params: StyleParams) {
    // Always sit comfortably below the lowest point the elevation noise can
    // produce so the flat fallback terrain never intersects the track mesh.
    return -(params.elevationVariance + 5);
  }

  private addGround(group: THREE.Group, params: StyleParams) {
    const size = params.baseRadius * 6;
    const grassTex = getSurfaceTextures("grass");
    const tileSize = 6;
    const repeat = size / tileSize;
    const map = grassTex.map.clone();
    const normalMap = grassTex.normalMap.clone();
    const roughnessMap = grassTex.roughnessMap.clone();
    for (const t of [map, normalMap, roughnessMap]) {
      t.needsUpdate = true;
      t.repeat.set(repeat, repeat);
    }
    const geo = new THREE.PlaneGeometry(size, size, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      map,
      normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughnessMap,
      roughness: 1,
      envMapIntensity: 0.25,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = this.groundLevel(params);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  private addScenery(
    group: THREE.Group,
    centerline: THREE.Vector3[],
    rights: THREE.Vector3[],
    params: StyleParams,
    rng: () => number
  ) {
    const n = centerline.length;

    if (params.treeDensity > 0) {
      const trunkGeo = new THREE.CylinderGeometry(0.18, 0.22, 2.2, 6);
      const leafGeo = new THREE.ConeGeometry(1.6, 3.4, 7);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3524, roughness: 1 });
      const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
      const count = Math.floor(n * params.treeDensity);
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
      const leaves = new THREE.InstancedMesh(leafGeo, leafMat, count);
      trunks.castShadow = true;
      leaves.castShadow = true;
      const dummy = new THREE.Object3D();
      const tint = new THREE.Color();
      const greens = [0x1f5c2c, 0x2a6b34, 0x1a4f26, 0x356e2e, 0x234d20];
      for (let k = 0; k < count; k++) {
        const i = Math.floor(rng() * n);
        const side = rng() > 0.5 ? 1 : -1;
        const dist = params.width / 2 + 8 + rng() * 22;
        const p = centerline[i].clone().addScaledVector(rights[i], side * dist);
        const scale = 0.7 + rng() * 0.8;
        dummy.position.copy(p);
        dummy.position.y -= 0.2;
        dummy.scale.set(scale * (0.85 + rng() * 0.3), scale, scale * (0.85 + rng() * 0.3));
        dummy.rotation.y = rng() * Math.PI * 2;
        dummy.updateMatrix();
        trunks.setMatrixAt(k, dummy.matrix);
        dummy.position.y += 2.2 * scale;
        dummy.updateMatrix();
        leaves.setMatrixAt(k, dummy.matrix);
        tint.set(greens[Math.floor(rng() * greens.length)]);
        leaves.setColorAt(k, tint);
      }
      trunks.instanceMatrix.needsUpdate = true;
      leaves.instanceMatrix.needsUpdate = true;
      if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
      group.add(trunks, leaves);
    }

    if (params.buildingDensity > 0) {
      const count = Math.floor(n * params.buildingDensity);
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: getFacadeTexture(),
        roughness: 0.85,
      });
      const buildings = new THREE.InstancedMesh(geo, mat, count);
      buildings.castShadow = true;
      buildings.receiveShadow = true;
      const dummy = new THREE.Object3D();
      const tint = new THREE.Color();
      const tints = [0xb8bdc4, 0xc9c2b2, 0xa9b3b8, 0xc4bdb6, 0xaab0bd];
      for (let k = 0; k < count; k++) {
        const i = Math.floor(rng() * n);
        const side = rng() > 0.5 ? 1 : -1;
        const dist = params.width / 2 + 6 + rng() * 10;
        const p = centerline[i].clone().addScaledVector(rights[i], side * dist);
        const h = 6 + rng() * 18;
        dummy.position.copy(p);
        dummy.position.y += h / 2 - 3;
        dummy.scale.set(6 + rng() * 4, h, 6 + rng() * 4);
        dummy.rotation.y = rng() * Math.PI * 2;
        dummy.updateMatrix();
        buildings.setMatrixAt(k, dummy.matrix);
        tint.set(tints[Math.floor(rng() * tints.length)]);
        buildings.setColorAt(k, tint);
      }
      buildings.instanceMatrix.needsUpdate = true;
      if (buildings.instanceColor) buildings.instanceColor.needsUpdate = true;
      group.add(buildings);
    }

    // Trackside barriers.
    const barrierGeo = new THREE.BoxGeometry(2.4, params.barrierStyle === "wall" ? 1.4 : 0.8, 0.3);
    const barrierColor =
      params.barrierStyle === "tire"
        ? 0x1a1a1a
        : params.barrierStyle === "fence"
        ? 0xb8b8b8
        : params.barrierStyle === "wall"
        ? 0xd8d3c4
        : 0xd0d0d0;
    const barrierMat = new THREE.MeshStandardMaterial({ color: barrierColor, roughness: 0.8, metalness: params.barrierStyle === "fence" ? 0.6 : 0.1 });
    const barrierCount = n;
    const barriers = new THREE.InstancedMesh(barrierGeo, barrierMat, barrierCount * 2);
    barriers.castShadow = true;
    barriers.receiveShadow = true;
    const dummy = new THREE.Object3D();
    let bi = 0;
    for (let side = -1; side <= 1; side += 2) {
      for (let i = 0; i < n; i += 2) {
        const dist = params.width / 2 + 3.2;
        const p = centerline[i].clone().addScaledVector(rights[i], side * dist);
        const next = centerline[(i + 1) % n];
        dummy.position.copy(p);
        dummy.position.y += 0.4;
        const tangent = next.clone().sub(centerline[i]).normalize();
        dummy.rotation.y = Math.atan2(tangent.x, tangent.z);
        dummy.updateMatrix();
        barriers.setMatrixAt(bi++, dummy.matrix);
      }
    }
    barriers.count = bi;
    barriers.instanceMatrix.needsUpdate = true;
    group.add(barriers);
  }

  private buildRoadCollider(
    centerline: THREE.Vector3[],
    rights: THREE.Vector3[],
    banks: number[],
    width: number,
    surface: SurfaceInfo
  ) {
    const n = centerline.length;
    const vertices: number[] = [];
    const indices: number[] = [];
    const halfW = width / 2;
    for (let i = 0; i < n; i++) {
      const c = centerline[i];
      const right = rights[i];
      const up = new THREE.Vector3(0, 1, 0).applyAxisAngle(right, banks[i]);
      const left = c.clone().addScaledVector(right, -halfW).addScaledVector(up, 0.02);
      const rgt = c.clone().addScaledVector(right, halfW).addScaledVector(up, 0.02);
      vertices.push(left.x, left.y, left.z, rgt.x, rgt.y, rgt.z);
    }
    for (let i = 0; i < n; i++) {
      const a = i * 2;
      const b = i * 2 + 1;
      const c = ((i + 1) % n) * 2;
      const d = ((i + 1) % n) * 2 + 1;
      indices.push(a, b, c, b, d, c);
    }
    const shape = new CANNON.Trimesh(vertices, indices);
    this.world.addGroundBody(shape, surface);
  }

  private buildGroundCollider(style: TrackStyle, params: StyleParams) {
    const surface = style === "rally" ? SURFACES.dirt : SURFACES.grass;
    const shape = new CANNON.Plane();
    const body = this.world.addGroundBody(
      shape,
      surface,
      new CANNON.Vec3(0, this.groundLevel(params), 0),
      new CANNON.Quaternion().setFromEuler(-Math.PI / 2, 0, 0)
    );
    return body;
  }
}
