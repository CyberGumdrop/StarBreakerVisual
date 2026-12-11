import * as THREE from "three";

export type VehicleScene = "studio" | "daymar";

const horizon = new THREE.Color(0xcab19a);

// Viewer-authored terrain with a level staging area and larger dunes behind it.
export function createDaymarTerrain() {
  const radius = 28;
  const ground = new THREE.PlaneGeometry(radius * 2, radius * 2, 144, 144);
  ground.rotateX(-Math.PI / 2);
  const positions = ground.getAttribute("position");
  const colors = new Float32Array(positions.count * 3);
  const sand = new THREE.Color(0x95715a);
  const ridge = new THREE.Color(0xab876b);
  const color = new THREE.Color();
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const z = positions.getZ(i);
    const distance = Math.hypot(x, z);
    const ripple = Math.sin(x * 1.7 + z * 0.65 + Math.sin(z * 1.2));
    const dunes = Math.sin(x * 0.27 + z * 0.16 + Math.sin(z * 0.31)) * 0.5 + 0.5;
    const rise = THREE.MathUtils.smoothstep(distance, 2, 11);
    positions.setY(i, rise * (0.07 * ripple + 2.8 * dunes ** 2 + 0.4 * Math.sin(z * 0.43)));
    color.copy(sand).lerp(ridge, (0.35 * ripple + dunes + 0.35) / 1.7);
    color.toArray(colors, i * 3);
  }
  ground.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  ground.computeVertexNormals();
  const texture = sandTexture();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, map: texture });
  const mesh = new THREE.Mesh(ground, material);
  mesh.receiveShadow = true;
  return { mesh, dispose: () => { ground.dispose(); material.dispose(); texture.dispose(); } };
}

function sandTexture() {
  const side = 128;
  const pixels = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const grain = ((Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263)) >>> 12) & 31;
      const bands = Math.sin(y / side * Math.PI * 8 + Math.sin(x / side * Math.PI * 2));
      const value = 216 + grain * 0.8 + bands * 3;
      const index = (y * side + x) * 4;
      pixels[index] = pixels[index + 1] = pixels[index + 2] = value;
      pixels[index + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(pixels, side, side);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(140, 140);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export interface PreviewLocation {
  model: THREE.Group;
  bounds: THREE.Box3;
  surfaces: THREE.Mesh[];
  clip: THREE.Plane;
  placement?: { span: number; backdrop: THREE.Box3 };
}

export function createPreviewLocation(model: THREE.Group, bounds: THREE.Box3): PreviewLocation {
  const surfaces: THREE.Mesh[] = [];
  model.traverse((object) => {
    if (object instanceof THREE.Mesh) surfaces.push(object);
  });
  // Keep the staging area in front of the backdrop clear even when
  // multiple objects or terrain pieces overlap in a location package.
  const clip = new THREE.Plane(new THREE.Vector3(-1, 0, 0));
  for (const mesh of surfaces) {
    mesh.receiveShadow = true;
    for (const material of [mesh.material].flat()) material.clippingPlanes = [clip];
  }
  return { model, bounds, surfaces, clip };
}

export function arrangeDaymar(
  scene: THREE.Scene, terrain: THREE.Mesh, sun: THREE.DirectionalLight, bounds: THREE.Box3, location?: PreviewLocation,
) {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z);
  terrain.scale.setScalar(span);
  terrain.position.set(center.x, bounds.min.y, center.z);
  scene.background = horizon;
  if (location) placeLocation(location, center, bounds.min.y, span);
  scene.fog = new THREE.Fog(horizon, span * (location ? 6 : 3), span * (location ? 35 : 16));
  sun.target.position.copy(center);
  const camera = sun.shadow.camera;
  const shadowExtent = span * 1.6;
  camera.left = camera.bottom = -shadowExtent;
  camera.right = camera.top = shadowExtent;
  camera.near = span * 0.1;
  camera.far = span * 8;
  camera.updateProjectionMatrix();
  sun.shadow.normalBias = span * 0.001;
}

function placeLocation(location: PreviewLocation, center: THREE.Vector3, groundY: number, span: number) {
  const { model } = location;
  if (location.placement?.span !== span) {
    model.position.set(0, 0, 0);
    model.updateMatrixWorld(true);
    location.placement = { span, backdrop: findBackdrop(location, span) ?? location.bounds };
  }
  // Object containers can contain props scattered over kilometres. Stage
  // beside a renderable object instead of an empty spot at the pack's edge.
  const { backdrop } = location.placement;
  const depth = (backdrop.min.z + backdrop.max.z) / 2;
  const backdropEdge = center.x - span * 0.75;
  model.position.set(backdropEdge - backdrop.max.x, groundY - backdrop.min.y, center.z - depth - span * 0.3);
  location.clip.constant = backdropEdge;
}

function findBackdrop({ surfaces }: PreviewLocation, span: number) {
  // glTF groups multiple primitives of the same placed object under a Group.
  const objects = new Set(surfaces.map((mesh) => mesh.parent instanceof THREE.Group ? mesh.parent : mesh));
  const size = new THREE.Vector3();
  let best: { box: THREE.Box3; score: number } | undefined;
  for (const object of objects) {
    const box = new THREE.Box3().setFromObject(object);
    box.getSize(size);
    const width = Math.max(size.x, size.z);
    if (width <= 0 || size.y <= 0) continue;
    const score = Math.abs(Math.log(width / (span * 1.5)));
    if (!best || score < best.score) best = { box, score };
  }
  return best?.box;
}

export function enableVehicleShadows(model: THREE.Object3D) {
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.castShadow = [object.material].flat().some((material) => !material.transparent && !material.polygonOffset);
    object.receiveShadow = true;
  });
}
