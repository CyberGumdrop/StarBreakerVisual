import * as THREE from "three";

const presets = {
  studio: { sky: 0xffffff, ground: 0x999da6, ambient: 1.05, key: 2.2, fill: 0.7, reflections: 1.05 },
  daylight: { sky: 0xf1f7ff, ground: 0xbebab1, ambient: 1.35, key: 2.6, fill: 0.45, reflections: 1.3 },
  hangar: { sky: 0xd6e5ff, ground: 0x777271, ambient: 0.55, key: 1.6, fill: 0.35, reflections: 0.65 },
};

export interface PreviewLighting {
  preset: keyof typeof presets;
  exposure: number;
  azimuth: number;
  reflections: number;
  grid: boolean;
}

export const defaultLighting: PreviewLighting = {
  preset: "studio", exposure: 0, azimuth: 35, reflections: 1, grid: true,
};

export function addStudioLights(scene: THREE.Scene) {
  const ambient = new THREE.HemisphereLight();
  const key = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight();
  fill.position.set(-6, 4, -5);
  scene.add(ambient, key, fill);
  return { ambient, key, fill };
}

export function lightStudio(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene,
  lights: ReturnType<typeof addStudioLights>, settings: PreviewLighting,
) {
  const preset = presets[settings.preset];
  const angle = THREE.MathUtils.degToRad(settings.azimuth);
  renderer.toneMappingExposure = 2 ** settings.exposure;
  scene.environmentIntensity = settings.reflections * preset.reflections;
  scene.environmentRotation.y = angle;
  lights.ambient.color.setHex(preset.sky);
  lights.ambient.groundColor.setHex(preset.ground);
  lights.ambient.intensity = preset.ambient;
  lights.key.position.set(Math.sin(angle) * 8, 8, Math.cos(angle) * 8);
  lights.key.intensity = preset.key;
  lights.fill.intensity = preset.fill;
}
