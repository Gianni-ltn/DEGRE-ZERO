export type Drivetrain = "RWD" | "FWD" | "AWD";

export interface TorquePoint {
  rpm: number;
  nm: number;
}

export interface EngineConfig {
  idleRpm: number;
  redline: number;
  hardCutRpm: number;
  inertia: number;
  curve: TorquePoint[]; // torque(rpm)
}

export interface GearboxConfig {
  ratios: number[]; // index 0 = 1st gear
  reverseRatio: number;
  finalDrive: number;
  shiftUpRpm: number;
  shiftDownRpm: number;
  shiftTimeSec: number;
  efficiency: number;
}

export interface AeroConfig {
  dragCoeff: number;
  frontalArea: number;
  frontDownforceCoeff: number;
  rearDownforceCoeff: number;
}

export interface TireConfig {
  peakMu: number; // dry asphalt peak friction coefficient, at nominalLoad
  longStiffness: number; // Cs, N per unit slip ratio (pre-saturation)
  latStiffness: number; // Ca, N per radian of slip angle (pre-saturation)
  rollingResistance: number; // baseline coefficient
  radius: number;
  width: number;
  nominalLoad: number; // N, the vertical load peakMu was measured at
  loadSensitivity: number; // 0..~0.4: how much friction coefficient falls off as load rises above nominal (real tires don't gain grip linearly with load)
}

export interface SuspensionConfig {
  restLength: number;
  travel: number;
  stiffness: number; // N/m
  damping: number; // Ns/m
}

export interface BrakeConfig {
  maxTorqueFront: number;
  maxTorqueRear: number;
  handbrakeRearOnly: boolean;
}

export interface DrivingAids {
  abs: boolean;
  tractionControl: boolean;
  stabilityControl: boolean;
}

export interface VehicleConfig {
  id: string;
  name: string;
  discipline:
    | "openwheel"
    | "gt"
    | "rally"
    | "prototype"
    | "stockcar";
  mass: number;
  cogHeight: number;
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  trackFront: number;
  trackRear: number;
  drivetrain: Drivetrain;
  maxSteerDeg: number;
  engine: EngineConfig;
  gearbox: GearboxConfig;
  aero: AeroConfig;
  tireFront: TireConfig;
  tireRear: TireConfig;
  suspensionFront: SuspensionConfig;
  suspensionRear: SuspensionConfig;
  brakes: BrakeConfig;
  aids: DrivingAids;
  livery: { primary: string; secondary: string; accent: string };
  topSpeedHint: number; // km/h, informational for UI
}

/** Linear interpolation lookup across a torque curve, clamped at ends. */
export function torqueAt(curve: TorquePoint[], rpm: number): number {
  if (rpm <= curve[0].rpm) return curve[0].nm;
  const last = curve[curve.length - 1];
  if (rpm >= last.rpm) return last.nm;
  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (rpm >= a.rpm && rpm <= b.rpm) {
      const t = (rpm - a.rpm) / (b.rpm - a.rpm);
      return a.nm + (b.nm - a.nm) * t;
    }
  }
  return last.nm;
}

const openwheel: VehicleConfig = {
  id: "openwheel",
  name: "Zenith FR-1 (Monoplace)",
  discipline: "openwheel",
  mass: 798,
  cogHeight: 0.28,
  length: 5.63,
  width: 2.0,
  height: 0.95,
  wheelbase: 3.6,
  trackFront: 1.6,
  trackRear: 1.52,
  drivetrain: "RWD",
  maxSteerDeg: 22,
  engine: {
    idleRpm: 4000,
    redline: 12000,
    hardCutRpm: 12500,
    inertia: 0.18,
    curve: [
      { rpm: 4000, nm: 260 },
      { rpm: 6000, nm: 360 },
      { rpm: 8000, nm: 420 },
      { rpm: 10000, nm: 400 },
      { rpm: 11500, nm: 340 },
      { rpm: 12500, nm: 220 },
    ],
  },
  gearbox: {
    ratios: [2.6, 2.05, 1.68, 1.42, 1.23, 1.09, 0.98, 0.89],
    reverseRatio: 2.9,
    finalDrive: 3.4,
    shiftUpRpm: 11800,
    shiftDownRpm: 6500,
    shiftTimeSec: 0.05,
    efficiency: 0.94,
  },
  aero: {
    dragCoeff: 1.05,
    frontalArea: 1.5,
    frontDownforceCoeff: 4.2,
    rearDownforceCoeff: 5.6,
  },
  tireFront: {
    peakMu: 1.75,
    longStiffness: 15.5,
    latStiffness: 17.5,
    rollingResistance: 0.012,
    radius: 0.33,
    width: 0.305,
    nominalLoad: 1960,
    loadSensitivity: 0.18,
  },
  tireRear: {
    peakMu: 1.85,
    longStiffness: 16.5,
    latStiffness: 16.5,
    rollingResistance: 0.012,
    radius: 0.33,
    width: 0.365,
    nominalLoad: 1960,
    loadSensitivity: 0.18,
  },
  suspensionFront: { restLength: 0.28, travel: 0.06, stiffness: 95000, damping: 6500 },
  suspensionRear: { restLength: 0.28, travel: 0.06, stiffness: 105000, damping: 7000 },
  brakes: { maxTorqueFront: 3600, maxTorqueRear: 2600, handbrakeRearOnly: true },
  aids: { abs: false, tractionControl: false, stabilityControl: false },
  livery: { primary: "#0e1b3d", secondary: "#e6b400", accent: "#ffffff" },
  topSpeedHint: 340,
};

const gt: VehicleConfig = {
  id: "gt",
  name: "Apex Vantera GT3",
  discipline: "gt",
  mass: 1300,
  cogHeight: 0.42,
  length: 4.65,
  width: 2.0,
  height: 1.18,
  wheelbase: 2.68,
  trackFront: 1.66,
  trackRear: 1.64,
  drivetrain: "RWD",
  maxSteerDeg: 28,
  engine: {
    idleRpm: 1100,
    redline: 8200,
    hardCutRpm: 8500,
    inertia: 0.28,
    curve: [
      { rpm: 1100, nm: 380 },
      { rpm: 3000, nm: 560 },
      { rpm: 5000, nm: 620 },
      { rpm: 6500, nm: 600 },
      { rpm: 7800, nm: 520 },
      { rpm: 8500, nm: 400 },
    ],
  },
  gearbox: {
    ratios: [3.1, 2.3, 1.8, 1.45, 1.2, 1.0],
    reverseRatio: 3.0,
    finalDrive: 3.7,
    shiftUpRpm: 8000,
    shiftDownRpm: 4200,
    shiftTimeSec: 0.12,
    efficiency: 0.92,
  },
  aero: {
    dragCoeff: 0.92,
    frontalArea: 1.95,
    frontDownforceCoeff: 1.6,
    rearDownforceCoeff: 2.2,
  },
  tireFront: {
    peakMu: 1.45,
    longStiffness: 13.5,
    latStiffness: 14.5,
    rollingResistance: 0.014,
    radius: 0.355,
    width: 0.305,
    nominalLoad: 3190,
    loadSensitivity: 0.2,
  },
  tireRear: {
    peakMu: 1.5,
    longStiffness: 14.0,
    latStiffness: 14.0,
    rollingResistance: 0.014,
    radius: 0.355,
    width: 0.325,
    nominalLoad: 3190,
    loadSensitivity: 0.2,
  },
  suspensionFront: { restLength: 0.32, travel: 0.09, stiffness: 62000, damping: 4800 },
  suspensionRear: { restLength: 0.32, travel: 0.09, stiffness: 68000, damping: 5200 },
  brakes: { maxTorqueFront: 3200, maxTorqueRear: 2200, handbrakeRearOnly: true },
  aids: { abs: true, tractionControl: true, stabilityControl: false },
  livery: { primary: "#7a0d0d", secondary: "#ffffff", accent: "#161616" },
  topSpeedHint: 300,
};

const rally: VehicleConfig = {
  id: "rally",
  name: "Ridgeline WRX-C",
  discipline: "rally",
  mass: 1230,
  cogHeight: 0.48,
  length: 4.4,
  width: 1.82,
  height: 1.42,
  wheelbase: 2.55,
  trackFront: 1.55,
  trackRear: 1.54,
  drivetrain: "AWD",
  maxSteerDeg: 32,
  engine: {
    idleRpm: 1000,
    redline: 7500,
    hardCutRpm: 7800,
    inertia: 0.24,
    curve: [
      { rpm: 1000, nm: 320 },
      { rpm: 2500, nm: 430 },
      { rpm: 4000, nm: 440 },
      { rpm: 5500, nm: 400 },
      { rpm: 6800, nm: 340 },
      { rpm: 7800, nm: 260 },
    ],
  },
  gearbox: {
    ratios: [3.4, 2.4, 1.75, 1.32, 1.02, 0.82],
    reverseRatio: 3.2,
    finalDrive: 4.1,
    shiftUpRpm: 7200,
    shiftDownRpm: 3600,
    shiftTimeSec: 0.15,
    efficiency: 0.88,
  },
  aero: {
    dragCoeff: 0.95,
    frontalArea: 2.15,
    frontDownforceCoeff: 0.4,
    rearDownforceCoeff: 0.9,
  },
  tireFront: {
    peakMu: 1.15,
    longStiffness: 11.5,
    latStiffness: 12.0,
    rollingResistance: 0.022,
    radius: 0.33,
    width: 0.225,
    nominalLoad: 3020,
    loadSensitivity: 0.28,
  },
  tireRear: {
    peakMu: 1.15,
    longStiffness: 11.5,
    latStiffness: 11.5,
    rollingResistance: 0.022,
    radius: 0.33,
    width: 0.225,
    nominalLoad: 3020,
    loadSensitivity: 0.28,
  },
  suspensionFront: { restLength: 0.42, travel: 0.16, stiffness: 42000, damping: 3600 },
  suspensionRear: { restLength: 0.42, travel: 0.16, stiffness: 44000, damping: 3800 },
  brakes: { maxTorqueFront: 2600, maxTorqueRear: 2000, handbrakeRearOnly: true },
  aids: { abs: true, tractionControl: true, stabilityControl: true },
  livery: { primary: "#0a5c36", secondary: "#f2f2f2", accent: "#e6b400" },
  topSpeedHint: 210,
};

const prototype: VehicleConfig = {
  id: "prototype",
  name: "Solstice LMh-9 (Prototype Endurance)",
  discipline: "prototype",
  mass: 1030,
  cogHeight: 0.32,
  length: 4.95,
  width: 2.0,
  height: 1.05,
  wheelbase: 3.0,
  trackFront: 1.62,
  trackRear: 1.6,
  drivetrain: "AWD",
  maxSteerDeg: 24,
  engine: {
    idleRpm: 1500,
    redline: 9200,
    hardCutRpm: 9500,
    inertia: 0.22,
    curve: [
      { rpm: 1500, nm: 420 },
      { rpm: 3500, nm: 560 },
      { rpm: 5500, nm: 640 },
      { rpm: 7200, nm: 600 },
      { rpm: 8600, nm: 500 },
      { rpm: 9500, nm: 380 },
    ],
  },
  gearbox: {
    ratios: [2.9, 2.15, 1.7, 1.38, 1.15, 0.98, 0.86],
    reverseRatio: 2.8,
    finalDrive: 3.55,
    shiftUpRpm: 8900,
    shiftDownRpm: 4800,
    shiftTimeSec: 0.08,
    efficiency: 0.93,
  },
  aero: {
    dragCoeff: 0.85,
    frontalArea: 1.75,
    frontDownforceCoeff: 3.0,
    rearDownforceCoeff: 3.8,
  },
  tireFront: {
    peakMu: 1.6,
    longStiffness: 14.5,
    latStiffness: 15.5,
    rollingResistance: 0.013,
    radius: 0.34,
    width: 0.31,
    nominalLoad: 2530,
    loadSensitivity: 0.18,
  },
  tireRear: {
    peakMu: 1.65,
    longStiffness: 15.0,
    latStiffness: 15.0,
    rollingResistance: 0.013,
    radius: 0.34,
    width: 0.34,
    nominalLoad: 2530,
    loadSensitivity: 0.18,
  },
  suspensionFront: { restLength: 0.3, travel: 0.08, stiffness: 78000, damping: 5600 },
  suspensionRear: { restLength: 0.3, travel: 0.08, stiffness: 84000, damping: 6000 },
  brakes: { maxTorqueFront: 3400, maxTorqueRear: 2400, handbrakeRearOnly: true },
  aids: { abs: true, tractionControl: false, stabilityControl: false },
  livery: { primary: "#101820", secondary: "#00c2ff", accent: "#ffffff" },
  topSpeedHint: 330,
};

const stockcar: VehicleConfig = {
  id: "stockcar",
  name: "Highbanks 88 Thunderstock",
  discipline: "stockcar",
  mass: 1565,
  cogHeight: 0.5,
  length: 5.0,
  width: 1.95,
  height: 1.35,
  wheelbase: 2.79,
  trackFront: 1.58,
  trackRear: 1.58,
  drivetrain: "RWD",
  maxSteerDeg: 20,
  engine: {
    idleRpm: 900,
    redline: 9000,
    hardCutRpm: 9300,
    inertia: 0.34,
    curve: [
      { rpm: 900, nm: 480 },
      { rpm: 3000, nm: 640 },
      { rpm: 5000, nm: 720 },
      { rpm: 6500, nm: 700 },
      { rpm: 8000, nm: 600 },
      { rpm: 9300, nm: 430 },
    ],
  },
  gearbox: {
    ratios: [3.2, 2.1, 1.5, 1.0],
    reverseRatio: 3.0,
    finalDrive: 3.9,
    shiftUpRpm: 8600,
    shiftDownRpm: 4000,
    shiftTimeSec: 0.18,
    efficiency: 0.9,
  },
  aero: {
    dragCoeff: 0.78,
    frontalArea: 2.4,
    frontDownforceCoeff: 0.9,
    rearDownforceCoeff: 1.4,
  },
  tireFront: {
    peakMu: 1.35,
    longStiffness: 13.0,
    latStiffness: 13.5,
    rollingResistance: 0.016,
    radius: 0.36,
    width: 0.3,
    nominalLoad: 3840,
    loadSensitivity: 0.22,
  },
  tireRear: {
    peakMu: 1.4,
    longStiffness: 13.5,
    latStiffness: 13.0,
    rollingResistance: 0.016,
    radius: 0.36,
    width: 0.3,
    nominalLoad: 3840,
    loadSensitivity: 0.22,
  },
  suspensionFront: { restLength: 0.34, travel: 0.1, stiffness: 58000, damping: 4600 },
  suspensionRear: { restLength: 0.34, travel: 0.1, stiffness: 64000, damping: 5000 },
  brakes: { maxTorqueFront: 2800, maxTorqueRear: 2000, handbrakeRearOnly: true },
  aids: { abs: false, tractionControl: false, stabilityControl: false },
  livery: { primary: "#c41111", secondary: "#101010", accent: "#f2c200" },
  topSpeedHint: 290,
};

export const VEHICLES: VehicleConfig[] = [openwheel, gt, rally, prototype, stockcar];

export function getVehicleConfig(id: string): VehicleConfig {
  const found = VEHICLES.find((v) => v.id === id);
  if (!found) throw new Error(`Unknown vehicle id: ${id}`);
  return found;
}
