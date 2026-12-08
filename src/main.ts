import * as THREE from "three";
import * as CANNON from "cannon-es";
import "./style.css";

import { Graphics } from "./engine/Graphics";
import { InputManager } from "./engine/Input";
import { PhysicsWorld } from "./physics/PhysicsWorld";
import { TrackGenerator, type TrackDefinition } from "./tracks/TrackGenerator";
import { VehicleDynamics, type VehicleInput } from "./vehicles/VehicleDynamics";
import { buildVehicleVisual, type VehicleVisual } from "./vehicles/VehicleFactory";
import { getVehicleConfig, type VehicleConfig } from "./vehicles/VehicleConfig";
import { CameraRig } from "./cameras/CameraRig";
import { HUD } from "./ui/HUD";
import { Menu, type RaceSetup, TIME_OF_DAY } from "./ui/Menu";
import { ControlsPanel } from "./ui/ControlsPanel";
import { EngineAudio } from "./audio/EngineAudio";
import { Autopilot } from "./vehicles/Autopilot";

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

const app = document.getElementById("app")!;

const graphics = new Graphics(app);
const input = new InputManager();
const audio = new EngineAudio();
const cameraRig = new CameraRig();
const hud = new HUD(app);
hud.setVisible(false);

/** Bookkeeping shared by the player's car and every AI opponent so position
 * ranking, lap timing and finish detection all run through one code path. */
interface RaceCar {
  vehicle: VehicleDynamics;
  visual: VehicleVisual;
  autopilot: Autopilot | null;
  isPlayer: boolean;
  progressIndex: number;
  lapCount: number;
  lapArmed: boolean;
  lapTime: number;
  bestLap: number | null;
  finished: boolean;
  finishOrder: number | null;
  aliveTime: number;
  stuckTimer: number;
}

let physics: PhysicsWorld | null = null;
let track: TrackDefinition | null = null;
let raceCars: RaceCar[] = [];
let player: RaceCar | null = null;
let raceActive = false;
let paused = false;
let raceFinished = false;
let finishCounter = 0;
let lastRaceSetup: RaceSetup | null = null;

let playerAutopilotEnabled = false;
let playerAutopilot: Autopilot | null = null;

let totalLaps = 3;
let trackArcLen: number[] = []; // cumulative distance along centerline, index-aligned

// Live reflection probe for the player's car paint: a small cubemap re-rendered
// from the car's own position every few frames, so the paint shows the actual
// track and sky around it instead of only the static gradient IBL - the
// glossy-paint look associated with sim racers like Assetto Corsa.
let reflectionTarget: THREE.WebGLCubeRenderTarget | null = null;
let reflectionCamera: THREE.CubeCamera | null = null;
let reflectionFrame = 0;

function setupReflectionProbe() {
  disposeReflectionProbe();
  reflectionTarget = new THREE.WebGLCubeRenderTarget(128, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  reflectionCamera = new THREE.CubeCamera(0.5, 800, reflectionTarget);
  graphics.scene.add(reflectionCamera);
  if (player) {
    for (const mat of player.visual.paintMaterials) {
      mat.envMap = reflectionTarget.texture;
      mat.envMapIntensity = 1.35;
    }
  }
}

function disposeReflectionProbe() {
  if (reflectionCamera) graphics.scene.remove(reflectionCamera);
  if (reflectionTarget) reflectionTarget.dispose();
  reflectionCamera = null;
  reflectionTarget = null;
}

// A single forward-facing headlight beam for the player's car (one shared
// light stands in for the pair of headlight meshes - a real light per
// headlight mesh per car would be needless cost for a beam only the player
// benefits from seeing). Intensity ramps up as the sun gets low so it's
// invisible in daylight and a real high-beam at dusk/night.
let playerHeadlight: THREE.SpotLight | null = null;

function setupPlayerHeadlight() {
  disposePlayerHeadlight();
  playerHeadlight = new THREE.SpotLight(0xfff6d8, 0, 55, THREE.MathUtils.degToRad(24), 0.5, 1.3);
  playerHeadlight.target = new THREE.Object3D();
  graphics.scene.add(playerHeadlight, playerHeadlight.target);
}

function disposePlayerHeadlight() {
  if (playerHeadlight) {
    graphics.scene.remove(playerHeadlight, playerHeadlight.target);
  }
  playerHeadlight = null;
}

function updatePlayerHeadlight() {
  if (!playerHeadlight || !player) return;
  const elevation = graphics.getSunElevation();
  const t = THREE.MathUtils.clamp((12 - elevation) / 20, 0, 1);
  playerHeadlight.intensity = t * 22;
  if (t <= 0) return;
  const chassis = player.visual.chassis;
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(chassis.quaternion);
  const pos = chassis.position.clone().addScaledVector(forward, 1.0);
  pos.y += 0.35;
  playerHeadlight.position.copy(pos);
  playerHeadlight.target.position.copy(pos).addScaledVector(forward, 20);
  playerHeadlight.target.updateMatrixWorld();
}

function updateReflectionProbe() {
  if (!reflectionCamera || !reflectionTarget || !player) return;
  reflectionFrame++;
  if (reflectionFrame % 3 !== 0) return;
  const p = player.visual.chassis.position;
  reflectionCamera.position.set(p.x, p.y + 0.6, p.z);
  player.visual.chassis.visible = false;
  for (const w of player.visual.wheels) w.group.visible = false;
  reflectionCamera.update(graphics.renderer, graphics.scene);
  player.visual.chassis.visible = true;
  for (const w of player.visual.wheels) w.group.visible = true;
}

function cloneConfig(config: VehicleConfig, overrides: Partial<VehicleConfig> = {}): VehicleConfig {
  return {
    ...config,
    ...overrides,
    livery: overrides.livery ?? config.livery,
    aids: overrides.aids ?? config.aids,
  };
}

const AI_LIVERIES = [
  { primary: "#1f6fb2", secondary: "#f2f2f2", accent: "#101010" },
  { primary: "#1f9d55", secondary: "#f2f2f2", accent: "#101010" },
  { primary: "#9c27b0", secondary: "#f2f2f2", accent: "#101010" },
  { primary: "#ff7a1a", secondary: "#101010", accent: "#f2f2f2" },
  { primary: "#444b57", secondary: "#e6b400", accent: "#f2f2f2" },
  { primary: "#0e8a8a", secondary: "#f2f2f2", accent: "#101010" },
];

function buildArcLength(centerline: THREE.Vector3[]): number[] {
  const arc: number[] = [0];
  for (let i = 1; i < centerline.length; i++) {
    arc.push(arc[i - 1] + centerline[i].distanceTo(centerline[i - 1]));
  }
  return arc;
}

// ---------------------------------------------------------------------------
// Dust particles (player wheels only, for performance/clarity).
// ---------------------------------------------------------------------------
const dustGeo = new THREE.BufferGeometry();
const DUST_COUNT = 220;
const dustPositions = new Float32Array(DUST_COUNT * 3);
const dustVelocities: THREE.Vector3[] = [];
const dustLife: number[] = [];
for (let i = 0; i < DUST_COUNT; i++) {
  dustPositions[i * 3 + 1] = -1000;
  dustVelocities.push(new THREE.Vector3());
  dustLife.push(0);
}
dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPositions, 3));
const dustMat = new THREE.PointsMaterial({
  color: 0xcbb48a,
  size: 0.35,
  transparent: true,
  opacity: 0.55,
  depthWrite: false,
});
const dustPoints = new THREE.Points(dustGeo, dustMat);
graphics.scene.add(dustPoints);
let dustCursor = 0;

function emitDust(pos: THREE.Vector3, count: number, color: number) {
  dustMat.color.setHex(color);
  for (let n = 0; n < count; n++) {
    const i = dustCursor;
    dustCursor = (dustCursor + 1) % DUST_COUNT;
    dustPositions[i * 3] = pos.x + (Math.random() - 0.5) * 0.6;
    dustPositions[i * 3 + 1] = pos.y + Math.random() * 0.2;
    dustPositions[i * 3 + 2] = pos.z + (Math.random() - 0.5) * 0.6;
    dustVelocities[i].set((Math.random() - 0.5) * 1.5, Math.random() * 1.8 + 0.4, (Math.random() - 0.5) * 1.5);
    dustLife[i] = 0.6 + Math.random() * 0.5;
  }
}

function updateDust(dt: number) {
  const pos = dustGeo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < DUST_COUNT; i++) {
    if (dustLife[i] <= 0) continue;
    dustLife[i] -= dt;
    pos.setX(i, pos.getX(i) + dustVelocities[i].x * dt);
    pos.setY(i, pos.getY(i) + dustVelocities[i].y * dt);
    pos.setZ(i, pos.getZ(i) + dustVelocities[i].z * dt);
    if (dustLife[i] <= 0) pos.setY(i, -1000);
  }
  pos.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Tire skid marks on tarmac (player wheels only): a pool of flat dark
// decals dropped behind a wheel while it's sliding hard on grippy asphalt
// (loose-surface sliding already reads via the dust cloud instead).
// ---------------------------------------------------------------------------
const SKID_COUNT = 300;
const skidGeo = new THREE.PlaneGeometry(0.22, 0.42);
skidGeo.rotateX(-Math.PI / 2);
const skidMat = new THREE.MeshBasicMaterial({
  color: 0x0a0a0a,
  transparent: true,
  opacity: 0.4,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -1,
});
const skidMesh = new THREE.InstancedMesh(skidGeo, skidMat, SKID_COUNT);
skidMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
const skidHidden = new THREE.Matrix4().makeScale(0, 0, 0);
for (let i = 0; i < SKID_COUNT; i++) skidMesh.setMatrixAt(i, skidHidden);
graphics.scene.add(skidMesh);
let skidCursor = 0;
const skidDummy = new THREE.Object3D();
const lastSkidPos: (THREE.Vector3 | null)[] = [null, null, null, null];

function emitSkid(wheelIndex: number, pos: THREE.Vector3, yaw: number) {
  const last = lastSkidPos[wheelIndex];
  if (last && last.distanceTo(pos) < 0.18) return;
  lastSkidPos[wheelIndex] = pos.clone();
  skidDummy.position.copy(pos);
  skidDummy.position.y += 0.015; // small offset to avoid z-fighting with the road
  skidDummy.rotation.set(0, yaw, 0);
  skidDummy.scale.setScalar(1);
  skidDummy.updateMatrix();
  skidMesh.setMatrixAt(skidCursor, skidDummy.matrix);
  skidCursor = (skidCursor + 1) % SKID_COUNT;
  skidMesh.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Rumble feedback (player only).
// ---------------------------------------------------------------------------
let prevSpeedKmh = 0;
let prevPlayerGear: number | null = null;
let lastImpactSoundAt = -Infinity;

function updateRumble() {
  if (!player) return;
  const vehicle = player.vehicle;
  const grounded = vehicle.wheels.filter((w) => w.isGrounded);
  const roughness = grounded.length
    ? grounded.reduce((m, w) => Math.max(m, 1 - w.surfaceGrip), 0)
    : 0;
  const speedFactor = Math.min(1, vehicle.speedKmh / 80);

  const speedDrop = prevSpeedKmh - vehicle.speedKmh;
  if (speedDrop > 20) {
    input.rumble(Math.min(1, speedDrop / 60), 220);
  } else if (vehicle.wheelspinFx > 0.3) {
    input.rumble(vehicle.wheelspinFx * 0.5, 80);
  } else if (roughness > 0.1 && speedFactor > 0.1) {
    input.rumble(roughness * speedFactor * 0.35, 80);
  }
  prevSpeedKmh = vehicle.speedKmh;
}

// ---------------------------------------------------------------------------
// Rewind (player only): a plain list of physics snapshots, Forza/GRID style.
// Holding the key scrubs backward through it; releasing resumes play from
// there and discards the "undone" future frames.
// ---------------------------------------------------------------------------
interface RewindSnapshot {
  pos: CANNON.Vec3;
  quat: CANNON.Quaternion;
  vel: CANNON.Vec3;
  angVel: CANNON.Vec3;
  wheelAngVel: number[];
  rpm: number;
  gear: number;
}
const REWIND_CAPACITY = 420; // ~7s at 60Hz capture
let rewindBuffer: RewindSnapshot[] = [];
let rewindPlayhead = -1; // frames back from the most recent capture; -1 = not rewinding

function captureRewindFrame() {
  if (!player) return;
  const v = player.vehicle;
  rewindBuffer.push({
    pos: v.chassis.position.clone(),
    quat: v.chassis.quaternion.clone(),
    vel: v.chassis.velocity.clone(),
    angVel: v.chassis.angularVelocity.clone(),
    wheelAngVel: v.wheels.map((w) => w.angularVelocity),
    rpm: v.rpm,
    gear: v.gear,
  });
  if (rewindBuffer.length > REWIND_CAPACITY) rewindBuffer.shift();
}

function applyRewindSnapshot(snap: RewindSnapshot) {
  if (!player) return;
  const v = player.vehicle;
  v.chassis.position.copy(snap.pos);
  v.chassis.quaternion.copy(snap.quat);
  v.chassis.velocity.copy(snap.vel);
  v.chassis.angularVelocity.copy(snap.angVel);
  v.wheels.forEach((w, i) => (w.angularVelocity = snap.wheelAngVel[i] ?? 0));
  v.rpm = snap.rpm;
  v.gear = snap.gear;
}

function handleRewind(rewindHeld: boolean) {
  if (rewindHeld && rewindBuffer.length > 1) {
    rewindPlayhead = Math.min(rewindBuffer.length - 1, Math.max(0, rewindPlayhead) + 2);
    const idx = rewindBuffer.length - 1 - rewindPlayhead;
    applyRewindSnapshot(rewindBuffer[idx]);
    rewindOverlay.classList.add("active");
    return true;
  }
  if (rewindPlayhead >= 0) {
    // Discard the frames after the point we rewound to.
    rewindBuffer.length = Math.max(1, rewindBuffer.length - rewindPlayhead);
    rewindPlayhead = -1;
  }
  rewindOverlay.classList.remove("active");
  return false;
}

// ---------------------------------------------------------------------------
// Scene lifecycle.
// ---------------------------------------------------------------------------
function clearScene() {
  if (track) graphics.scene.remove(track.visualGroup);
  for (const car of raceCars) {
    graphics.scene.remove(car.visual.chassis);
    for (const w of car.visual.wheels) graphics.scene.remove(w.group);
  }
  track = null;
  raceCars = [];
  player = null;
  physics = null;
  rewindBuffer = [];
  rewindPlayhead = -1;
  disposeReflectionProbe();
  disposePlayerHeadlight();
  for (let i = 0; i < SKID_COUNT; i++) skidMesh.setMatrixAt(i, skidHidden);
  skidMesh.instanceMatrix.needsUpdate = true;
  lastSkidPos.fill(null);
}

function spawnCar(
  config: VehicleConfig,
  physicsWorld: PhysicsWorld,
  trackDef: TrackDefinition,
  gridSlot: number,
  isPlayer: boolean,
  skill: number
): RaceCar {
  // Grid: staggered left/right, generously spaced so a multi-car launch
  // doesn't immediately chain-collide (a tight grid combined with every AI
  // car steering toward the racing line from an offset start caused a pileup).
  const row = Math.floor(gridSlot / 2);
  const side = gridSlot % 2 === 0 ? -1 : 1;
  const back = 12 + row * 12;
  const across = side * (trackDef.width * 0.27);
  const startPos = trackDef.startPosition
    .clone()
    .addScaledVector(trackDef.rightVectors[0], across)
    .addScaledVector(
      trackDef.centerline[1].clone().sub(trackDef.centerline[0]).normalize(),
      -back
    );
  const start = new CANNON.Vec3(startPos.x, startPos.y, startPos.z);
  const vehicle = new VehicleDynamics(physicsWorld, config, start, trackDef.startHeading);
  if (isPlayer) {
    // Only the player's own chassis is wired up: collisions were completely
    // silent before, and a background AI-vs-AI crash isn't something the
    // player needs to hear (nor spatialized, which this doesn't attempt).
    vehicle.chassis.addEventListener("collide", (e: { contact: { getImpactVelocityAlongNormal(): number } }) => {
      const impactSpeed = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (impactSpeed < 1.5) return;
      const now = performance.now();
      if (now - lastImpactSoundAt < 180) return;
      lastImpactSoundAt = now;
      audio.playImpact(Math.min(1, (impactSpeed - 1.5) / 10));
    });
  }
  const visual = buildVehicleVisual(config);
  graphics.scene.add(visual.chassis);
  for (const w of visual.wheels) graphics.scene.add(w.group);

  // Seed progressIndex to the car's real grid position (brute-force once,
  // spawn-time only) instead of defaulting to 0 - a car starting behind the
  // line is nearest to an index close to the END of the lap, not its start.
  let nearest = 0;
  let nearestDist = Infinity;
  for (let i = 0; i < trackDef.centerline.length; i++) {
    const d = trackDef.centerline[i].distanceToSquared(startPos);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = i;
    }
  }

  return {
    vehicle,
    visual,
    autopilot: isPlayer ? null : new Autopilot(trackDef, skill, across),
    isPlayer,
    progressIndex: nearest,
    lapCount: 1,
    lapArmed: false,
    lapTime: 0,
    bestLap: null,
    finished: false,
    finishOrder: null,
    aliveTime: 0,
    stuckTimer: 0,
  };
}

/** Safety net for an autopilot-controlled car that gets wedged against
 * another at launch, or rolls/launches off-track entirely (observed during
 * testing: a car tumbling off a jump can land on its side off the drivable
 * surface, where its wheels never find ground again and it sits "stuck" at
 * ~0km/h indefinitely). A small local nudge only fixes the first case, so
 * this instead teleports the car back onto the track centerline at its own
 * last-known progress point, facing the track direction, rather than all
 * the way back to the start line. */
function unstickCar(car: RaceCar) {
  if (!track) return;
  const n = track.centerline.length;
  const point = track.centerline[car.progressIndex];
  const nextPoint = track.centerline[(car.progressIndex + 1) % n];
  const dir = new THREE.Vector3().subVectors(nextPoint, point);
  const heading = Math.atan2(dir.x, dir.z);
  const chassis = car.vehicle.chassis;
  chassis.position.set(point.x, point.y + car.vehicle.config.cogHeight + 0.6, point.z);
  chassis.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), heading);
  chassis.velocity.set(0, 0, 0);
  chassis.angularVelocity.set(0, 0, 0);
}

function startRace(setup: RaceSetup) {
  lastRaceSetup = setup;
  clearScene();
  graphics.applyQuality(setup.quality);
  const tod = TIME_OF_DAY.find((t) => t.id === setup.timeOfDay) ?? TIME_OF_DAY[0];
  graphics.setSun(tod.elevation, tod.azimuth);
  totalLaps = setup.laps;
  raceFinished = false;
  finishCounter = 0;

  physics = new PhysicsWorld();
  const generator = new TrackGenerator(physics);
  track = generator.generate(setup.trackStyle);
  graphics.scene.add(track.visualGroup);
  trackArcLen = buildArcLength(track.centerline);

  const baseConfig = getVehicleConfig(setup.vehicleId);
  const playerConfig = cloneConfig(baseConfig, {
    aids: { ...baseConfig.aids, abs: setup.assistAbs, tractionControl: setup.assistTc },
  });
  player = spawnCar(playerConfig, physics, track, 0, true, 1);
  raceCars = [player];

  for (let i = 0; i < setup.opponentCount; i++) {
    const liv = AI_LIVERIES[i % AI_LIVERIES.length];
    const aiConfig = cloneConfig(baseConfig, { livery: liv });
    const skill = 0.86 + Math.random() * 0.14;
    raceCars.push(spawnCar(aiConfig, physics, track, i + 1, false, skill));
  }

  playerAutopilotEnabled = false;
  playerAutopilot = new Autopilot(track, 1);
  setupReflectionProbe();
  setupPlayerHeadlight();

  hud.setTrackInfo(playerConfig.name, track.name);
  hud.setMinimapTrack(track.centerline.map((p) => ({ x: p.x, z: p.z })));
  hud.setVisible(true);
  resultsOverlay.style.display = "none";

  audio.init();
  audio.resume();

  menu.hide();
  raceActive = true;
  paused = false;
  prevSpeedKmh = 0;
  prevPlayerGear = null;
  clock.getDelta();
}

let controlsPanel: ControlsPanel | null = null;
function openControlsPanel() {
  if (controlsPanel) return;
  controlsPanel = new ControlsPanel(app, input, () => {
    controlsPanel?.destroy();
    controlsPanel = null;
  });
}

const menu = new Menu(app, startRace, openControlsPanel);

function returnToMenu() {
  raceActive = false;
  hud.setVisible(false);
  resultsOverlay.style.display = "none";
  clearScene();
  menu.show();
}

const clock = new THREE.Clock();

function findClosestIndex(pos: THREE.Vector3, centerline: THREE.Vector3[], hint: number) {
  const n = centerline.length;
  let best = hint;
  let bestDist = Infinity;
  const searchWindow = 30;
  for (let k = -searchWindow; k <= searchWindow; k++) {
    const idx = (((hint + k) % n) + n) % n;
    const d = centerline[idx].distanceToSquared(pos);
    if (d < bestDist) {
      bestDist = d;
      best = idx;
    }
  }
  return best;
}

function updateLapLogic(car: RaceCar, dt: number) {
  if (!track || car.finished) return;
  car.lapTime += dt;
  const p = car.vehicle.chassis.position;
  const pos = new THREE.Vector3(p.x, p.y, p.z);
  const idx = findClosestIndex(pos, track.centerline, car.progressIndex);
  const n = track.centerline.length;
  const frac = idx / n;

  // Arm only once the car has genuinely reached the far side of the lap.
  // A plain "frac > 0.5" check falsely arms instantly for any car spawned
  // behind the start line on the grid (its true nearest point is already at
  // frac ~0.95+ before it has driven a single meter), which then reads its
  // very first crossing of the line as completing a lap.
  if (frac > 0.3 && frac < 0.7) car.lapArmed = true;
  if (car.lapArmed && car.progressIndex / n > 0.85 && frac < 0.15) {
    if (car.bestLap == null || car.lapTime < car.bestLap) car.bestLap = car.lapTime;
    car.lapCount++;
    car.lapTime = 0;
    car.lapArmed = false;
    if (car.lapCount > totalLaps && !car.finished) {
      car.finished = true;
      car.finishOrder = finishCounter++;
      if (car.isPlayer) finishRace();
    }
  }
  car.progressIndex = idx;
}

function raceDistance(car: RaceCar): number {
  if (!track) return 0;
  return (car.lapCount - 1) * track.lengthMeters + trackArcLen[car.progressIndex];
}

function computeStandings(): RaceCar[] {
  return [...raceCars].sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    if (a.finished && b.finished) return (a.finishOrder ?? 0) - (b.finishOrder ?? 0);
    return raceDistance(b) - raceDistance(a);
  });
}

function fmtTime(t: number) {
  if (!isFinite(t) || t < 0) return "--:--.---";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, "0")}`;
}

const resultsOverlay = document.createElement("div");
resultsOverlay.className = "results-overlay";
resultsOverlay.style.display = "none";
app.appendChild(resultsOverlay);

function finishRace() {
  if (raceFinished) return;
  raceFinished = true;
  const standings = computeStandings();
  const rows = standings
    .map((car, i) => {
      const name = car.isPlayer ? "VOUS" : car.vehicle.config.name;
      const best = car.bestLap != null ? fmtTime(car.bestLap) : "--:--.---";
      return `<tr class="${car.isPlayer ? "me" : ""}"><td class="pos">${i + 1}</td><td>${name}</td><td>${best}</td></tr>`;
    })
    .join("");
  resultsOverlay.innerHTML = `
    <div class="results-content">
      <h2>COURSE TERMINÉE</h2>
      <p class="results-sub">${track?.name ?? ""} — ${totalLaps} tours</p>
      <table class="results-table">
        <thead><tr><th>Pos</th><th>Pilote</th><th>Meilleur tour</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="results-buttons">
        <button id="resultsRetry">REFAIRE LA COURSE</button>
        <button id="resultsMenu" class="secondary">MENU PRINCIPAL</button>
      </div>
    </div>
  `;
  resultsOverlay.style.display = "flex";
  resultsOverlay.querySelector("#resultsMenu")!.addEventListener("click", () => {
    returnToMenu();
  });
  resultsOverlay.querySelector("#resultsRetry")!.addEventListener("click", () => {
    resultsOverlay.style.display = "none";
    if (lastRaceSetup) startRace(lastRaceSetup);
  });
}

function syncVisual(car: RaceCar, dt: number, brakeInput: number) {
  const c = car.vehicle.chassis;
  car.visual.chassis.position.set(c.position.x, c.position.y, c.position.z);
  car.visual.chassis.quaternion.set(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w);

  const chassisYaw = new THREE.Euler().setFromQuaternion(car.visual.chassis.quaternion, "YXZ").y;
  const upWorld = new THREE.Vector3(0, 1, 0).applyQuaternion(car.visual.chassis.quaternion);

  for (let i = 0; i < car.vehicle.wheels.length; i++) {
    const w = car.vehicle.wheels[i];
    const wm = car.visual.wheels[i];
    const susOffset = w.restLength - w.suspensionLength;
    const basePos = new THREE.Vector3(w.worldPosition.x, w.worldPosition.y, w.worldPosition.z);
    basePos.addScaledVector(upWorld, -susOffset);
    wm.group.position.copy(basePos);
    wm.group.rotation.set(0, chassisYaw + w.steerAngle, 0);
    wm.tire.rotation.x += w.angularVelocity * dt;

    if (car.isPlayer && track) {
      if (w.isGrounded && Math.abs(w.slipRatio) > 0.35 && w.surfaceGrip < 0.85) {
        emitDust(
          basePos,
          2,
          track.surfaceName === "gravel" || track.surfaceName === "dirt" ? 0xb08c5c : 0x9fa6ad
        );
      } else if (w.isGrounded && Math.abs(w.slipRatio) > 0.5) {
        emitDust(basePos, 1, 0x888888);
        if (w.surfaceGrip >= 0.85) emitSkid(i, basePos, chassisYaw + w.steerAngle);
      } else if (w.isGrounded && w.surfaceGrip >= 0.85 && Math.abs(w.slipAngle) > 0.22) {
        emitSkid(i, basePos, chassisYaw + w.steerAngle);
      }
    }
  }

  for (const bl of car.visual.brakeLights) {
    const mat = bl.material as THREE.MeshStandardMaterial;
    mat.emissiveIntensity = brakeInput > 0.05 ? 2.2 : 0.6;
  }
}

function step(dt: number) {
  if (!physics || !player || !track) return;

  const controls = input.poll(dt);
  if (controls.reset) {
    const p = new CANNON.Vec3(track.startPosition.x, track.startPosition.y, track.startPosition.z);
    player.vehicle.reset(p, track.startHeading);
    player.progressIndex = 0;
    player.lapTime = 0;
    player.lapArmed = false;
    rewindBuffer = [];
    rewindPlayhead = -1;
  }
  if (controls.cameraToggle) cameraRig.cycle();
  if (controls.autopilotToggle) playerAutopilotEnabled = !playerAutopilotEnabled;
  if (controls.pause) paused = !paused;

  if (paused) return;

  const rewinding = handleRewind(controls.rewindHeld);

  if (!rewinding) {
    const playerInput: VehicleInput =
      playerAutopilotEnabled && playerAutopilot
        ? playerAutopilot.update(player.vehicle, dt)
        : {
            throttle: controls.throttle,
            brake: controls.brake,
            steer: controls.steer,
            handbrake: controls.handbrake,
            autoGear: true,
          };

    physics.step(dt, (fixedDt) => {
      player!.vehicle.step(physics!, fixedDt, playerInput);
      for (const car of raceCars) {
        if (car.isPlayer || !car.autopilot) continue;
        const nearby = raceCars
          .filter((other) => other !== car)
          .map((other) => {
            const p = other.vehicle.chassis.position;
            return {
              position: new THREE.Vector3(p.x, p.y, p.z),
              speedMs: (other.vehicle.speedKmh * 1000) / 3600,
            };
          });
        const aiInput = car.autopilot.update(car.vehicle, fixedDt, nearby);
        car.vehicle.step(physics!, fixedDt, aiInput);
      }
      captureRewindFrame();
    });

    for (const car of raceCars) updateLapLogic(car, dt);

    for (const car of raceCars) {
      // Only cars currently under autopilot control get auto-unstuck: AI
      // opponents always, and the player too while the autopilot assist is
      // toggled on (used for demo/benchmark footage) - but never while a
      // human is manually driving, since an intentional stop shouldn't be
      // yanked out from under them.
      const autopilotActive = car.isPlayer ? playerAutopilotEnabled : true;
      if (!autopilotActive) {
        car.aliveTime = 0;
        car.stuckTimer = 0;
        continue;
      }
      car.aliveTime += dt;
      if (car.aliveTime > 2.5 && car.vehicle.speedKmh < 4) {
        car.stuckTimer += dt;
        if (car.stuckTimer > 1.5) {
          unstickCar(car);
          car.stuckTimer = 0;
        }
      } else {
        car.stuckTimer = 0;
      }
    }
  }

  for (const car of raceCars) syncVisual(car, dt, car.isPlayer ? controls.brake : 0);

  updateDust(dt);
  updateRumble();

  graphics.followShadow(player.visual.chassis.position);
  cameraRig.update(
    graphics.camera,
    player.visual.chassis.position,
    player.visual.chassis.quaternion,
    player.vehicle.speedKmh,
    dt,
    player.vehicle.config.height,
    player.vehicle.config.length
  );

  audio.update(
    player.vehicle.rpm,
    player.vehicle.config.engine.idleRpm,
    player.vehicle.config.engine.redline,
    player.vehicle.speedKmh,
    player.vehicle.wheelspinFx
  );
  if (prevPlayerGear !== null && prevPlayerGear !== player.vehicle.gear) {
    audio.playShiftClick();
  }
  prevPlayerGear = player.vehicle.gear;

  {
    const playerPos = player.visual.chassis.position;
    const playerRight = new THREE.Vector3(1, 0, 0).applyQuaternion(player.visual.chassis.quaternion);
    const opponents = raceCars
      .filter((c) => !c.isPlayer)
      .map((c) => {
        const toCar = new THREE.Vector3().subVectors(c.visual.chassis.position, playerPos);
        const distance = toCar.length();
        const pan = distance > 0.01 ? toCar.clone().normalize().dot(playerRight) : 0;
        return {
          rpm: c.vehicle.rpm,
          idleRpm: c.vehicle.config.engine.idleRpm,
          redline: c.vehicle.config.engine.redline,
          distance,
          pan,
        };
      });
    audio.updateOpponents(opponents);
  }

  const standings = computeStandings();
  const position = standings.indexOf(player) + 1;
  hud.setOtherCars(
    raceCars
      .filter((c) => !c.isPlayer)
      .map((c) => ({ x: c.visual.chassis.position.x, z: c.visual.chassis.position.z }))
  );

  const chassisYaw = new THREE.Euler().setFromQuaternion(player.visual.chassis.quaternion, "YXZ").y;
  hud.update(
    {
      speedKmh: player.vehicle.speedKmh,
      gear: player.vehicle.gear,
      rpm: player.vehicle.rpm,
      redline: player.vehicle.config.engine.redline,
      idleRpm: player.vehicle.config.engine.idleRpm,
      lapTime: player.lapTime,
      bestLap: player.bestLap,
      lap: Math.min(player.lapCount, totalLaps),
      totalLaps,
      trackName: track.name,
      carName: player.vehicle.config.name,
      cameraMode: cameraRig.mode,
      absActive: player.vehicle.config.aids.abs,
      tcActive: player.vehicle.config.aids.tractionControl,
      wheelspin: player.vehicle.wheelspinFx,
      autopilotActive: playerAutopilotEnabled,
      position,
      totalRacers: raceCars.length,
      tireTempsC: [
        player.vehicle.wheels[0].tireTempC,
        player.vehicle.wheels[1].tireTempC,
        player.vehicle.wheels[2].tireTempC,
        player.vehicle.wheels[3].tireTempC,
      ],
    },
    { x: player.visual.chassis.position.x, z: player.visual.chassis.position.z },
    chassisYaw
  );
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (raceActive) step(dt);
  updateReflectionProbe();
  updatePlayerHeadlight();
  graphics.render();
}

document.addEventListener(
  "pointerdown",
  () => {
    audio.init();
    audio.resume();
  },
  { once: true }
);

const rewindOverlay = document.createElement("div");
rewindOverlay.className = "rewind-overlay";
rewindOverlay.innerHTML = `<div class="rewind-badge">REMBOBINAGE</div>`;
app.appendChild(rewindOverlay);

const pauseOverlay = document.createElement("div");
pauseOverlay.className = "overlay-msg";
pauseOverlay.style.display = "none";
pauseOverlay.innerHTML = `<div>PAUSE</div><button id="resumeBtn">REPRENDRE</button><button id="controlsBtn">COMMANDES</button><button id="menuBtn">MENU PRINCIPAL</button>`;
app.appendChild(pauseOverlay);
pauseOverlay.querySelector("#resumeBtn")!.addEventListener("click", () => {
  paused = false;
  pauseOverlay.style.display = "none";
});
pauseOverlay.querySelector("#controlsBtn")!.addEventListener("click", () => {
  openControlsPanel();
});
pauseOverlay.querySelector("#menuBtn")!.addEventListener("click", () => {
  paused = false;
  pauseOverlay.style.display = "none";
  returnToMenu();
});

setInterval(() => {
  pauseOverlay.style.display = raceActive && paused ? "flex" : "none";
}, 100);

animate();
