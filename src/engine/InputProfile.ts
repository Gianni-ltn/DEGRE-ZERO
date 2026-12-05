export type RefKind = "axis" | "button";

export interface DeviceRef {
  kind: RefKind;
  index: number;
  invert: boolean;
  // For pedals/throttle/brake: the raw value observed at rest and at full
  // press, captured during calibration. Different wheels/pads report resting
  // triggers anywhere from 0 to -1, so a fixed formula can't normalize them —
  // only a calibration sample per device can.
  rest: number;
  pressed: number;
}

export interface InputProfile {
  steer: DeviceRef | null;
  throttle: DeviceRef | null;
  brake: DeviceRef | null;
  handbrake: DeviceRef | null;
  deadzone: number; // 0..0.3, applied around steering center
  steerCurve: number; // exponent: 1 = linear, >1 = gentler near center, <1 = sharper
  rumbleEnabled: boolean;
  gamepadId: string | null;
}

const STORAGE_KEY = "dz.inputProfile.v2";

export const DEFAULT_XINPUT_PROFILE: InputProfile = {
  steer: { kind: "axis", index: 0, invert: false, rest: 0, pressed: 1 },
  throttle: { kind: "button", index: 7, invert: false, rest: 0, pressed: 1 },
  brake: { kind: "button", index: 6, invert: false, rest: 0, pressed: 1 },
  handbrake: { kind: "button", index: 0, invert: false, rest: 0, pressed: 1 },
  deadzone: 0.06,
  steerCurve: 1,
  rumbleEnabled: true,
  gamepadId: null,
};

export function loadInputProfile(): InputProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_XINPUT_PROFILE };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_XINPUT_PROFILE, ...parsed };
  } catch {
    return { ...DEFAULT_XINPUT_PROFILE };
  }
}

export function saveInputProfile(profile: InputProfile) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Storage unavailable (private mode, quota) - non-fatal, just won't persist.
  }
}

export function readRef(gp: Gamepad, ref: DeviceRef): number {
  const raw = ref.kind === "axis" ? gp.axes[ref.index] ?? 0 : gp.buttons[ref.index]?.value ?? 0;
  return ref.invert ? -raw : raw;
}

/** Normalizes a pedal-like ref's raw reading to 0..1 using its calibrated rest/pressed samples. */
export function readPedal01(gp: Gamepad, ref: DeviceRef): number {
  const raw = ref.kind === "axis" ? gp.axes[ref.index] ?? ref.rest : gp.buttons[ref.index]?.value ?? ref.rest;
  const span = ref.pressed - ref.rest;
  if (Math.abs(span) < 1e-4) return 0;
  const t = (raw - ref.rest) / span;
  return Math.max(0, Math.min(1, t));
}
