import * as CANNON from "cannon-es";

export const COLLISION_GROUPS = {
  GROUND: 1,
  CHASSIS: 2,
  PROPS: 4,
};

export interface SurfaceInfo {
  name: "asphalt" | "curb" | "dirt" | "gravel" | "grass" | "sand";
  grip: number; // multiplier applied to tire friction
  rolling: number; // rolling resistance multiplier
  bumpiness: number; // vertical noise amplitude (m) fed into suspension for feel
}

export const SURFACES: Record<SurfaceInfo["name"], SurfaceInfo> = {
  asphalt: { name: "asphalt", grip: 1.0, rolling: 1.0, bumpiness: 0.0015 },
  curb: { name: "curb", grip: 0.92, rolling: 1.05, bumpiness: 0.02 },
  dirt: { name: "dirt", grip: 0.62, rolling: 1.6, bumpiness: 0.035 },
  gravel: { name: "gravel", grip: 0.52, rolling: 1.9, bumpiness: 0.045 },
  grass: { name: "grass", grip: 0.4, rolling: 2.4, bumpiness: 0.05 },
  sand: { name: "sand", grip: 0.35, rolling: 3.2, bumpiness: 0.03 },
};

/** Physics bodies tagged with a surface so the tire model can read grip on hit. */
export interface SurfaceTaggedBody extends CANNON.Body {
  surface?: SurfaceInfo;
}

/**
 * Thin wrapper around a cannon-es World tuned for vehicle simulation:
 * fixed timestep stepping, generous solver iterations for stable high-speed
 * contacts, and helper factories for surface-tagged static geometry.
 */
export class PhysicsWorld {
  readonly world: CANNON.World;
  readonly fixedTimeStep = 1 / 120;
  private accumulator = 0;
  readonly maxSubSteps = 6;

  constructor() {
    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = false;
    const solver = this.world.solver as CANNON.GSSolver;
    solver.iterations = 10;
    solver.tolerance = 0.001;
    this.world.defaultContactMaterial.friction = 0.3;
    this.world.defaultContactMaterial.restitution = 0.0;
    this.world.defaultContactMaterial.contactEquationStiffness = 1e8;
    this.world.defaultContactMaterial.contactEquationRelaxation = 3;
  }

  addGroundBody(
    shape: CANNON.Shape,
    surface: SurfaceInfo,
    position?: CANNON.Vec3,
    quaternion?: CANNON.Quaternion
  ): SurfaceTaggedBody {
    const body: SurfaceTaggedBody = new CANNON.Body({
      mass: 0,
      shape,
      collisionFilterGroup: COLLISION_GROUPS.GROUND,
      collisionFilterMask: COLLISION_GROUPS.CHASSIS | COLLISION_GROUPS.PROPS,
    });
    if (position) body.position.copy(position);
    if (quaternion) body.quaternion.copy(quaternion);
    body.surface = surface;
    this.world.addBody(body);
    return body;
  }

  /** Fixed-step accumulator so physics is decoupled from render framerate. */
  step(dt: number, substep: (fixedDt: number) => void) {
    this.accumulator += Math.min(dt, 0.25);
    let steps = 0;
    while (this.accumulator >= this.fixedTimeStep && steps < this.maxSubSteps) {
      substep(this.fixedTimeStep);
      this.world.step(this.fixedTimeStep);
      this.accumulator -= this.fixedTimeStep;
      steps++;
    }
  }
}
