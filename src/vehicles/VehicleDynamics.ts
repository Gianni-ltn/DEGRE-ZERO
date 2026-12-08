import * as CANNON from "cannon-es";
import { PhysicsWorld, COLLISION_GROUPS } from "../physics/PhysicsWorld";
import { type VehicleConfig, torqueAt } from "./VehicleConfig";

export interface WheelRuntime {
  connection: CANNON.Vec3; // local to chassis
  radius: number;
  restLength: number;
  travel: number;
  stiffness: number;
  damping: number;
  steer: boolean;
  drive: boolean;
  brakeMax: number;
  isFront: boolean;
  side: -1 | 1; // -1 left, 1 right

  // runtime
  suspensionLength: number;
  prevSuspensionLength: number;
  suspensionForce: number;
  isGrounded: boolean;
  contactPoint: CANNON.Vec3;
  contactNormal: CANNON.Vec3;
  surfaceGrip: number;
  surfaceRolling: number;
  angularVelocity: number; // rad/s, +forward roll
  steerAngle: number; // current, radians
  slipRatio: number;
  slipAngle: number;
  loadN: number;
  tireTempC: number;
  worldPosition: CANNON.Vec3;
  worldQuaternion: CANNON.Quaternion;
}

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1..1
  handbrake: number; // 0..1
  autoGear: boolean;
  shiftUp?: boolean;
  shiftDown?: boolean;
}

// Tires start cold (below operating temperature, like a real race start)
// and build heat from slip, so the opening seconds of a race are
// deliberately a bit greasier - the classic "warm your tires up" sim cue.
const TIRE_COLD_START_C = 45;
const TIRE_AMBIENT_C = 22;
const TIRE_OPTIMAL_LOW_C = 82;
const TIRE_OPTIMAL_HIGH_C = 108;

/** 1.0 across the optimal window, falling off toward both a cold/hard
 * compound (greasy, low temperature) and an overheated/greasy one (past
 * the high end) - a simple trapezoid rather than a full thermal/wear
 * model, but enough to make tire temperature matter for grip. */
function tireTempGripFactor(tempC: number): number {
  if (tempC < TIRE_OPTIMAL_LOW_C) {
    const t = Math.max(0, (tempC - TIRE_AMBIENT_C) / (TIRE_OPTIMAL_LOW_C - TIRE_AMBIENT_C));
    return 0.72 + 0.28 * Math.min(1, t);
  }
  if (tempC > TIRE_OPTIMAL_HIGH_C) {
    const over = Math.min(1, (tempC - TIRE_OPTIMAL_HIGH_C) / 45);
    return 1 - 0.3 * over;
  }
  return 1;
}

export class VehicleDynamics {
  readonly chassis: CANNON.Body;
  readonly config: VehicleConfig;
  readonly wheels: WheelRuntime[] = [];

  rpm = 0;
  gear = 1; // 0 = reverse, 1..N = forward gears (1-indexed for readability)
  shiftTimer = 0;
  engineLoadSmoothed = 0;
  currentSteerAngle = 0;
  lastThrottle = 0;
  wheelspinFx = 0; // 0..1 for particle/audio feedback
  speedKmh = 0;
  private currentGearRatioMag = 1;

  private tmpRay = { from: new CANNON.Vec3(), to: new CANNON.Vec3() };
  private raycastResult = new CANNON.RaycastResult();

  constructor(world: PhysicsWorld, config: VehicleConfig, start: CANNON.Vec3, heading = 0) {
    this.config = config;

    const half = new CANNON.Vec3(config.width / 2, config.height / 2, config.length / 2);
    const chassisShape = new CANNON.Box(half);
    this.chassis = new CANNON.Body({
      mass: config.mass,
      collisionFilterGroup: COLLISION_GROUPS.CHASSIS,
      collisionFilterMask: COLLISION_GROUPS.GROUND | COLLISION_GROUPS.PROPS | COLLISION_GROUPS.CHASSIS,
      linearDamping: 0.02,
      angularDamping: 0.35,
    });
    // Offset the collision box upward relative to the body origin (= center of
    // mass) so the CoM sits low near the floor, like a real race car's
    // chassis-mounted ballast/engine placement, while the box still spans the
    // full visible height of the car above it.
    const cogOffset = new CANNON.Vec3(0, config.height / 2 - config.cogHeight, 0);
    this.chassis.addShape(chassisShape, cogOffset);
    this.chassis.position.copy(start);
    // A small clearance above the track surface, not a real drop height -
    // the previous +0.5 margin meant every car fell half a meter and
    // slammed onto its suspension at the start of every single race,
    // visible as a launch bounce/tilt in exactly the first second or two.
    this.chassis.position.y += config.cogHeight + 0.08;
    this.chassis.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), heading);
    world.world.addBody(this.chassis);

    const hw = config.wheelbase / 2;
    const makeWheel = (
      x: number,
      z: number,
      isFront: boolean,
      side: -1 | 1
    ): WheelRuntime => {
      const susp = isFront ? config.suspensionFront : config.suspensionRear;
      const tire = isFront ? config.tireFront : config.tireRear;
      return {
        connection: new CANNON.Vec3(x, -config.height / 2 + 0.12, z),
        radius: tire.radius,
        restLength: susp.restLength,
        travel: susp.travel,
        stiffness: susp.stiffness,
        damping: susp.damping,
        steer: isFront,
        drive:
          config.drivetrain === "AWD" ||
          (config.drivetrain === "RWD" && !isFront) ||
          (config.drivetrain === "FWD" && isFront),
        brakeMax: isFront ? config.brakes.maxTorqueFront : config.brakes.maxTorqueRear,
        isFront,
        side,
        suspensionLength: susp.restLength,
        prevSuspensionLength: susp.restLength,
        suspensionForce: 0,
        isGrounded: false,
        contactPoint: new CANNON.Vec3(),
        contactNormal: new CANNON.Vec3(0, 1, 0),
        surfaceGrip: 1,
        surfaceRolling: 1,
        angularVelocity: 0,
        steerAngle: 0,
        slipRatio: 0,
        slipAngle: 0,
        loadN: 0,
        tireTempC: TIRE_COLD_START_C,
        worldPosition: new CANNON.Vec3(),
        worldQuaternion: new CANNON.Quaternion(),
      };
    };

    this.wheels.push(makeWheel(-config.trackFront / 2, hw, true, -1)); // FL
    this.wheels.push(makeWheel(config.trackFront / 2, hw, true, 1)); // FR
    this.wheels.push(makeWheel(-config.trackRear / 2, -hw, false, -1)); // RL
    this.wheels.push(makeWheel(config.trackRear / 2, -hw, false, 1)); // RR

    this.rpm = config.engine.idleRpm;
  }

  private raycastWheel(world: PhysicsWorld, wheel: WheelRuntime) {
    const worldConn = new CANNON.Vec3();
    this.chassis.pointToWorldFrame(wheel.connection, worldConn);
    wheel.worldPosition.copy(worldConn);

    const upLocal = new CANNON.Vec3(0, 1, 0);
    const upWorld = new CANNON.Vec3();
    this.chassis.vectorToWorldFrame(upLocal, upWorld);

    const maxLen = wheel.restLength + wheel.travel + wheel.radius;
    this.tmpRay.from.copy(worldConn);
    this.tmpRay.to.set(
      worldConn.x - upWorld.x * maxLen,
      worldConn.y - upWorld.y * maxLen,
      worldConn.z - upWorld.z * maxLen
    );

    this.raycastResult.reset();
    const hit = world.world.raycastClosest(
      this.tmpRay.from,
      this.tmpRay.to,
      { collisionFilterMask: COLLISION_GROUPS.GROUND, skipBackfaces: true },
      this.raycastResult
    );

    wheel.prevSuspensionLength = wheel.suspensionLength;

    if (hit && this.raycastResult.body) {
      const dist = this.raycastResult.distance - wheel.radius;
      wheel.suspensionLength = Math.min(
        Math.max(dist, wheel.restLength - wheel.travel),
        wheel.restLength + wheel.travel
      );
      wheel.isGrounded = true;
      wheel.contactPoint.copy(this.raycastResult.hitPointWorld);
      wheel.contactNormal.copy(this.raycastResult.hitNormalWorld);
      const surf = (this.raycastResult.body as any).surface;
      wheel.surfaceGrip = surf ? surf.grip : 1;
      wheel.surfaceRolling = surf ? surf.rolling : 1;
    } else {
      wheel.suspensionLength = wheel.restLength + wheel.travel;
      wheel.isGrounded = false;
      wheel.contactNormal.set(0, 1, 0);
      wheel.surfaceGrip = 1;
      wheel.surfaceRolling = 1;
    }
  }

  private applySuspension(dt: number, wheel: WheelRuntime) {
    if (!wheel.isGrounded) {
      wheel.suspensionForce = 0;
      wheel.loadN = 0;
      return;
    }
    const compression = wheel.restLength - wheel.suspensionLength;
    const compressionVel = (wheel.prevSuspensionLength - wheel.suspensionLength) / dt;
    let force = compression * wheel.stiffness + compressionVel * wheel.damping;
    force = Math.max(0, force);
    wheel.suspensionForce = force;
    wheel.loadN = force;

    const relPoint = new CANNON.Vec3();
    wheel.contactPoint.vsub(this.chassis.position, relPoint);
    const forceVec = wheel.contactNormal.scale(force);
    this.chassis.applyForce(forceVec, relPoint);
  }

  private wheelBasis(wheel: WheelRuntime) {
    // Forward/right directions of the wheel projected onto the contact plane.
    const localForward = new CANNON.Vec3(0, 0, 1);
    const localRight = new CANNON.Vec3(1, 0, 0);
    if (wheel.steer) {
      const cos = Math.cos(wheel.steerAngle);
      const sin = Math.sin(wheel.steerAngle);
      localForward.set(sin, 0, cos);
      localRight.set(cos, 0, -sin);
    }
    const forward = new CANNON.Vec3();
    const right = new CANNON.Vec3();
    this.chassis.vectorToWorldFrame(localForward, forward);
    this.chassis.vectorToWorldFrame(localRight, right);

    // Project onto the contact plane defined by contactNormal.
    const n = wheel.contactNormal;
    const fDotN = forward.dot(n);
    forward.x -= n.x * fDotN;
    forward.y -= n.y * fDotN;
    forward.z -= n.z * fDotN;
    forward.normalize();
    const rDotN = right.dot(n);
    right.x -= n.x * rDotN;
    right.y -= n.y * rDotN;
    right.z -= n.z * rDotN;
    right.normalize();
    return { forward, right };
  }

  private updateSteering(dt: number, input: VehicleInput) {
    const maxSteer = (this.config.maxSteerDeg * Math.PI) / 180;
    // Speed-sensitive steering: less lock authority at high speed for stability.
    const speedFactor = 1 / (1 + this.speedKmh / 210);
    const target = input.steer * maxSteer * (0.45 + 0.55 * speedFactor);
    const rate = 6.5; // rad/s steering rack speed
    const delta = target - this.currentSteerAngle;
    const maxDelta = rate * dt;
    this.currentSteerAngle += Math.max(-maxDelta, Math.min(maxDelta, delta));
    for (const w of this.wheels) {
      if (w.steer) w.steerAngle = this.currentSteerAngle;
    }
  }

  private engineAndDrivetrain(dt: number, input: VehicleInput) {
    const cfg = this.config;
    const driven = this.wheels.filter((w) => w.drive);
    const avgDrivenSpin =
      driven.reduce((s, w) => s + Math.abs(w.angularVelocity), 0) / Math.max(1, driven.length);

    const ratio =
      this.gear === 0
        ? -cfg.gearbox.reverseRatio
        : cfg.gearbox.ratios[Math.min(this.gear - 1, cfg.gearbox.ratios.length - 1)];
    const wheelRpmEquiv = (avgDrivenSpin * 60) / (2 * Math.PI);
    const wheelEquivRpm = Math.abs(ratio) * cfg.gearbox.finalDrive * wheelRpmEquiv;
    // Below the speed where direct-drive wheel RPM would reach idle, model a
    // slipping clutch: the engine is free to rev under throttle (still
    // delivering that RPM's torque to the wheel) rather than being silently
    // capped at idle torque, which is how a real launch/low-speed pull works.
    let targetRpm: number;
    if (wheelEquivRpm >= cfg.engine.idleRpm) {
      targetRpm = wheelEquivRpm;
    } else {
      targetRpm = cfg.engine.idleRpm + input.throttle * (cfg.engine.redline - cfg.engine.idleRpm) * 0.6;
    }
    targetRpm = Math.min(Math.max(cfg.engine.idleRpm, targetRpm), cfg.engine.hardCutRpm);
    const maxRpmRatePerSec = 9000;
    const dRpm = Math.max(
      -maxRpmRatePerSec * dt,
      Math.min(maxRpmRatePerSec * dt, targetRpm - this.rpm)
    );
    this.rpm = Math.min(Math.max(cfg.engine.idleRpm, this.rpm + dRpm), cfg.engine.hardCutRpm);

    // Autobox shifting with hysteresis.
    if (input.autoGear && this.gear >= 1) {
      this.shiftTimer = Math.max(0, this.shiftTimer - dt);
      if (this.shiftTimer <= 0) {
        if (this.rpm > cfg.gearbox.shiftUpRpm && this.gear < cfg.gearbox.ratios.length) {
          this.gear++;
          this.shiftTimer = cfg.gearbox.shiftTimeSec;
        } else if (this.rpm < cfg.gearbox.shiftDownRpm && this.gear > 1 && input.throttle > 0.05) {
          this.gear--;
          this.shiftTimer = cfg.gearbox.shiftTimeSec;
        }
      }
    }

    const inShift = this.shiftTimer > 0;
    // Off-throttle, a real engine doesn't freewheel - compression and pumping
    // losses push back through the drivetrain (why lifting off mid-corner
    // tightens the line, and why downshifting a real car slows it down).
    // Blend smoothly from full engine torque at full throttle to a braking
    // torque (scaled off the same RPM-dependent curve, so it's stronger
    // high in the rev range) at zero throttle, rather than just cutting to
    // nothing the instant the pedal is lifted.
    const peakTorqueAtRpm = torqueAt(cfg.engine.curve, this.rpm);
    const engineBrakeTorque = -peakTorqueAtRpm * 0.12;
    const engineTorque = inShift
      ? 0
      : peakTorqueAtRpm * input.throttle + engineBrakeTorque * (1 - input.throttle);
    let wheelTorqueTotal =
      (engineTorque * Math.abs(ratio) * cfg.gearbox.finalDrive * cfg.gearbox.efficiency) *
      Math.sign(ratio || 1);

    // Simple traction control: cut torque if driven wheels are spinning much
    // faster than chassis speed suggests.
    if (cfg.aids.tractionControl && driven.length > 0) {
      const worstSlip = Math.max(...driven.map((w) => Math.abs(w.slipRatio)));
      if (worstSlip > 0.25) {
        const cut = Math.min(0.85, (worstSlip - 0.25) * 2.2);
        wheelTorqueTotal *= 1 - cut;
      }
    }

    this.wheelspinFx = Math.min(
      1,
      driven.reduce((m, w) => Math.max(m, Math.abs(w.slipRatio)), 0)
    );

    if (driven.length > 0) {
      const perWheel = wheelTorqueTotal / driven.length;
      for (const w of driven) (w as any)._driveTorque = perWheel;
    }
    for (const w of this.wheels) if (!w.drive) (w as any)._driveTorque = 0;
    this.currentGearRatioMag = Math.abs(ratio) * cfg.gearbox.finalDrive;
  }

  private integrateWheel(dt: number, wheel: WheelRuntime, input: VehicleInput) {
    const cfg = this.config;
    const tire = wheel.isFront ? cfg.tireFront : cfg.tireRear;
    const { forward, right } = this.wheelBasis(wheel);

    const contactVel = new CANNON.Vec3();
    if (wheel.isGrounded) {
      this.chassis.getVelocityAtWorldPoint(wheel.contactPoint, contactVel);
    }
    const vForward = contactVel.dot(forward);
    const vRight = contactVel.dot(right);
    this.speedKmh = this.chassis.velocity.length() * 3.6;

    const wheelSurfaceSpeed = wheel.angularVelocity * wheel.radius;

    let slipRatio = 0;
    const denom = Math.max(Math.abs(vForward), 1.5);
    slipRatio = (wheelSurfaceSpeed - vForward) / denom;
    slipRatio = Math.max(-1.5, Math.min(1.5, slipRatio));

    let slipAngle = 0;
    const speedForAngle = Math.max(Math.hypot(vForward, vRight), 0.6);
    slipAngle = Math.atan2(vRight, speedForAngle);
    wheel.slipRatio = slipRatio;
    wheel.slipAngle = slipAngle;

    // --- Drive / brake torque acting on wheel spin ---
    const driveTorque = wheel.isGrounded ? (wheel as any)._driveTorque || 0 : 0;
    let brakeInput = input.brake;
    if (!wheel.isFront && input.handbrake > 0) {
      brakeInput = Math.max(brakeInput, input.handbrake);
    }
    let brakeTorqueMag = brakeInput * wheel.brakeMax;
    if (cfg.aids.abs && Math.abs(slipRatio) > 0.35 && wheel.isGrounded) {
      brakeTorqueMag *= 0.35;
    }
    const spinSign = Math.sign(wheel.angularVelocity) || 1;
    const brakeTorque = wheel.isGrounded ? -spinSign * brakeTorqueMag : 0;

    // --- Tire forces (simplified combined-slip brush/Pacejka-like model) ---
    let fx = 0;
    let fy = 0;
    if (wheel.isGrounded && wheel.loadN > 1) {
      // Real tires don't gain friction linearly with load - the friction
      // coefficient itself falls off as load rises above the tire's nominal
      // rating, and rises as load drops below it. This is what makes weight
      // transfer actually cost total grip in a hard corner rather than just
      // redistributing it for free.
      const loadRatio = wheel.loadN / tire.nominalLoad;
      const muLoadFactor = Math.max(0.55, 1 - tire.loadSensitivity * (loadRatio - 1));
      const tempFactor = tireTempGripFactor(wheel.tireTempC);
      const mu = tire.peakMu * wheel.surfaceGrip * muLoadFactor * tempFactor;
      const fzNorm = wheel.loadN;
      // Brush-tire style: raw stiffness * slip * load, saturating at the
      // friction-ellipse limit below. Stiffness coefficients are calibrated so
      // peak grip lands around 8-15% slip ratio / 6-10 deg slip angle.
      const fx0 = tire.longStiffness * slipRatio * fzNorm;
      const fy0 = -tire.latStiffness * slipAngle * fzNorm;
      const fMax = mu * fzNorm;
      const mag = Math.hypot(fx0, fy0);
      if (mag > fMax && mag > 0.001) {
        const scale = fMax / mag;
        fx = fx0 * scale;
        fy = fy0 * scale;
      } else {
        fx = fx0;
        fy = fy0;
      }
      // Rolling resistance opposes forward motion at low slip.
      const rr = tire.rollingResistance * wheel.surfaceRolling * fzNorm;
      fx -= Math.sign(vForward) * Math.min(rr, Math.abs(fx0) * 0.15 + rr);

      // Slip energy heats the tire; more load means more contact-patch
      // friction work for the same slip. Heating only happens while the
      // tire is actually loaded and sliding - just rolling along barely
      // warms it at all, same as a real tire needs real cornering/braking
      // load to come up to temperature.
      const slipHeat = (Math.abs(slipRatio) * 55 + Math.abs(slipAngle) * 140) * (fzNorm / tire.nominalLoad);
      wheel.tireTempC += slipHeat * dt;
    }
    // Cooling runs regardless of ground contact - airflow past an airborne
    // or barely-loaded tire still carries heat away, just as it does when
    // it's planted but not sliding.
    const airflowCooling = 0.015 + Math.min(0.05, this.speedKmh / 2200);
    wheel.tireTempC -= (wheel.tireTempC - TIRE_AMBIENT_C) * airflowCooling * dt * 60;
    wheel.tireTempC = Math.max(TIRE_AMBIENT_C, Math.min(160, wheel.tireTempC));

    if (wheel.isGrounded) {
      const forceVec = new CANNON.Vec3(
        forward.x * fx + right.x * fy,
        forward.y * fx + right.y * fy,
        forward.z * fx + right.z * fy
      );
      const relPoint = new CANNON.Vec3();
      wheel.contactPoint.vsub(this.chassis.position, relPoint);
      this.chassis.applyForce(forceVec, relPoint);
    }

    // --- Wheel spin integration ---
    // Driven wheels also carry the engine/gearbox inertia reflected through the
    // current gear ratio (I_effective = I_engine * ratio^2); without this a light
    // wheel spins up near-instantly under full engine torque, causing unrealistic
    // launch wheelspin. Split evenly across driven wheels (open-diff assumption).
    const drivenCount = cfg.drivetrain === "AWD" ? 4 : 2;
    const reflectedInertia = wheel.drive
      ? (cfg.engine.inertia * this.currentGearRatioMag * this.currentGearRatioMag) / drivenCount
      : 0;
    const wheelInertia = 0.6 + tire.radius * 1.2 + reflectedInertia;
    const reactionTorque = wheel.isGrounded ? -fx * wheel.radius : 0;
    const angAccel = (driveTorque + brakeTorque + reactionTorque) / wheelInertia;
    wheel.angularVelocity += angAccel * dt;

    // Free-spinning wheels off the ground slowly settle toward zero relative spin.
    if (!wheel.isGrounded) {
      wheel.angularVelocity *= 1 - Math.min(1, 0.6 * dt);
    }
  }

  step(world: PhysicsWorld, dt: number, input: VehicleInput) {
    this.updateSteering(dt, input);
    for (const w of this.wheels) this.raycastWheel(world, w);
    for (const w of this.wheels) this.applySuspension(dt, w);

    this.engineAndDrivetrain(dt, input);
    for (const w of this.wheels) this.integrateWheel(dt, w, input);

    this.applyAero();
    this.applyRollPitchStability(dt);
  }

  /** A real chassis resists tipping over far more than cannon-es's generic
   * rigid-body damping alone gives it - a proper fix would model the
   * suspension's geometric anti-roll resistance directly, but short of
   * that, this damps roll (rotation about the forward axis) and pitch
   * (about the right axis) harder than the body's general angular
   * damping, while leaving yaw (steering/drift rotation about the up
   * axis) untouched, so the car stops unrealistically tumbling/flipping
   * off bumps and launches without feeling deadened in a normal slide.
   * The decay is expressed as "fraction of roll/pitch spin left after a
   * full second" and converted to a per-substep factor via dt, rather
   * than a flat per-step multiplier - this runs once per fixed 1/120s
   * substep, and a flat 0.8-ish multiplier at 120Hz would kill all body
   * roll almost instantly instead of calming it over a few tenths of a
   * second. */
  private applyRollPitchStability(dt: number) {
    const local = new CANNON.Vec3();
    this.chassis.vectorToLocalFrame(this.chassis.angularVelocity, local);
    const remainingPerSecond = 0.12;
    const k = Math.pow(remainingPerSecond, dt);
    local.x *= k;
    local.z *= k;
    const worldAgain = new CANNON.Vec3();
    this.chassis.vectorToWorldFrame(local, worldAgain);
    this.chassis.angularVelocity.copy(worldAgain);
  }

  private applyAero() {
    const cfg = this.config;
    const v = this.chassis.velocity;
    const speed = v.length();
    if (speed < 0.5) return;
    const rho = 1.2;
    const dragMag = 0.5 * rho * cfg.aero.dragCoeff * cfg.aero.frontalArea * speed * speed;
    const dragDir = v.clone();
    dragDir.normalize();
    const dragForce = dragDir.scale(-dragMag);
    this.chassis.applyForce(dragForce, new CANNON.Vec3());

    const front = this.wheels[0].isGrounded || this.wheels[1].isGrounded;
    const rear = this.wheels[2].isGrounded || this.wheels[3].isGrounded;
    const downUnit = new CANNON.Vec3();
    this.chassis.vectorToWorldFrame(new CANNON.Vec3(0, -1, 0), downUnit);

    if (front) {
      const dfF = cfg.aero.frontDownforceCoeff * speed * speed * 0.5;
      const pt = new CANNON.Vec3();
      this.chassis.pointToWorldFrame(new CANNON.Vec3(0, 0, cfg.wheelbase / 2), pt);
      const rel = new CANNON.Vec3();
      pt.vsub(this.chassis.position, rel);
      this.chassis.applyForce(downUnit.scale(dfF), rel);
    }
    if (rear) {
      const dfR = cfg.aero.rearDownforceCoeff * speed * speed * 0.5;
      const pt = new CANNON.Vec3();
      this.chassis.pointToWorldFrame(new CANNON.Vec3(0, 0, -cfg.wheelbase / 2), pt);
      const rel = new CANNON.Vec3();
      pt.vsub(this.chassis.position, rel);
      this.chassis.applyForce(downUnit.scale(dfR), rel);
    }
  }

  reset(position: CANNON.Vec3, heading: number) {
    this.chassis.position.copy(position);
    this.chassis.position.y += this.config.cogHeight + 0.08;
    this.chassis.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), heading);
    this.chassis.velocity.set(0, 0, 0);
    this.chassis.angularVelocity.set(0, 0, 0);
    this.gear = 1;
    this.rpm = this.config.engine.idleRpm;
    for (const w of this.wheels) w.angularVelocity = 0;
  }
}
