import * as THREE from "three";
import type { TrackDefinition } from "../tracks/TrackGenerator";
import type { VehicleDynamics, VehicleInput } from "./VehicleDynamics";

/**
 * Pure-pursuit line follower with curvature-based speed targeting: steers
 * toward a look-ahead point on the track centerline (distance scales with
 * speed) and throttles/brakes toward a safe corner speed estimated from
 * upcoming curvature (v = sqrt(mu*g/curvature)). Used for the in-game
 * autopilot toggle, AI opponents, and for generating demo/gameplay footage.
 *
 * Tuned conservative: the curvature braking scan starts close to the car and
 * runs out to a braking-distance horizon (not tied to the steering
 * look-ahead), with a lower speed-target safety margin and earlier/stronger
 * braking - an earlier, more aggressive tuning would clip tight corners just
 * past the steering target and flip the car.
 */
export class Autopilot {
  private lastIndex = 0;
  private readonly metersPerSample: number;
  private readonly track: TrackDefinition;
  /** 0..1 multiplier on the speed target, for giving AI opponents a skill spread. */
  skill: number;
  /** Signed distance (m, along track-right) from centerline the car starts
   * at on the grid. Blended out over launchMergeTime so a car starting on
   * the far side of the road doesn't cut diagonally across the whole track
   * width toward the centerline in the opening seconds - with several cars
   * doing that at once from a standing start, their paths cross and they
   * collide almost immediately. */
  private startLateralOffset: number;
  private elapsed = 0;
  private readonly launchMergeTime = 3.5;

  constructor(track: TrackDefinition, skill = 1, startLateralOffset = 0) {
    this.track = track;
    this.metersPerSample = track.lengthMeters / track.centerline.length;
    this.skill = skill;
    this.startLateralOffset = startLateralOffset;
  }

  private findNearestIndex(pos: THREE.Vector3): number {
    const n = this.track.centerline.length;
    let best = this.lastIndex;
    let bestDist = Infinity;
    const window = 30;
    for (let k = -window; k <= window; k++) {
      const idx = (((this.lastIndex + k) % n) + n) % n;
      const d = this.track.centerline[idx].distanceToSquared(pos);
      if (d < bestDist) {
        bestDist = d;
        best = idx;
      }
    }
    return best;
  }

  private curvatureAt(i: number): number {
    const n = this.track.centerline.length;
    const a = this.track.centerline[(i - 3 + n) % n];
    const b = this.track.centerline[i];
    const c = this.track.centerline[(i + 3) % n];
    const t0 = new THREE.Vector3().subVectors(b, a).normalize();
    const t1 = new THREE.Vector3().subVectors(c, b).normalize();
    const cross = new THREE.Vector3().crossVectors(t0, t1);
    const ds = Math.max(1, b.distanceTo(a) + c.distanceTo(b));
    return Math.abs(cross.y) / (ds / 2);
  }

  getNearestIndex(): number {
    return this.lastIndex;
  }

  update(
    vehicle: VehicleDynamics,
    dt = 1 / 120,
    nearbyCars: { position: THREE.Vector3; speedMs: number }[] = []
  ): VehicleInput {
    this.elapsed += dt;
    const p = vehicle.chassis.position;
    const pos = new THREE.Vector3(p.x, p.y, p.z);
    this.lastIndex = this.findNearestIndex(pos);
    const n = this.track.centerline.length;

    const speedMs = (vehicle.speedKmh * 1000) / 3600;
    const lookAheadDist = Math.max(7, Math.min(42, 7 + speedMs * 1.05));
    const stepsAhead = Math.max(1, Math.round(lookAheadDist / this.metersPerSample));
    const targetIdx = (this.lastIndex + stepsAhead) % n;
    const mergeT = Math.min(1, this.elapsed / this.launchMergeTime);
    const remainingOffset = this.startLateralOffset * (1 - mergeT);
    const targetPoint = this.track.centerline[targetIdx]
      .clone()
      .addScaledVector(this.track.rightVectors[targetIdx], remainingOffset);

    const q = vehicle.chassis.quaternion;
    const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
    const toTarget = new THREE.Vector3().subVectors(targetPoint, pos);
    const dz = toTarget.dot(forward);
    const dx = toTarget.dot(right);
    const ld = Math.max(1, Math.hypot(dx, dz));
    const curvatureToTarget = (2 * dx) / (ld * ld);
    const desiredWheelAngle = Math.atan(vehicle.config.wheelbase * curvatureToTarget);
    const maxSteerRad = (vehicle.config.maxSteerDeg * Math.PI) / 180;
    let steer = Math.max(-1, Math.min(1, (desiredWheelAngle / maxSteerRad) * 1.7));

    // Opponent awareness: pure-pursuit on its own only ever follows the
    // track line, so an AI car ahead that's braking or going slower gets
    // rear-ended rather than let past or followed at a safe gap. Find the
    // closest car ahead in roughly this car's own lane and (a) cap the
    // speed target to its pace rather than outrunning it, (b) nudge the
    // steering sideways, away from it, so a gap on either side is used
    // for an overtake instead of just sitting on its bumper.
    let blockerSpeedMs: number | null = null;
    let avoidSteerBias = 0;
    for (const other of nearbyCars) {
      const toOther = new THREE.Vector3().subVectors(other.position, pos);
      const fAhead = toOther.dot(forward);
      const rOffset = toOther.dot(right);
      if (fAhead > 0.5 && fAhead < 14 && Math.abs(rOffset) < 2.1) {
        const closeness = Math.max(0, 1 - fAhead / 14);
        if (blockerSpeedMs === null || other.speedMs < blockerSpeedMs) blockerSpeedMs = other.speedMs;
        avoidSteerBias += (rOffset >= 0 ? -1 : 1) * closeness * 0.3;
      }
    }
    steer = Math.max(-1, Math.min(1, steer + avoidSteerBias));

    // Scan curvature from close-in out to a braking-distance horizon so a
    // tight corner just beyond the steering look-ahead is still caught in
    // time to brake for, rather than only sampling near the look-ahead point.
    let maxCurv = 0;
    const scanStep = Math.max(1, Math.round(5 / this.metersPerSample));
    const scanSamples = 16;
    for (let k = 0; k <= scanSamples; k++) {
      const idx = (this.lastIndex + scanStep * k) % n;
      maxCurv = Math.max(maxCurv, this.curvatureAt(idx));
    }
    const muEff = vehicle.config.tireRear.peakMu * 0.62;
    const gravity = 9.81;
    const topSpeedMs = vehicle.config.topSpeedHint / 3.6;
    let targetSpeed = maxCurv > 0.0006 ? Math.sqrt((muEff * gravity) / maxCurv) : topSpeedMs;
    targetSpeed = Math.max(9, Math.min(topSpeedMs, targetSpeed)) * this.skill;
    // Keep the opening-seconds pace modest while cars are still merging off
    // their grid slots, so a crossing path is a slow nudge, not a t-bone.
    if (mergeT < 1) targetSpeed = Math.min(targetSpeed, 16 + mergeT * 14);
    if (blockerSpeedMs !== null) {
      targetSpeed = Math.min(targetSpeed, Math.max(4, blockerSpeedMs - 0.5));
    }

    let throttle = 0;
    let brake = 0;
    if (speedMs < targetSpeed - 2.5) {
      throttle = 1;
    } else if (speedMs > targetSpeed + 1.2) {
      brake = Math.max(0, Math.min(1, (speedMs - targetSpeed) / 9));
    } else {
      throttle = 0.4;
    }

    return { throttle, brake, steer, handbrake: 0, autoGear: true };
  }
}
