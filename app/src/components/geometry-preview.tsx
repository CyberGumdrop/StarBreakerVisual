import { useEffect, useRef, useState } from "react";
import { Focus, LoaderCircle } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { previewGeometry } from "../lib/commands";
import { applyPreviewMaterials, disposeModel } from "../lib/preview-materials";
import { addStudioLights, defaultLighting, lightStudio, type PreviewLighting } from "../lib/preview-lighting";

type Props = {
  studio?: boolean;
  retainView?: boolean;
  frontView?: boolean;
  lighting?: PreviewLighting;
  loadQuick?: () => Promise<ArrayBuffer>;
  getCachedModel?: () => ArrayBuffer | undefined;
  onSettled?: (buffer?: ArrayBuffer) => void;
} & (
  | { path: string; loadModel?: never }
  | { path?: never; loadModel: () => Promise<ArrayBuffer> }
);

interface Viewport {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  grid: THREE.GridHelper;
  renderer: THREE.WebGLRenderer;
  lights?: ReturnType<typeof addStudioLights>;
  model?: THREE.Object3D;
  framed?: boolean;
}

// A first-look model can run alongside a full build left over from an earlier click.
// Each queue skips stale requests before starting native work.
let pendingAssembly = Promise.resolve();
let pendingQuickAssembly = Promise.resolve();

export function GeometryPreview({ path, loadModel, loadQuick, getCachedModel, onSettled,
  studio = false, retainView = false, frontView = false, lighting = defaultLighting }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<Viewport | null>(null);
  const [ready, setReady] = useState(false);
  const [stage, setStage] = useState<"loading" | "textures" | "complete">("loading");
  const [failure, setFailure] = useState<string>();
  const [rendererError, setRendererError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const container = containerRef.current!;
    setRendererError(undefined);
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch (error) {
      setRendererError(String(error));
      return;
    }
    renderer.setClearColor(studio ? 0x151922 : 0x1a1a1a);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = studio ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
    renderer.domElement.setAttribute("aria-label", "Interactive 3D model");
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    // Metallic glTF materials need an environment to reflect.
    let environment: THREE.WebGLRenderTarget | undefined;
    if (studio) {
      const room = new RoomEnvironment();
      const pmrem = new THREE.PMREMGenerator(renderer);
      environment = pmrem.fromScene(room, 0.05);
      scene.environment = environment.texture;
      room.dispose();
      pmrem.dispose();
    }
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10000);
    camera.position.set(3, 2, 5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    const lights = studio ? addStudioLights(scene) : undefined;
    if (!studio) {
      scene.add(new THREE.HemisphereLight(0xdbe7ff, 0x77717d, 2));
      const key = new THREE.DirectionalLight(0xffffff, 2);
      key.position.set(5, 10, 7);
      scene.add(key);
    }
    const grid = new THREE.GridHelper(studio ? 1 : 50, 30, 0x53627a, 0x343c4e);
    scene.add(grid);
    const axes = studio ? undefined : new THREE.AxesHelper(2);
    if (axes) scene.add(axes);
    const viewport = { scene, camera, controls, grid, renderer, lights } satisfies Viewport;
    viewportRef.current = viewport;

    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = container;
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    observer.observe(container);
    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });

    return () => {
      viewportRef.current = null;
      observer.disconnect();
      renderer.setAnimationLoop(null);
      controls.dispose();
      clearModel(viewport);
      grid.dispose();
      axes?.dispose();
      environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [studio]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport?.lights) return;
    lightStudio(viewport.renderer, viewport.scene, viewport.lights, lighting);
    viewport.grid.visible = lighting.grid;
  }, [lighting, studio]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let active = true;
    if (!loadQuick) clearModel(viewport);
    setReady(!!viewport.model);
    setStage("loading");
    setFailure(undefined);
    const show = async (buffer: ArrayBuffer) => {
      if (!active) return false;
      const { scene: model } = await new GLTFLoader().parseAsync(buffer, "");
      if (!active) {
        disposeModel(model);
        return false;
      }
      if (studio) applyPreviewMaterials(model);
      const bounds = new THREE.Box3().setFromObject(model);
      if (bounds.isEmpty() || bounds.min.equals(bounds.max)) {
        disposeModel(model);
        throw new Error("This asset contains no previewable geometry.");
      }
      clearModel(viewport);
      viewport.model = model;
      viewport.scene.add(model);
      if (!retainView || !viewport.framed) frameModel(viewport, bounds, frontView);
      viewport.framed = true;
      if (studio) {
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        viewport.grid.position.set(center.x, bounds.min.y, center.z);
        viewport.grid.scale.setScalar(Math.max(size.x, size.z) * 2.5);
      }
      setReady(true);
      return true;
    };
    const load = async (cached?: ArrayBuffer) => {
      if (!active) return;
      let displayed: ArrayBuffer | undefined;
      try {
        const buffer = cached ?? (loadModel ? await loadModel() : await previewGeometry(path!));
        if (await show(buffer)) {
          displayed = buffer;
          setStage("complete");
        }
      } catch (error) {
        if (active) setFailure(String(error));
      } finally {
        if (active) onSettled?.(displayed);
      }
    };
    const cached = getCachedModel?.();
    if (cached || !loadModel) void load(cached);
    else if (loadQuick) {
      pendingQuickAssembly = pendingQuickAssembly.then(async () => {
        if (!active) return;
        try {
          if (await show(await loadQuick())) setStage("textures");
        } catch {
          // The full model is still available if the first preview fails.
        }
        if (active) pendingAssembly = pendingAssembly.then(() => load());
      });
    } else pendingAssembly = pendingAssembly.then(() => load());
    return () => { active = false; };
  }, [path, loadModel, loadQuick, getCachedModel, onSettled, studio, attempt, retainView, frontView]);

  const error = rendererError ?? failure;
  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={containerRef} className="absolute inset-0" />
      {!ready && (
        <div role={error ? "alert" : "status"} className="absolute inset-0 flex items-center justify-center bg-bg/90 p-6">
          {error ? (
            <div className="max-w-md text-center">
              <p className="text-sm font-medium text-danger">Model preview unavailable</p>
              <p className="mt-2 max-h-32 overflow-auto break-words text-sm text-text-sub">{error}</p>
              {!rendererError && (
                <button type="button" className="mt-3 cursor-pointer text-sm text-primary" onClick={() => setAttempt(attempt + 1)}>Retry preview</button>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-text-sub">
              <LoaderCircle size={18} className="animate-spin" /> Loading model…
            </div>
          )}
        </div>
      )}
      {ready && stage !== "complete" && (
        <div role={error ? "alert" : "status"}
          className="absolute left-4 top-4 flex items-center gap-2 rounded-md bg-black/70 px-3 py-2 text-xs text-white">
          {error ? (
            <>
              <span title={error}>{stage === "textures" ? "Textures unavailable" : "Model update failed"}</span>
              <button type="button" className="cursor-pointer underline" onClick={() => setAttempt(attempt + 1)}>Retry</button>
            </>
          ) : (
            <><LoaderCircle size={14} className="animate-spin" /> {stage === "textures" ? "Loading textures…" : "Updating model…"}</>
          )}
        </div>
      )}
      {studio && ready && (
        <div className="pointer-events-none absolute inset-x-4 bottom-4 flex items-end justify-between gap-4 text-xs text-white">
          <span className="rounded-md bg-black/70 px-3 py-2">Drag to orbit · Scroll to zoom · Right drag to pan</span>
          <button type="button" className="pointer-events-auto flex cursor-pointer items-center gap-2 rounded-md bg-black/70 px-3 py-2 hover:bg-black"
            onClick={() => {
              const viewport = viewportRef.current;
              if (viewport?.model) frameModel(viewport, new THREE.Box3().setFromObject(viewport.model), frontView);
            }}><Focus size={16} /> Reset view</button>
        </div>
      )}
    </div>
  );
}

function clearModel(viewport: Viewport) {
  if (!viewport.model) return;
  viewport.scene.remove(viewport.model);
  disposeModel(viewport.model);
  viewport.model = undefined;
}

function frameModel({ camera, controls }: Viewport, bounds: THREE.Box3, frontView: boolean) {
  const center = bounds.getCenter(new THREE.Vector3());
  const direction = (frontView ? new THREE.Vector3(0.45, 0.3, -1.5) : new THREE.Vector3(1.45, 0.75, 1)).normalize();
  const right = camera.up.clone().cross(direction).normalize();
  const up = direction.clone().cross(right);
  const vertical = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const horizontal = vertical * camera.aspect;
  const corners = [bounds.min.x, bounds.max.x].flatMap((x) =>
    [bounds.min.y, bounds.max.y].flatMap((y) =>
      [bounds.min.z, bounds.max.z].map((z) => new THREE.Vector3(x, y, z).sub(center))));
  const distance = Math.max(...corners.map((corner) =>
    corner.dot(direction) + 1.2 * Math.max(Math.abs(corner.dot(right)) / horizontal, Math.abs(corner.dot(up)) / vertical)));
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.minDistance = distance / 2000;
  controls.maxDistance = distance * 20;
  controls.target.copy(center);
  camera.position.copy(direction.multiplyScalar(distance).add(center));
  camera.near = distance / 2000;
  camera.far = distance * 25;
  camera.updateProjectionMatrix();
  controls.update();
  controls.enableDamping = damping;
}
