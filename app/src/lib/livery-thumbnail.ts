import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { addStudioLights, defaultLighting, lightStudio } from "./preview-lighting";
import { applyPreviewMaterials, disposeModel } from "./preview-materials";

export function createThumbnailStudio() {
  const width = 192;
  const height = 90;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  const pixels = document.createElement("canvas");
  pixels.width = width;
  pixels.height = height;
  const sample = pixels.getContext("2d", { willReadFrequently: true });
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const room = new RoomEnvironment();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromScene(room, 0.05);
  room.dispose();
  pmrem.dispose();
  scene.environment = environment.texture;
  lightStudio(renderer, scene, addStudioLights(scene), defaultLighting);
  const camera = new THREE.OrthographicCamera();
  let disposed = false;

  return {
    async render(bytes: ArrayBuffer) {
      const { scene: model } = await new GLTFLoader().parseAsync(bytes, "");
      try {
        if (disposed) return undefined;
        applyPreviewMaterials(model);
        const bounds = new THREE.Box3().setFromObject(model);
        if (bounds.isEmpty()) return undefined;
        const center = bounds.getCenter(new THREE.Vector3());
        const radius = bounds.getSize(new THREE.Vector3()).length() * 0.5;
        camera.position.copy(new THREE.Vector3(1.3, 0.95, -1.6).normalize().multiplyScalar(radius * 3).add(center));
        camera.lookAt(center);
        camera.updateMatrixWorld();
        const projected = new THREE.Box3().makeEmpty();
        for (const x of [bounds.min.x, bounds.max.x]) {
          for (const y of [bounds.min.y, bounds.max.y]) {
            for (const z of [bounds.min.z, bounds.max.z]) {
              projected.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse));
            }
          }
        }
        const view = projected.getSize(new THREE.Vector3());
        const halfHeight = Math.max(view.y, view.x * height / width) * 0.54;
        camera.left = -halfHeight * width / height;
        camera.right = -camera.left;
        camera.bottom = -halfHeight;
        camera.top = halfHeight;
        camera.near = 0.01;
        camera.far = radius * 6;
        camera.updateProjectionMatrix();
        scene.add(model);
        renderer.render(scene, camera);
        if (sample && tightenThumbnail(renderer.domElement, sample, camera)) renderer.render(scene, camera);
        return renderer.domElement.toDataURL("image/png");
      } finally {
        scene.remove(model);
        disposeModel(model);
      }
    },
    dispose() {
      disposed = true;
      environment.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

function tightenThumbnail(canvas: HTMLCanvasElement, sample: CanvasRenderingContext2D, camera: THREE.OrthographicCamera) {
  const { width, height } = canvas;
  sample.clearRect(0, 0, width, height);
  sample.drawImage(canvas, 0, 0);
  const rgba = sample.getImageData(0, 0, width, height).data;
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] < 24) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right <= left || bottom <= top) return false;
  // Use actual rendered pixels so invisible helpers or unused mesh bounds do
  // not force a tiny off-centre thumbnail.
  const unitX = (camera.right - camera.left) / width;
  const unitY = (camera.top - camera.bottom) / height;
  const centerX = camera.left + ((left + right + 1) / 2) * unitX;
  const centerY = camera.top - ((top + bottom + 1) / 2) * unitY;
  const halfHeight = Math.max((bottom - top + 1) * unitY, (right - left + 1) * unitX * height / width) * 0.57;
  const halfWidth = halfHeight * width / height;
  camera.left = centerX - halfWidth;
  camera.right = centerX + halfWidth;
  camera.top = centerY + halfHeight;
  camera.bottom = centerY - halfHeight;
  camera.updateProjectionMatrix();
  return true;
}
