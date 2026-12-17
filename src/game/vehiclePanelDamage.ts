import type { Vehicle } from './types';

export type PanelImpactZone = 'front' | 'rear' | 'side';

/**
 * Minimum single-hit impact intensity (m/s, ~34 km/h direct hit) needed to immediately pop/deform a panel.
 * Light scrapes and minor bumps keep body panels pristine.
 */
export const STRONG_PANEL_IMPACT_MPS = 9.5;

/** Cumulative localized damage fallback if a vehicle suffers multiple medium-hard hits to the same zone */
export const PANEL_ACCUM_TRIGGER = 0.78;

export const HOOD_REST_MIN_RAD = 0.09;
export const HOOD_OPEN_MAX_RAD = 1.06;
export const TRUNK_REST_MIN_RAD = 0.10;
export const TRUNK_OPEN_MAX_RAD = 1.00;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashVehiclePhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) | 0;
  }
  return (Math.abs(h) % 628) * 0.01;
}

/**
 * Classifies an impact against a vehicle hull into ONLY the struck zone (`front` | `rear` | `side`)
 * and side (`-1` = left/driver side, `+1` = right/passenger side) using lever arm and outward
 * impact direction (pointing from vehicle center toward the struck obstacle).
 */
export function classifyVehicleContactZone(
  leverX: number,
  leverZ: number,
  outwardHitDirX: number,
  outwardHitDirZ: number,
  heading: number,
  lengthM: number,
  widthM: number
): { zone: PanelImpactZone; sideSign: -1 | 1 } {
  const fwdX = Math.cos(heading);
  const fwdZ = Math.sin(heading);
  const rightX = -fwdZ;
  const rightZ = fwdX;

  const halfL = Math.max(0.5, lengthM * 0.5);
  const halfW = Math.max(0.3, widthM * 0.5);

  const uF = clamp((leverX * fwdX + leverZ * fwdZ) / halfL, -1, 1);
  const uR = clamp((leverX * rightX + leverZ * rightZ) / halfW, -1, 1);

  const nF = clamp(outwardHitDirX * fwdX + outwardHitDirZ * fwdZ, -1, 1);
  const nR = clamp(outwardHitDirX * rightX + outwardHitDirZ * rightZ, -1, 1);

  const combinedF = nF * 0.62 + uF * 0.38;
  const combinedR = nR * 0.62 + uR * 0.38;

  const sideSign: -1 | 1 = combinedR < 0 ? -1 : 1;

  if (Math.abs(combinedF) >= Math.abs(combinedR) * 0.92 && Math.abs(uF) > 0.25) {
    return {
      zone: combinedF >= 0 ? 'front' : 'rear',
      sideSign,
    };
  }

  return {
    zone: 'side',
    sideSign,
  };
}

/**
 * Applies directional GTA 3D-era predefined panel damage to ONLY the impacted zone/side
 * when an impact exceeds the strong-impact threshold.
 */
export function applyVehiclePanelImpact(
  v: Vehicle,
  zone: PanelImpactZone,
  sideSign: -1 | 1,
  impactSpeedMps: number,
  damageDelta = 0
): void {
  const gain = damageDelta > 0 ? damageDelta : clamp(impactSpeedMps / 24, 0, 0.65);

  if (zone === 'front') {
    v.frontDamage = clamp(v.frontDamage + gain, 0, 1);
    if (v.kind === 'moto') return;
    if (impactSpeedMps >= STRONG_PANEL_IMPACT_MPS || v.frontDamage >= PANEL_ACCUM_TRIGGER) {
      const wasDamaged = Boolean(v.hoodDamaged);
      v.hoodDamaged = true;
      const popAngle = wasDamaged ? 0.12 : 0.18;
      v.hoodAngle = Math.max(v.hoodAngle ?? 0, popAngle);
      const kick = 2.0 + Math.min(3.8, Math.max(0, impactSpeedMps - 6) * 0.24);
      v.hoodVel = Math.max(v.hoodVel ?? 0, wasDamaged ? kick * 0.6 : kick);
    }
    return;
  }

  if (zone === 'rear') {
    v.rearDamage = clamp(v.rearDamage + gain, 0, 1);
    if (v.kind === 'moto') return;
    if (impactSpeedMps >= STRONG_PANEL_IMPACT_MPS || v.rearDamage >= PANEL_ACCUM_TRIGGER) {
      const wasDamaged = Boolean(v.trunkDamaged);
      v.trunkDamaged = true;
      const popAngle = wasDamaged ? 0.12 : 0.18;
      v.trunkAngle = Math.max(v.trunkAngle ?? 0, popAngle);
      const kick = 1.9 + Math.min(3.4, Math.max(0, impactSpeedMps - 6) * 0.22);
      v.trunkVel = Math.max(v.trunkVel ?? 0, wasDamaged ? kick * 0.6 : kick);
    }
    return;
  }

  // Side impact: strictly isolate left (-Z driver door) vs right (+Z passenger door)
  v.sideDamage = clamp(v.sideDamage + gain, 0, 1);
  if (v.kind === 'moto') return;

  if (sideSign < 0) {
    v.leftSideDamage = clamp((v.leftSideDamage ?? 0) + gain, 0, 1);
    if (impactSpeedMps >= STRONG_PANEL_IMPACT_MPS * 0.96 || v.leftSideDamage >= PANEL_ACCUM_TRIGGER) {
      v.leftDoorDamaged = true;
    }
  } else {
    v.rightSideDamage = clamp((v.rightSideDamage ?? 0) + gain, 0, 1);
    if (impactSpeedMps >= STRONG_PANEL_IMPACT_MPS * 0.96 || v.rightSideDamage >= PANEL_ACCUM_TRIGGER) {
      v.rightDoorDamaged = true;
    }
  }
}

/**
 * Resets all directional panel damage & hinge motion (used on vehicle spawn/recycle/respawn).
 */
export function resetVehiclePanelDamage(v: Vehicle): void {
  v.frontDamage = 0;
  v.rearDamage = 0;
  v.sideDamage = 0;
  v.leftSideDamage = 0;
  v.rightSideDamage = 0;
  v.hoodDamaged = false;
  v.trunkDamaged = false;
  v.leftDoorDamaged = false;
  v.rightDoorDamaged = false;
  v.hoodAngle = 0;
  v.hoodVel = 0;
  v.trunkAngle = 0;
  v.trunkVel = 0;
}

/**
 * Steps hinge kinematics for unlatched front hoods and rear trunks with:
 * - Aerodynamic air resistance pushing the open hood upward proportional to v^2 * cos(angle)
 * - Speed-scaled turbulent airflow flutter
 * - Gravity & weak deformed-hinge return when braking/stopped
 * - Longitudinal acceleration/braking inertia & suspension bump jolts
 */
export function stepVehicleHoodTrunkPhysics(v: Vehicle, dt: number, timeSec = 0): void {
  if (v.kind === 'moto' || dt <= 0) return;

  const stepDt = Math.min(0.05, dt);
  const fwdSpeed = v.speed;
  const absSpeed = Math.abs(fwdSpeed);
  const longAccel = clamp(v.longAccel ?? 0, -22, 22);
  const suspJolt = clamp(v.suspVel ?? 0, -4, 4);
  const phase = hashVehiclePhase(v.id);

  if (v.hoodDamaged) {
    let angle = clamp(v.hoodAngle ?? HOOD_REST_MIN_RAD, HOOD_REST_MIN_RAD, HOOD_OPEN_MAX_RAD);
    let vel = v.hoodVel ?? 0;

    // Oncoming air pushes upward underneath the unlatched hood (~ v^2 * projected frontal opening)
    const forwardAir = fwdSpeed > 0.5 ? fwdSpeed : 0;
    const aeroLift = 0.025 * forwardAir * forwardAir * Math.cos(angle * 0.72);
    // Reversing pushes air down onto the top face of an already-raised hood
    const reverseAirPush = fwdSpeed < -1.0 ? -0.011 * fwdSpeed * fwdSpeed * Math.sin(angle) : 0;
    // Turbulent wind buffeting at speed
    const flutter =
      forwardAir > 3.5
        ? Math.sin(timeSec * (11.5 + forwardAir * 0.58) + phase) *
          Math.min(3.4, 0.0052 * forwardAir * forwardAir)
        : 0;
    // Gravity pulls the hood downward toward the deformed rest stop
    const gravityTorque = -4.5 * Math.cos(angle);
    // Hard deceleration/braking pitches the hood forward/down; hard launch or bumps jostle it
    const inertiaTorque = -longAccel * 0.14 + suspJolt * 0.55;
    const dampingTorque = -3.35 * vel;

    const totalAccel = aeroLift + reverseAirPush + flutter + gravityTorque + inertiaTorque + dampingTorque;
    vel += totalAccel * stepDt;
    angle += vel * stepDt;

    if (angle <= HOOD_REST_MIN_RAD) {
      angle = HOOD_REST_MIN_RAD;
      if (vel < 0) vel = -vel * 0.26;
      if (Math.abs(vel) < 0.06) vel = 0;
    } else if (angle >= HOOD_OPEN_MAX_RAD) {
      angle = HOOD_OPEN_MAX_RAD;
      if (vel > 0) vel = -vel * 0.20;
    }

    v.hoodAngle = angle;
    v.hoodVel = vel;
  } else if (v.hoodAngle || v.hoodVel) {
    v.hoodAngle = 0;
    v.hoodVel = 0;
  }

  if (v.trunkDamaged) {
    let angle = clamp(v.trunkAngle ?? TRUNK_REST_MIN_RAD, TRUNK_REST_MIN_RAD, TRUNK_OPEN_MAX_RAD);
    let vel = v.trunkVel ?? 0;

    // Turbulent wake lift at forward speed + strong wind catch when reversing
    const wakeLift =
      fwdSpeed > 2.5
        ? 0.0085 * fwdSpeed * fwdSpeed * Math.cos(angle * 0.85) +
          Math.sin(timeSec * (10.2 + fwdSpeed * 0.5) + phase * 1.37) *
            Math.min(2.6, 0.0038 * fwdSpeed * fwdSpeed)
        : 0;
    const reverseLift = fwdSpeed < -1.2 ? 0.026 * fwdSpeed * fwdSpeed * Math.cos(angle * 0.72) : 0;
    const gravityTorque = -4.2 * Math.cos(angle);
    // Forward acceleration swings unlatched rear trunk lid open; braking slams it down
    const inertiaTorque = longAccel * 0.23 + suspJolt * 0.58 + (absSpeed > 18 ? 0.15 : 0);
    const dampingTorque = -3.25 * vel;

    const totalAccel = wakeLift + reverseLift + gravityTorque + inertiaTorque + dampingTorque;
    vel += totalAccel * stepDt;
    angle += vel * stepDt;

    if (angle <= TRUNK_REST_MIN_RAD) {
      angle = TRUNK_REST_MIN_RAD;
      if (vel < 0) vel = -vel * 0.25;
      if (Math.abs(vel) < 0.06) vel = 0;
    } else if (angle >= TRUNK_OPEN_MAX_RAD) {
      angle = TRUNK_OPEN_MAX_RAD;
      if (vel > 0) vel = -vel * 0.20;
    }

    v.trunkAngle = angle;
    v.trunkVel = vel;
  } else if (v.trunkAngle || v.trunkVel) {
    v.trunkAngle = 0;
    v.trunkVel = 0;
  }
}
