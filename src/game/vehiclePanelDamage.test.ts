import test from 'node:test';
import assert from 'node:assert/strict';

import { metersXZToLatLng } from './geo';
import { resolveCollisions } from './physics';
import type { Vehicle } from './types';
import {
  HOOD_OPEN_MAX_RAD,
  HOOD_REST_MIN_RAD,
  STRONG_PANEL_IMPACT_MPS,
  TRUNK_REST_MIN_RAD,
  applyVehiclePanelImpact,
  classifyVehicleContactZone,
  resetVehiclePanelDamage,
  stepVehicleHoodTrunkPhysics,
} from './vehiclePanelDamage';
import { createInitialPedestrians, createInitialPlayer, createInitialVehicles } from './worldInit';

function makeTestVehicle(
  baseList: Vehicle[],
  kind: Vehicle['kind'],
  id: string,
  x: number,
  z: number,
  heading = 0,
  speed = 0
): Vehicle {
  const template = baseList.find((v) => v.kind === kind)!;
  const ll = metersXZToLatLng(x, z);
  const v: Vehicle = {
    ...template,
    id,
    lat: ll.lat,
    lng: ll.lng,
    heading,
    speed,
    lateralSpeed: 0,
    steerAngle: 0,
    pitchImpulse: 0,
    rollAngle: 0,
    yawVel: 0,
    occupiedBy: 'none',
    hp: template.maxHp,
    frontDamage: 0,
    rearDamage: 0,
    sideDamage: 0,
    leftSideDamage: 0,
    rightSideDamage: 0,
    hoodDamaged: false,
    trunkDamaged: false,
    leftDoorDamaged: false,
    rightDoorDamaged: false,
    hoodAngle: 0,
    hoodVel: 0,
    trunkAngle: 0,
    trunkVel: 0,
  };
  return v;
}

test('panel damage requires a strong impact and isolates front hood, rear trunk, left door, and right door', () => {
  const baseVehs = createInitialVehicles();

  // 1. Light front bump stays intact
  const lightCar = makeTestVehicle(baseVehs, 'sedan', 'veh-light', 0, 0);
  applyVehiclePanelImpact(lightCar, 'front', 1, 5.2);
  assert.equal(Boolean(lightCar.hoodDamaged), false, 'light front bump must not pop the hood');
  assert.equal(Boolean(lightCar.trunkDamaged), false);
  assert.equal(Boolean(lightCar.leftDoorDamaged), false);
  assert.equal(Boolean(lightCar.rightDoorDamaged), false);

  // 2. Strong front impact activates ONLY hoodDamaged
  const frontCar = makeTestVehicle(baseVehs, 'sedan', 'veh-front', 0, 0);
  applyVehiclePanelImpact(frontCar, 'front', 1, STRONG_PANEL_IMPACT_MPS + 4.5);
  assert.equal(Boolean(frontCar.hoodDamaged), true);
  assert.ok((frontCar.hoodAngle ?? 0) > 0.1);
  assert.equal(Boolean(frontCar.trunkDamaged), false);
  assert.equal(Boolean(frontCar.leftDoorDamaged), false);
  assert.equal(Boolean(frontCar.rightDoorDamaged), false);

  // 3. Strong rear impact activates ONLY trunkDamaged
  const rearCar = makeTestVehicle(baseVehs, 'suv', 'veh-rear', 0, 0);
  applyVehiclePanelImpact(rearCar, 'rear', -1, STRONG_PANEL_IMPACT_MPS + 3.0);
  assert.equal(Boolean(rearCar.trunkDamaged), true);
  assert.ok((rearCar.trunkAngle ?? 0) > 0.1);
  assert.equal(Boolean(rearCar.hoodDamaged), false);
  assert.equal(Boolean(rearCar.leftDoorDamaged), false);
  assert.equal(Boolean(rearCar.rightDoorDamaged), false);

  // 4. Strong left-side (-Z) impact activates ONLY leftDoorDamaged
  const leftCar = makeTestVehicle(baseVehs, 'taxi', 'veh-left', 0, 0);
  applyVehiclePanelImpact(leftCar, 'side', -1, STRONG_PANEL_IMPACT_MPS + 2.5);
  assert.equal(Boolean(leftCar.leftDoorDamaged), true);
  assert.equal(Boolean(leftCar.rightDoorDamaged), false);
  assert.equal(Boolean(leftCar.hoodDamaged), false);
  assert.equal(Boolean(leftCar.trunkDamaged), false);

  // 5. Strong right-side (+Z) impact activates ONLY rightDoorDamaged
  const rightCar = makeTestVehicle(baseVehs, 'police', 'veh-right', 0, 0);
  applyVehiclePanelImpact(rightCar, 'side', 1, STRONG_PANEL_IMPACT_MPS + 2.5);
  assert.equal(Boolean(rightCar.rightDoorDamaged), true);
  assert.equal(Boolean(rightCar.leftDoorDamaged), false);
  assert.equal(Boolean(rightCar.hoodDamaged), false);
  assert.equal(Boolean(rightCar.trunkDamaged), false);

  // 6. Motorcycles never deform car panels
  const moto = makeTestVehicle(baseVehs, 'moto', 'veh-moto', 0, 0);
  applyVehiclePanelImpact(moto, 'front', 1, 24);
  applyVehiclePanelImpact(moto, 'side', -1, 24);
  assert.equal(Boolean(moto.hoodDamaged), false);
  assert.equal(Boolean(moto.leftDoorDamaged), false);

  // 7. Reset clears all panel states cleanly
  resetVehiclePanelDamage(frontCar);
  assert.equal(Boolean(frontCar.hoodDamaged), false);
  assert.equal(frontCar.hoodAngle, 0);
  assert.equal(frontCar.frontDamage, 0);
});

test('classifyVehicleContactZone distinguishes front, rear, left (-Z), and right (+Z) accurately', () => {
  // Heading = 0 (+X forward, +Z right, -Z left), outwardHitDir points from car center toward obstacle
  const f = classifyVehicleContactZone(1.9, 0.1, 1, 0, 0, 4.2, 1.85);
  assert.equal(f.zone, 'front');

  const r = classifyVehicleContactZone(-1.9, -0.1, -1, 0, 0, 4.2, 1.85);
  assert.equal(r.zone, 'rear');

  const l = classifyVehicleContactZone(0.1, -0.9, 0, -1, 0, 4.2, 1.85);
  assert.equal(l.zone, 'side');
  assert.equal(l.sideSign, -1);

  const rt = classifyVehicleContactZone(0.1, 0.9, 0, 1, 0, 4.2, 1.85);
  assert.equal(rt.zone, 'side');
  assert.equal(rt.sideSign, 1);
});

test('damaged hood simulates aerodynamic wind lift at high speed and settles under gravity when stopped', () => {
  const baseVehs = createInitialVehicles();
  const car = makeTestVehicle(baseVehs, 'sedan', 'veh-aero-hood', 0, 0, 0, 29);
  applyVehiclePanelImpact(car, 'front', 1, 14);
  assert.equal(Boolean(car.hoodDamaged), true);

  // Drive fast forward: aerodynamic resistance lifts the unlatched hood upward
  let maxAngleAtSpeed = 0;
  for (let i = 0; i < 90; i++) {
    stepVehicleHoodTrunkPhysics(car, 1 / 60, i / 60);
    if ((car.hoodAngle ?? 0) > maxAngleAtSpeed) {
      maxAngleAtSpeed = car.hoodAngle ?? 0;
    }
  }
  assert.ok(
    maxAngleAtSpeed > 0.52 && maxAngleAtSpeed <= HOOD_OPEN_MAX_RAD + 1e-6,
    `expected fast airflow to lift hood substantially, got ${maxAngleAtSpeed.toFixed(3)}`
  );

  // Come to a stop: gravity pulls the hood back toward its slightly ajar deformed rest stop
  car.speed = 0;
  car.longAccel = 0;
  for (let i = 0; i < 160; i++) {
    stepVehicleHoodTrunkPhysics(car, 1 / 60, 2 + i / 60);
  }
  assert.ok(
    (car.hoodAngle ?? 1) <= HOOD_REST_MIN_RAD + 0.08,
    `expected stopped hood to settle near rest angle, got ${car.hoodAngle}`
  );
});

test('damaged trunk settles near rest stop when stationary and flutters/opens on acceleration', () => {
  const baseVehs = createInitialVehicles();
  const car = makeTestVehicle(baseVehs, 'sedan', 'veh-trunk-phys', 0, 0, 0, 0);
  applyVehiclePanelImpact(car, 'rear', 1, 13);
  assert.equal(Boolean(car.trunkDamaged), true);

  car.longAccel = 9.5;
  car.speed = 18;
  for (let i = 0; i < 50; i++) {
    stepVehicleHoodTrunkPhysics(car, 1 / 60, i / 60);
  }
  assert.ok((car.trunkAngle ?? 0) > TRUNK_REST_MIN_RAD + 0.08);
});

test('high-speed vehicle-vs-vehicle T-bone collision dents ONLY the struck side on victim and pops front hood on rammer', () => {
  const baseVehs = createInitialVehicles();
  const player = createInitialPlayer();
  const peds = createInitialPedestrians().slice(0, 2);

  // Rammer heading east (+X) at 24 m/s hitting right (+Z) door of stationary target heading north (-Z)
  const rammer = makeTestVehicle(baseVehs, 'suv', 'veh-rammer', 20 - 2.35, -36, 0, 24);
  rammer.occupiedBy = 'player';
  const victim = makeTestVehicle(baseVehs, 'sedan', 'veh-victim', 20, -36, -Math.PI / 2, 0);
  // Target heading = -PI/2 -> fwd=(0, -1), right=(+1, 0), left=(-1, 0).
  // Rammer is at x = 17.65 (-X from victim center x=20), so contact is on victim's LEFT (-Z local) side!

  resolveCollisions([rammer, victim], player, peds, 1 / 60);

  assert.equal(Boolean(rammer.hoodDamaged), true, 'rammer front hood must pop on 24 m/s crash');
  assert.equal(Boolean(rammer.trunkDamaged), false);
  assert.equal(Boolean(victim.leftDoorDamaged), true, 'victim struck on left flank must bend left door');
  assert.equal(Boolean(victim.rightDoorDamaged), false, 'victim untouched right door must stay pristine');
  assert.equal(Boolean(victim.hoodDamaged), false, 'victim hood must stay closed on side T-bone');
  assert.equal(Boolean(victim.trunkDamaged), false, 'victim trunk must stay closed on side T-bone');
});
