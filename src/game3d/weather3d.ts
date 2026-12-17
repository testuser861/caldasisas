import * as THREE from 'three';
import type { EffectiveRenderBudgets } from '../game/graphicsSettings';
import {
  computeSolarLightingState,
  SOLAR_START_HOURS,
  stepSolarTime,
  wrapSolarHours,
} from '../game/solarLighting';
import type { WeatherState } from '../game/types';

export interface Weather3DUpdateResult {
  nightAmount: number;
  rainAmount: number;
  environmentIntensity: number;
  exposure: number;
  unlitTintR: number;
  unlitTintG: number;
  unlitTintB: number;
  solarHours: number;
}

export interface Weather3DRig {
  update: (
    weather: WeatherState,
    cameraPos: THREE.Vector3,
    targetWorld: THREE.Vector3,
    dt: number,
    simDt?: number
  ) => Weather3DUpdateResult;
  syncShadowLight: (targetWorld: THREE.Vector3) => void;
  applyGraphicsSettings: (budgets: EffectiveRenderBudgets, isSoftwareGl: boolean) => void;
  setPrewarmVisibility: (active: boolean) => void;
  setSolarTimeHours: (hours: number) => void;
  getSolarTimeHours: () => number;
  dispose: () => void;
}

export function createWeather3DRig(
  scene: THREE.Scene,
  isSoftwareGl: boolean
): Weather3DRig {
  let solarHours = SOLAR_START_HOURS;
  const initialSolar = computeSolarLightingState(solarHours, {
    current: 'clear',
    next: 'clear',
    blend: 1,
    cycleTimer: 120,
    lightningFlash: 0,
    nextLightningDelay: 6,
  });

  // Atmospheric gradient sky dome with Sun, opposite Moon, and subtle night stars
  const skyGeo = new THREE.SphereGeometry(2200, 24, 16);
  const skyUniforms = {
    topColor: { value: new THREE.Color().setRGB(...initialSolar.skyTopRgb, THREE.SRGBColorSpace) },
    bottomColor: {
      value: new THREE.Color().setRGB(...initialSolar.skyHorizonRgb, THREE.SRGBColorSpace),
    },
    sunDir: {
      value: new THREE.Vector3(initialSolar.sunDir.x, initialSolar.sunDir.y, initialSolar.sunDir.z),
    },
    sunColor: { value: new THREE.Color().setRGB(...initialSolar.keyLightRgb, THREE.SRGBColorSpace) },
    sunGlow: { value: initialSolar.sunDiscIntensity },
    moonDir: {
      value: new THREE.Vector3(
        initialSolar.moonDir.x,
        initialSolar.moonDir.y,
        initialSolar.moonDir.z
      ),
    },
    moonGlow: { value: initialSolar.moonDiscIntensity },
    starAmount: { value: initialSolar.starVisibility },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 bottomColor;
      uniform vec3 sunDir;
      uniform vec3 sunColor;
      uniform float sunGlow;
      uniform vec3 moonDir;
      uniform float moonGlow;
      uniform float starAmount;
      varying vec3 vWorldDir;
      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;
        float t = pow(max(h, 0.0), 0.55);
        vec3 col = mix(bottomColor, topColor, t);

        float moonDiscMask = 0.0;
        if (moonGlow > 0.01) {
          vec3 mDir = normalize(moonDir);
          float muM = max(dot(dir, mDir), 0.0);
          moonDiscMask = smoothstep(0.9985, 0.9993, muM);
        }

        if (starAmount > 0.01 && h > 0.05) {
          vec3 grid = floor(dir * 165.0);
          float hash = fract(sin(dot(grid, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          if (hash > 0.9945) {
            vec3 cellCenter = normalize(grid + 0.5);
            float starDist = length(dir - cellCenter) * 165.0;
            float starSpark = smoothstep(0.32, 0.06, starDist) * smoothstep(0.05, 0.35, h);
            col += vec3(0.76, 0.85, 1.0) * starSpark * starAmount * 0.75 * (1.0 - moonDiscMask * moonGlow);
          }
        }

        if (sunGlow > 0.01) {
          float mu = max(dot(dir, normalize(sunDir)), 0.0);
          float halo = pow(mu, 14.0) * 0.42 + pow(mu, 96.0) * 0.65;
          float disc = smoothstep(0.9982, 0.9994, mu) * 1.35;
          col += sunColor * (halo + disc) * sunGlow;
        }

        if (moonGlow > 0.01) {
          vec3 mDir = normalize(moonDir);
          float muM = max(dot(dir, mDir), 0.0);
          float moonHalo = pow(muM, 340.0) * 0.09 + pow(muM, 1400.0) * 0.16;
          float maria = 0.86 + 0.14 * sin(dir.x * 260.0 + dir.z * 190.0) * cos(dir.y * 220.0);
          vec3 moonCol = vec3(0.74, 0.84, 1.0) * moonHalo + vec3(0.94, 0.96, 1.0) * (moonDiscMask * maria * 1.05);
          col += moonCol * moonGlow;
        }

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.matrixAutoUpdate = false;
  skyDome.updateMatrix();
  scene.add(skyDome);

  const fog = new THREE.FogExp2(
    new THREE.Color().setRGB(...initialSolar.fogRgb, THREE.SRGBColorSpace).getHex(),
    initialSolar.fogDensity
  );
  scene.fog = fog;
  scene.background = new THREE.Color().setRGB(...initialSolar.skyHorizonRgb, THREE.SRGBColorSpace);

  // Warm/Cool Lighting Contrast: Directional sun/moon key + Hemisphere fill
  const hemiLight = new THREE.HemisphereLight(
    new THREE.Color().setRGB(...initialSolar.hemiSkyRgb, THREE.SRGBColorSpace),
    new THREE.Color().setRGB(...initialSolar.hemiGroundRgb, THREE.SRGBColorSpace),
    initialSolar.hemiIntensity
  );
  scene.add(hemiLight);

  let currentShadowFrustum = 62;
  let currentShadowMapSize = isSoftwareGl ? 0 : 1024;
  let currentFogScale = 1.0;

  let keyDirX = initialSolar.keyLightDir.x;
  let keyDirY = initialSolar.keyLightDir.y;
  let keyDirZ = initialSolar.keyLightDir.z;

  const sunLight = new THREE.DirectionalLight(
    new THREE.Color().setRGB(...initialSolar.keyLightRgb, THREE.SRGBColorSpace),
    initialSolar.keyLightIntensity
  );
  sunLight.position.set(keyDirX * 145, keyDirY * 145, keyDirZ * 145);
  sunLight.castShadow = !isSoftwareGl;
  if (!isSoftwareGl) {
    sunLight.shadow.mapSize.set(1024, 1024);
    const d = currentShadowFrustum;
    sunLight.shadow.camera.left = -d;
    sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d;
    sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 360;
    sunLight.shadow.bias = -0.0005;
    sunLight.shadow.normalBias = 0.02;
  }
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Soft stylized Andean sky clouds (InstancedMesh)
  const cloudCount = 28;
  const cloudGeo = new THREE.DodecahedronGeometry(12, 1);
  const cloudMat = new THREE.MeshLambertMaterial({
    color: 0xf8fafc,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
  });
  const clouds = new THREE.InstancedMesh(cloudGeo, cloudMat, cloudCount);
  const cloudBases: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; speed: number }> = [];
  const dummy = new THREE.Object3D();
  for (let i = 0; i < cloudCount; i++) {
    const ang = (i / cloudCount) * Math.PI * 2;
    const rad = 180 + (i % 5) * 140;
    const bx = Math.cos(ang) * rad;
    const bz = Math.sin(ang) * rad;
    const by = 145 + (i % 4) * 28;
    const sx = 1.6 + (i % 3) * 0.9;
    const sy = 0.45 + (i % 2) * 0.18;
    const sz = 1.1 + ((i + 1) % 3) * 0.6;
    cloudBases.push({ x: bx, y: by, z: bz, sx, sy, sz, speed: 3.5 + (i % 4) * 1.4 });
    dummy.position.set(bx, by, bz);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    clouds.setMatrixAt(i, dummy.matrix);
  }
  clouds.instanceMatrix.needsUpdate = true;
  scene.add(clouds);

  // Localized rain streaks cylinder around player/camera
  const maxRainCapacity = 420;
  let activeRainCount = isSoftwareGl ? 170 : 420;
  const rainPositions = new Float32Array(maxRainCapacity * 6);
  for (let i = 0; i < maxRainCapacity; i++) {
    const r = 1.5 + Math.sqrt(Math.random()) * 15.0;
    const theta = Math.random() * Math.PI * 2;
    const rx = Math.cos(theta) * r;
    const ry = Math.random() * 26;
    const rz = Math.sin(theta) * r;
    rainPositions[i * 6 + 0] = rx;
    rainPositions[i * 6 + 1] = ry;
    rainPositions[i * 6 + 2] = rz;
    rainPositions[i * 6 + 3] = rx - 0.18;
    rainPositions[i * 6 + 4] = ry - 1.75;
    rainPositions[i * 6 + 5] = rz - 0.12;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  rainGeo.setDrawRange(0, activeRainCount * 2);
  const rainMat = new THREE.LineBasicMaterial({
    color: 0xcbd5e1,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  scene.add(rainLines);

  const _weatherOut: Weather3DUpdateResult = {
    nightAmount: initialSolar.nightAmount,
    rainAmount: initialSolar.rainAmount,
    environmentIntensity: initialSolar.environmentIntensity,
    exposure: initialSolar.exposure,
    unlitTintR: initialSolar.unlitTintRgb[0],
    unlitTintG: initialSolar.unlitTintRgb[1],
    unlitTintB: initialSolar.unlitTintRgb[2],
    solarHours,
  };

  let cloudUpdateAcc = 0;
  let lastSkyX = Number.NaN;
  let lastSkyY = Number.NaN;
  let lastSkyZ = Number.NaN;
  let lastShadowSnapX = Number.NaN;
  let lastShadowTargetY = Number.NaN;
  let lastShadowSnapZ = Number.NaN;
  let lastShadowKeyX = Number.NaN;
  let lastShadowKeyY = Number.NaN;
  let lastShadowKeyZ = Number.NaN;
  let lastSolarStateKey = '';

  const applyGraphicsSettings = (budgets: EffectiveRenderBudgets, swGl: boolean) => {
    currentFogScale = budgets.fogScale;
    const scaledMax = Math.round(budgets.rainMaxCount * 0.48);
    const nextRain = Math.min(maxRainCapacity, swGl ? Math.min(170, scaledMax) : scaledMax);
    if (nextRain !== activeRainCount) {
      activeRainCount = nextRain;
      rainGeo.setDrawRange(0, activeRainCount * 2);
    }

    const desiredShadowSize = swGl ? 0 : budgets.shadowMapSize;
    sunLight.castShadow = desiredShadowSize > 0;
    if (desiredShadowSize > 0) {
      if (currentShadowMapSize !== desiredShadowSize) {
        currentShadowMapSize = desiredShadowSize;
        sunLight.shadow.mapSize.set(desiredShadowSize, desiredShadowSize);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
        lastShadowSnapX = Number.NaN;
      }
      if (currentShadowFrustum !== budgets.shadowFrustumM) {
        currentShadowFrustum = budgets.shadowFrustumM;
        const d = currentShadowFrustum;
        sunLight.shadow.camera.left = -d;
        sunLight.shadow.camera.right = d;
        sunLight.shadow.camera.top = d;
        sunLight.shadow.camera.bottom = -d;
        sunLight.shadow.camera.updateProjectionMatrix();
        lastShadowSnapX = Number.NaN;
      }
    } else {
      currentShadowMapSize = 0;
    }
  };

  const syncShadowLight = (targetWorld: THREE.Vector3) => {
    // Snap shadow frustum target to texel increments to eliminate shadow crawl while keeping zero frame lag
    const shadowTexel = currentShadowMapSize > 0 ? (currentShadowFrustum * 2) / currentShadowMapSize : 0.12;
    const snapX = currentShadowMapSize > 0 ? Math.round(targetWorld.x / shadowTexel) * shadowTexel : targetWorld.x;
    const snapZ = currentShadowMapSize > 0 ? Math.round(targetWorld.z / shadowTexel) * shadowTexel : targetWorld.z;
    if (
      snapX === lastShadowSnapX &&
      targetWorld.y === lastShadowTargetY &&
      snapZ === lastShadowSnapZ &&
      keyDirX === lastShadowKeyX &&
      keyDirY === lastShadowKeyY &&
      keyDirZ === lastShadowKeyZ
    ) {
      return;
    }
    lastShadowSnapX = snapX;
    lastShadowTargetY = targetWorld.y;
    lastShadowSnapZ = snapZ;
    lastShadowKeyX = keyDirX;
    lastShadowKeyY = keyDirY;
    lastShadowKeyZ = keyDirZ;

    sunLight.position.set(
      snapX + keyDirX * 145,
      targetWorld.y + keyDirY * 145,
      snapZ + keyDirZ * 145
    );
    sunLight.target.position.set(snapX, targetWorld.y, snapZ);
    sunLight.updateMatrixWorld();
    sunLight.target.updateMatrixWorld();
  };

  const update = (
    weather: WeatherState,
    cameraPos: THREE.Vector3,
    targetWorld: THREE.Vector3,
    dt: number,
    simDt = dt
  ): Weather3DUpdateResult => {
    solarHours = stepSolarTime(solarHours, weather, simDt);
    const solar = computeSolarLightingState(solarHours, weather);

    keyDirX = solar.keyLightDir.x;
    keyDirY = solar.keyLightDir.y;
    keyDirZ = solar.keyLightDir.z;

    const solarStateKey = `${solarHours.toFixed(4)}|${weather.current}|${solar.rainAmount.toFixed(3)}|${weather.lightningFlash.toFixed(3)}|${currentFogScale.toFixed(3)}`;
    if (solarStateKey !== lastSolarStateKey) {
      lastSolarStateKey = solarStateKey;

      skyUniforms.topColor.value.setRGB(
        solar.skyTopRgb[0],
        solar.skyTopRgb[1],
        solar.skyTopRgb[2],
        THREE.SRGBColorSpace
      );
      skyUniforms.bottomColor.value.setRGB(
        solar.skyHorizonRgb[0],
        solar.skyHorizonRgb[1],
        solar.skyHorizonRgb[2],
        THREE.SRGBColorSpace
      );
      skyUniforms.sunDir.value.set(solar.sunDir.x, solar.sunDir.y, solar.sunDir.z);
      skyUniforms.sunColor.value.setRGB(
        solar.keyLightRgb[0],
        solar.keyLightRgb[1],
        solar.keyLightRgb[2],
        THREE.SRGBColorSpace
      );
      skyUniforms.sunGlow.value = solar.sunDiscIntensity;
      skyUniforms.moonDir.value.set(solar.moonDir.x, solar.moonDir.y, solar.moonDir.z);
      skyUniforms.moonGlow.value = solar.moonDiscIntensity;
      skyUniforms.starAmount.value = solar.starVisibility;

      if (scene.background instanceof THREE.Color) {
        scene.background.setRGB(
          solar.skyHorizonRgb[0],
          solar.skyHorizonRgb[1],
          solar.skyHorizonRgb[2],
          THREE.SRGBColorSpace
        );
      }

      fog.color.setRGB(solar.fogRgb[0], solar.fogRgb[1], solar.fogRgb[2], THREE.SRGBColorSpace);
      fog.density = solar.fogDensity * currentFogScale;

      sunLight.color.setRGB(
        solar.keyLightRgb[0],
        solar.keyLightRgb[1],
        solar.keyLightRgb[2],
        THREE.SRGBColorSpace
      );
      sunLight.intensity = solar.keyLightIntensity;

      hemiLight.color.setRGB(
        solar.hemiSkyRgb[0],
        solar.hemiSkyRgb[1],
        solar.hemiSkyRgb[2],
        THREE.SRGBColorSpace
      );
      hemiLight.groundColor.setRGB(
        solar.hemiGroundRgb[0],
        solar.hemiGroundRgb[1],
        solar.hemiGroundRgb[2],
        THREE.SRGBColorSpace
      );
      hemiLight.intensity = solar.hemiIntensity;

      // Tint clouds subtly toward twilight/night so they blend gently without stark dark cutouts
      const cloudLum = 0.28 + (1 - solar.nightAmount) * 0.72;
      cloudMat.color.setRGB(
        cloudLum * (0.94 + solar.twilight01 * 0.06),
        cloudLum * (0.95 - solar.twilight01 * 0.08),
        cloudLum * (0.98 - solar.twilight01 * 0.14),
        THREE.SRGBColorSpace
      );
      cloudMat.opacity = Math.max(0.11, 0.82 - solar.nightAmount * 0.68);

      const rainAlpha = Math.min(1, solar.rainAmount / 1.25);
      rainMat.opacity = rainAlpha;
      rainLines.visible = rainAlpha > 0.04;
    }

    syncShadowLight(targetWorld);

    if (
      Number.isNaN(lastSkyX) ||
      Math.abs(cameraPos.x - lastSkyX) + Math.abs(cameraPos.y - lastSkyY) + Math.abs(cameraPos.z - lastSkyZ) > 0.05
    ) {
      lastSkyX = cameraPos.x;
      lastSkyY = cameraPos.y;
      lastSkyZ = cameraPos.z;
      skyDome.position.copy(cameraPos);
      skyDome.updateMatrix();
    }

    // Drift clouds gently (throttled to ~20Hz)
    cloudUpdateAcc += simDt;
    if (cloudUpdateAcc >= 0.05) {
      const cdt = cloudUpdateAcc;
      cloudUpdateAcc = 0;
      for (let i = 0; i < cloudCount; i++) {
        const cb = cloudBases[i];
        cb.x += cb.speed * cdt;
        if (cb.x > 850) cb.x = -850;
        dummy.position.set(cb.x, cb.y, cb.z);
        dummy.scale.set(cb.sx, cb.sy, cb.sz);
        dummy.updateMatrix();
        clouds.setMatrixAt(i, dummy.matrix);
      }
      clouds.instanceMatrix.needsUpdate = true;
    }

    // Update rain particles
    if (rainLines.visible && simDt > 0) {
      rainLines.position.set(
        cameraPos.x * 0.35 + targetWorld.x * 0.65,
        Math.max(0, targetWorld.y),
        cameraPos.z * 0.35 + targetWorld.z * 0.65
      );
      const posAttr = rainGeo.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const fall = 36 * simDt;
      for (let i = 0; i < activeRainCount; i++) {
        const idx = i * 6;
        arr[idx + 1] -= fall;
        arr[idx + 4] -= fall;
        if (arr[idx + 1] < -2) {
          const ny = 22 + Math.random() * 6;
          arr[idx + 1] = ny;
          arr[idx + 4] = ny - 1.75;
        }
      }
      posAttr.needsUpdate = true;
    }

    _weatherOut.nightAmount = solar.nightAmount;
    _weatherOut.rainAmount = solar.rainAmount;
    _weatherOut.environmentIntensity = solar.environmentIntensity;
    _weatherOut.exposure = solar.exposure;
    _weatherOut.unlitTintR = solar.unlitTintRgb[0];
    _weatherOut.unlitTintG = solar.unlitTintRgb[1];
    _weatherOut.unlitTintB = solar.unlitTintRgb[2];
    _weatherOut.solarHours = solar.solarHours;
    return _weatherOut;
  };

  const setPrewarmVisibility = (active: boolean) => {
    rainLines.visible = active ? true : rainMat.opacity > 0.04;
  };

  const setSolarTimeHours = (hours: number) => {
    solarHours = wrapSolarHours(hours);
  };

  const getSolarTimeHours = () => solarHours;

  const dispose = () => {
    scene.remove(skyDome, hemiLight, sunLight, sunLight.target, clouds, rainLines);
    sunLight.shadow.map?.dispose();
    skyGeo.dispose();
    skyMat.dispose();
    cloudGeo.dispose();
    cloudMat.dispose();
    rainGeo.dispose();
    rainMat.dispose();
  };

  return {
    update,
    syncShadowLight,
    applyGraphicsSettings,
    setPrewarmVisibility,
    setSolarTimeHours,
    getSolarTimeHours,
    dispose,
  };
}
