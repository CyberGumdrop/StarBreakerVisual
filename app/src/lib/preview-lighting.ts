import * as THREE from "three";

// Use a highlight shoulder without the black offset in NeutralToneMapping.
// That offset suppresses subtle variations on dark paint, rubber and trim.
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  "vec3 CustomToneMapping( vec3 color ) { return color; }",
  `
  vec3 CustomToneMapping( vec3 color ) {
    color *= toneMappingExposure;
    float peak = max(color.r, max(color.g, color.b));
    const float shoulder = 0.74;
    const float headroom = 1.0 - shoulder;
    if (peak <= shoulder) return color;
    float excess = peak - shoulder;
    float compressed = shoulder + headroom * excess / (excess + headroom);
    return color * (compressed / peak);
  }
  `,
);

const presets = {
  studio: { sky: 0xffffff, ground: 0xb9b5ae, sun: 0xfff7ee, ambient: 1.75, key: 2.55, fill: 0.65, reflections: 0.75 },
  daylight: { sky: 0xe4efff, ground: 0xc0b5a7, sun: 0xfff4e6, ambient: 1.55, key: 3.4, fill: 0.4, reflections: 0.85 },
  hangar: { sky: 0xe6ecff, ground: 0xa9a299, sun: 0xf3f6ff, ambient: 1.05, key: 2.1, fill: 0.45, reflections: 0.65 },
};

// Broad studio reflections provide fill on metal without reflecting sharp light panels.
export function createPreviewEnvironment(renderer: THREE.WebGLRenderer) {
  const width = 128;
  const height = 64;
  const pixels = new Uint16Array(width * height * 4);
  const ground = new THREE.Color(0x8e8984);
  const sky = new THREE.Color(0xe5ecf7);
  const color = new THREE.Color();
  for (let y = 0; y < height; y++) {
    const elevation = Math.sin(Math.PI * ((y + 0.5) / height - 0.5));
    for (let x = 0; x < width; x++) {
      const azimuth = (x + 0.5) / width * 2 * Math.PI;
      const softbox = Math.max(0, Math.cos(azimuth - 1.2) * Math.cos(elevation - 0.45)) ** 6;
      color.copy(ground).lerp(sky, THREE.MathUtils.smoothstep(elevation, -0.35, 0.8));
      color.addScalar(softbox * 0.24);
      const i = (y * width + x) * 4;
      pixels[i] = THREE.DataUtils.toHalfFloat(color.r);
      pixels[i + 1] = THREE.DataUtils.toHalfFloat(color.g);
      pixels[i + 2] = THREE.DataUtils.toHalfFloat(color.b);
      pixels[i + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromEquirectangular(texture);
  pmrem.dispose();
  texture.dispose();
  return environment;
}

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
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0001;
  scene.add(ambient, key, key.target, fill);
  return { ambient, key, fill };
}

export function lightStudio(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene,
  lights: ReturnType<typeof addStudioLights>, settings: PreviewLighting, daymar = false,
) {
  const preset = presets[settings.preset];
  const angle = THREE.MathUtils.degToRad(settings.azimuth);
  renderer.toneMappingExposure = 2 ** settings.exposure;
  scene.environmentIntensity = settings.reflections * preset.reflections;
  scene.environmentRotation.y = angle;
  lights.ambient.color.setHex(daymar ? 0xf4e8d8 : preset.sky);
  lights.ambient.groundColor.setHex(daymar ? 0xae8670 : preset.ground);
  lights.ambient.intensity = preset.ambient;
  lights.key.color.setHex(daymar ? 0xffe4c0 : preset.sun);
  const distance = daymar ? lights.key.shadow.camera.far * 0.45 : 12;
  lights.key.position.set(Math.sin(angle), daymar ? 0.62 : 0.85, Math.cos(angle))
    .normalize().multiplyScalar(distance).add(lights.key.target.position);
  lights.key.intensity = preset.key;
  lights.fill.intensity = preset.fill;
}
