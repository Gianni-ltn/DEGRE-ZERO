import { type InputProfile, type DeviceRef, loadInputProfile, saveInputProfile, readRef, readPedal01 } from "./InputProfile";

export interface ControlState {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: number;
  reset: boolean;
  cameraToggle: boolean;
  autopilotToggle: boolean;
  pause: boolean;
  rewindHeld: boolean;
  activeDevice: "keyboard" | "gamepad";
}

export type CalibrationStep = "steer" | "throttle" | "brake" | "handbrake" | null;

/** Polls keyboard + connected gamepads/wheels each frame. Keyboard input is
 * ramped for analog feel; gamepad/wheel input goes through a per-device
 * calibration profile (axis/button mapping, deadzone, curve) so arbitrary
 * pads and racing wheels can be supported without hardcoding a layout. */
export class InputManager {
  private keys = new Set<string>();
  private steerSmoothed = 0;
  private throttleSmoothed = 0;
  private brakeSmoothed = 0;
  private prevReset = false;
  private prevCam = false;
  private prevPause = false;
  private prevAutopilot = false;

  profile: InputProfile;
  private lastActiveDevice: "keyboard" | "gamepad" = "keyboard";
  private lastGamepadId: string | null = null;

  // Calibration state.
  calibrating: CalibrationStep = null;
  private calibrationRestSamples: { axes: number[]; buttons: number[] } | null = null;
  private calibrationExtreme: { axes: number[]; buttons: number[] } | null = null;
  onCalibrationCapture: ((ref: DeviceRef) => void) | null = null;

  private rumbleAccum = 0;

  constructor() {
    this.profile = loadInputProfile();
    window.addEventListener("keydown", (e) => this.keys.add(e.code));
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => this.keys.clear());
    window.addEventListener("gamepadconnected", (e) => {
      this.lastGamepadId = e.gamepad.id;
    });
  }

  getConnectedGamepad(): Gamepad | null {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (gp) return gp;
    }
    return null;
  }

  saveProfile() {
    saveInputProfile(this.profile);
  }

  resetProfile(defaults: InputProfile) {
    this.profile = { ...defaults };
    this.saveProfile();
  }

  // --- Calibration wizard -------------------------------------------------
  // Generic across pads/wheels: for "steer" we track full sweep min/max per
  // axis and pick the one with the widest range. For pedals/handbrake we
  // snapshot a rest sample first, then look for the input that deviates most
  // from its rest value once the user presses it.

  startCalibration(step: CalibrationStep) {
    const gp = this.getConnectedGamepad();
    this.calibrating = step;
    if (!gp) return;
    this.calibrationRestSamples = { axes: [...gp.axes], buttons: gp.buttons.map((b) => b.value) };
    this.calibrationExtreme = { axes: [...gp.axes], buttons: gp.buttons.map((b) => b.value) };
  }

  cancelCalibration() {
    this.calibrating = null;
    this.calibrationRestSamples = null;
    this.calibrationExtreme = null;
  }

  /** Call every frame while `calibrating` is set; call finishCalibration() when the user confirms. */
  private updateCalibration(gp: Gamepad) {
    if (!this.calibrating || !this.calibrationExtreme) return;
    for (let i = 0; i < gp.axes.length; i++) {
      const v = gp.axes[i];
      const restA = this.calibrationRestSamples?.axes[i] ?? 0;
      if (this.calibrating === "steer") {
        // track min and max for range detection; store both via two slots is
        // overkill here, so just keep the value furthest from 0.
        if (Math.abs(v) > Math.abs(this.calibrationExtreme.axes[i])) this.calibrationExtreme.axes[i] = v;
      } else if (Math.abs(v - restA) > Math.abs(this.calibrationExtreme.axes[i] - restA)) {
        this.calibrationExtreme.axes[i] = v;
      }
    }
    for (let i = 0; i < gp.buttons.length; i++) {
      const v = gp.buttons[i].value;
      const restB = this.calibrationRestSamples?.buttons[i] ?? 0;
      if (Math.abs(v - restB) > Math.abs(this.calibrationExtreme.buttons[i] - restB)) {
        this.calibrationExtreme.buttons[i] = v;
      }
    }
  }

  /** Confirms the current calibration step using the extremes captured so far. */
  finishCalibrationStep(): boolean {
    if (!this.calibrating || !this.calibrationExtreme || !this.calibrationRestSamples) return false;
    let bestKind: "axis" | "button" = "axis";
    let bestIndex = -1;
    let bestDelta = 0;
    this.calibrationExtreme.axes.forEach((v, i) => {
      const rest = this.calibrating === "steer" ? 0 : this.calibrationRestSamples!.axes[i];
      const d = Math.abs(v - rest);
      if (d > bestDelta) {
        bestDelta = d;
        bestKind = "axis";
        bestIndex = i;
      }
    });
    this.calibrationExtreme.buttons.forEach((v, i) => {
      const rest = this.calibrationRestSamples!.buttons[i];
      const d = Math.abs(v - rest);
      if (d > bestDelta) {
        bestDelta = d;
        bestKind = "button";
        bestIndex = i;
      }
    });
    if (bestIndex < 0 || bestDelta < 0.15) return false; // no clear input detected

    const restVal =
      bestKind === "axis" ? this.calibrationRestSamples.axes[bestIndex] : this.calibrationRestSamples.buttons[bestIndex];
    const pressedVal = bestKind === "axis" ? this.calibrationExtreme.axes[bestIndex] : this.calibrationExtreme.buttons[bestIndex];

    const ref: DeviceRef = {
      kind: bestKind,
      index: bestIndex,
      invert: this.calibrating === "steer" ? pressedVal < 0 : false,
      rest: this.calibrating === "steer" ? 0 : restVal,
      pressed: this.calibrating === "steer" ? 1 : pressedVal,
    };

    if (this.calibrating === "steer") this.profile.steer = ref;
    else if (this.calibrating === "throttle") this.profile.throttle = ref;
    else if (this.calibrating === "brake") this.profile.brake = ref;
    else if (this.calibrating === "handbrake") this.profile.handbrake = ref;

    this.profile.gamepadId = this.lastGamepadId;
    this.saveProfile();
    this.onCalibrationCapture?.(ref);
    this.calibrating = null;
    this.calibrationRestSamples = null;
    this.calibrationExtreme = null;
    return true;
  }

  /** Basic vibration feedback (kerbs, wheelspin, impacts). Browsers only expose
   * dual-rumble style haptics via the Gamepad API — true force-feedback torque
   * (as native racing-wheel drivers provide) is not reachable from the web. */
  rumble(intensity: number, durationMs = 90) {
    if (!this.profile.rumbleEnabled) return;
    const gp = this.getConnectedGamepad();
    const actuator = (gp as any)?.vibrationActuator || gp?.hapticActuators?.[0];
    if (!actuator || typeof actuator.playEffect !== "function") return;
    const now = performance.now();
    if (now - this.rumbleAccum < 70) return; // throttle calls
    this.rumbleAccum = now;
    const mag = Math.max(0, Math.min(1, intensity));
    actuator
      .playEffect("dual-rumble", {
        duration: durationMs,
        strongMagnitude: mag * 0.8,
        weakMagnitude: mag,
      })
      .catch(() => {});
  }

  poll(dt: number): ControlState {
    const gp = this.getConnectedGamepad();
    if (gp && this.calibrating) this.updateCalibration(gp);

    let steerTarget = 0;
    let throttleTarget = 0;
    let brakeTarget = 0;
    let handbrake = 0;
    let resetNow = false;
    let camNow = false;
    let pauseNow = false;
    let autopilotNow = false;

    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) steerTarget -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) steerTarget += 1;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) throttleTarget = 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) brakeTarget = 1;
    if (this.keys.has("Space")) handbrake = 1;
    resetNow = this.keys.has("KeyR");
    camNow = this.keys.has("KeyC");
    pauseNow = this.keys.has("Escape");
    autopilotNow = this.keys.has("KeyP");

    const keyboardActive = steerTarget !== 0 || throttleTarget > 0 || brakeTarget > 0 || handbrake > 0;

    let gamepadSteer = 0;
    let gamepadThrottle = 0;
    let gamepadBrake = 0;
    let gamepadHandbrake = 0;
    let gamepadActive = false;

    if (gp && !this.calibrating) {
      const p = this.profile;
      if (p.steer) {
        const raw = readRef(gp, p.steer);
        const sign = Math.sign(raw);
        const mag = Math.max(0, (Math.abs(raw) - p.deadzone) / (1 - p.deadzone));
        gamepadSteer = sign * Math.pow(Math.min(1, mag), p.steerCurve);
      }
      if (p.throttle) gamepadThrottle = readPedal01(gp, p.throttle);
      if (p.brake) gamepadBrake = readPedal01(gp, p.brake);
      if (p.handbrake) gamepadHandbrake = readPedal01(gp, p.handbrake);
      if (gp.buttons[3]?.pressed) resetNow = true; // Y / triangle
      gamepadActive =
        Math.abs(gamepadSteer) > 0.02 || gamepadThrottle > 0.02 || gamepadBrake > 0.02 || gamepadHandbrake > 0.5;
    }

    // Device arbitration: whichever produced meaningful input this frame wins;
    // idle frames keep coasting on whichever device was last active so a
    // released pedal/stick smoothly returns to zero instead of snapping.
    if (gamepadActive) this.lastActiveDevice = "gamepad";
    else if (keyboardActive) this.lastActiveDevice = "keyboard";

    if (this.lastActiveDevice === "gamepad" && gp) {
      steerTarget = gamepadSteer;
      throttleTarget = gamepadThrottle;
      brakeTarget = gamepadBrake;
      handbrake = Math.max(handbrake, gamepadHandbrake);
    }

    const steerRate = this.lastActiveDevice === "gamepad" ? 14 : 4.5; // wheels/sticks track near-instantly
    const pedalRate = this.lastActiveDevice === "gamepad" ? 14 : 6;
    this.steerSmoothed += Math.max(-steerRate * dt, Math.min(steerRate * dt, steerTarget - this.steerSmoothed));
    this.throttleSmoothed += Math.max(
      -pedalRate * dt,
      Math.min(pedalRate * dt, throttleTarget - this.throttleSmoothed)
    );
    this.brakeSmoothed += Math.max(-pedalRate * dt, Math.min(pedalRate * dt, brakeTarget - this.brakeSmoothed));

    const state: ControlState = {
      throttle: Math.max(0, Math.min(1, this.throttleSmoothed)),
      brake: Math.max(0, Math.min(1, this.brakeSmoothed)),
      steer: Math.max(-1, Math.min(1, this.steerSmoothed)),
      handbrake,
      reset: resetNow && !this.prevReset,
      cameraToggle: camNow && !this.prevCam,
      autopilotToggle: autopilotNow && !this.prevAutopilot,
      pause: pauseNow && !this.prevPause,
      rewindHeld: this.keys.has("Backspace"),
      activeDevice: this.lastActiveDevice,
    };
    this.prevReset = resetNow;
    this.prevCam = camNow;
    this.prevAutopilot = autopilotNow;
    this.prevPause = pauseNow;
    return state;
  }
}
