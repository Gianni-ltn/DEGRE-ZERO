import * as THREE from "three";

export type CameraMode = "chase" | "cockpit" | "hood" | "tv";

const MODES: CameraMode[] = ["chase", "cockpit", "hood", "tv"];

/** Smooth follow camera with speed-reactive FOV punch, used for the chase view,
 * plus fixed cockpit/hood mounts and a wide TV-style trackside cam. */
export class CameraRig {
  mode: CameraMode = "chase";
  private lookAt = new THREE.Vector3();
  private currentPos = new THREE.Vector3();
  private baseFov = 62;

  setMode(mode: CameraMode) {
    this.mode = mode;
  }

  cycle() {
    const i = MODES.indexOf(this.mode);
    this.mode = MODES[(i + 1) % MODES.length];
  }

  update(
    camera: THREE.PerspectiveCamera,
    chassisPos: THREE.Vector3,
    chassisQuat: THREE.Quaternion,
    speedKmh: number,
    dt: number,
    carHeight: number,
    carLength: number
  ) {
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(chassisQuat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(chassisQuat);

    if (this.mode === "chase") {
      const back = forward.clone().multiplyScalar(-1);
      const desired = chassisPos
        .clone()
        .addScaledVector(back, 8.5)
        .addScaledVector(new THREE.Vector3(0, 1, 0), 3.0);
      const lerpSpeed = 1 - Math.pow(0.0001, dt);
      this.currentPos.lerp(desired, lerpSpeed);
      camera.position.copy(this.currentPos);
      this.lookAt.lerp(chassisPos.clone().addScaledVector(forward, 3), lerpSpeed);
      camera.lookAt(this.lookAt);
      camera.fov = this.baseFov + Math.min(14, speedKmh / 22);
      camera.updateProjectionMatrix();
    } else if (this.mode === "cockpit") {
      // The car bodies are built as one solid lofted shell (no hollow cabin
      // cut out of it), so any point below the roofline sits inside solid
      // geometry - which is exactly what made this view clip into the
      // dashboard/windshield before. Mounted just above the highest roofline
      // across every discipline (rally's is the tallest, at H*0.8) instead,
      // close to the windshield rather than far forward like "hood", for a
      // driver-eye-adjacent vantage that's guaranteed to clear the body.
      const seat = chassisPos
        .clone()
        .addScaledVector(up, carHeight * 1.04)
        .addScaledVector(forward, carLength * 0.08);
      camera.position.copy(seat);
      const target = chassisPos
        .clone()
        .addScaledVector(up, carHeight * 0.35)
        .addScaledVector(forward, carLength * 3);
      camera.lookAt(target);
      camera.fov = 72;
      camera.updateProjectionMatrix();
    } else if (this.mode === "hood") {
      // Mounted high and well forward so it clears the cockpit/halo/roof
      // geometry across every vehicle silhouette (open-wheel halo, GT roofline,
      // stock-car cabin) instead of clipping into the body on some of them.
      const pos = chassisPos
        .clone()
        .addScaledVector(up, carHeight * 0.98)
        .addScaledVector(forward, carLength * 0.46);
      camera.position.copy(pos);
      const target = chassisPos
        .clone()
        .addScaledVector(up, carHeight * 0.3)
        .addScaledVector(forward, carLength * 3);
      camera.lookAt(target);
      camera.fov = 68;
      camera.updateProjectionMatrix();
    } else {
      // TV cam: wide static-feeling orbit that trails from a distance.
      const side = new THREE.Vector3(1, 0, 0).applyQuaternion(chassisQuat);
      const desired = chassisPos
        .clone()
        .addScaledVector(side, 14)
        .addScaledVector(new THREE.Vector3(0, 1, 0), 6)
        .addScaledVector(forward, -4);
      this.currentPos.lerp(desired, 1 - Math.pow(0.00005, dt));
      camera.position.copy(this.currentPos);
      camera.lookAt(chassisPos);
      camera.fov = 45;
      camera.updateProjectionMatrix();
    }
  }
}
