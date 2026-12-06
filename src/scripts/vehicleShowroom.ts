import {
  AmbientLight, Box3, CanvasTexture, Color, DirectionalLight, Fog, Group,
  PerspectiveCamera, Raycaster, Scene, Sphere, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createPaintUvLayout, type PaintUvLayout } from './paintUv';
import { configureVehicleTexture, loadShowroomVehicle, type BodyTexture } from './showroomVehicle';
import { createPaintBooth } from './paintBooth';
import { createGalleryStage } from './galleryStage';

type PlacementOptions = { paint: string; textures: string[]; onLayout: (layout: PaintUvLayout) => void };
type ShowroomOptions = { placement?: PlacementOptions; stage?: 'gallery' };

export async function openVehicleShowroom(container: HTMLElement, base: string, vehicle: string, label: string, options?: ShowroomOptions) {
  const model = await loadShowroomVehicle(base, vehicle);
  const { paints, meshes, surfaces } = model;
  const placement = options?.placement;
  const layout = placement && createPaintUvLayout(meshes, paints?.[placement.paint] ?? {}, placement.textures);
  if (layout) placement?.onLayout(layout);

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
  } catch (error) {
    model.dispose();
    throw error;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.domElement.setAttribute('aria-label', 'Rotatable 3D ' + label);
  const scene = new Scene();
  const box = new Box3().setFromObject(model.object);
  const bounds = box.getBoundingSphere(new Sphere());
  const booth = placement ? createPaintBooth(box, meshes) : undefined;
  const gallery = options?.stage === 'gallery' ? createGalleryStage(box) : undefined;
  const environment = booth ?? gallery;
  const studioOffset = new Vector3(2.9, 1.05, 2.2);
  const boothOffset = new Vector3(2.65, 1.62, 2.05);
  const galleryOffset = new Vector3(2.83, 1.52, 2.37);
  const camera = new PerspectiveCamera(36, 1, bounds.radius / 20, bounds.radius * 20);
  if (environment) camera.zoom = gallery ? 1.3 : 1.4;
  camera.position.copy(bounds.center).addScaledVector(booth ? boothOffset : gallery ? galleryOffset : studioOffset, bounds.radius);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(bounds.center);
  controls.minDistance = bounds.radius * 2.1;
  controls.maxDistance = bounds.radius * 7;
  controls.minPolarAngle = Math.PI / 8;
  controls.maxPolarAngle = environment ? Math.PI / 2.1 : Math.PI / 1.8;
  controls.enablePan = false;
  controls.update();
  controls.saveState();
  const thumbnailCamera = camera.clone();
  thumbnailCamera.position.copy(bounds.center).addScaledVector(studioOffset, bounds.radius);
  thumbnailCamera.lookAt(bounds.center);
  thumbnailCamera.aspect = 1;
  thumbnailCamera.zoom = 1.22;
  thumbnailCamera.updateProjectionMatrix();

  const key = new DirectionalLight(0xfff2e5, 2.2);
  key.position.set(4, 6, 3);
  const fill = new DirectionalLight(0xdde8ff, 1.1);
  fill.position.set(-4, 3, -5);
  const studioLights = new Group();
  studioLights.add(key, fill, new AmbientLight(0xffffff, 1.35));
  scene.add(model.object, studioLights);
  if (environment) {
    studioLights.visible = false;
    scene.background = new Color(gallery ? 0x15181c : 0x171a1d);
    if (gallery) scene.fog = new Fog(scene.background, bounds.radius * 5, bounds.radius * 16);
    scene.add(environment.root, environment.lights);
  }

  let visible = false;

  function render() {
    if (!visible) return;
    booth?.setCamera(camera.position);
    renderer.render(scene, camera);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    render();
  }

  async function update(paint: string, wheels: string, body: BodyTexture[] = []) {
    await model.update(paint, wheels, body);
    render();
  }

  const ray = new Raycaster();
  const pointer = new Vector2();

  container.append(renderer.domElement);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  controls.addEventListener('change', render);

  return {
    update,
    refreshBody() {
      model.refreshBody();
      render();
    },
    pickPaint(clientX: number, clientY: number) {
      if (!layout) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      const x = (clientX - bounds.left) / bounds.width;
      const y = (clientY - bounds.top) / bounds.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      pointer.set(x * 2 - 1, 1 - y * 2);
      ray.setFromCamera(pointer, camera);
      const [hit] = ray.intersectObjects(meshes, false);
      if (hit?.uv && hit.faceIndex != null) return layout.location(hit.object.name, hit.faceIndex, hit.uv);
    },
    thumbnail(target: CanvasRenderingContext2D, body: BodyTexture[], paint: string) {
      if (!model.ready || !paints?.[paint]) return false;
      const snapshots = new Map(body.map(({ canvas, texture }) => {
        return [texture, configureVehicleTexture(new CanvasTexture(canvas))] as const;
      }));
      const bodySurfaces = surfaces.filter(({ name }) => snapshots.has(paints[paint][name]));
      if (!bodySurfaces.length) return false;
      const originalMaps = bodySurfaces.map(({ material }) => material.map);
      const size = renderer.getSize(new Vector2());
      const ratio = renderer.getPixelRatio();
      const { width, height } = target.canvas;
      const background = scene.background;
      const fog = scene.fog;
      try {
        for (const { material, name } of bodySurfaces) material.map = snapshots.get(paints[paint][name])!;
        if (environment) {
          environment.root.visible = environment.lights.visible = false;
          studioLights.visible = true;
          scene.background = null;
          scene.fog = null;
        }
        renderer.setPixelRatio(1);
        renderer.setSize(width * 2, height * 2, false);
        renderer.render(scene, thumbnailCamera);
        target.drawImage(renderer.domElement, 0, 0, width, height);
      } finally {
        bodySurfaces.forEach(({ material }, index) => { material.map = originalMaps[index]; });
        if (environment) {
          environment.root.visible = environment.lights.visible = true;
          studioLights.visible = false;
          scene.background = background;
          scene.fog = fog;
        }
        for (const snapshot of snapshots.values()) snapshot.dispose();
        renderer.setPixelRatio(ratio);
        renderer.setSize(size.x, size.y, false);
        render();
      }
      return true;
    },
    show() { visible = true; resize(); },
    hide() { visible = false; model.cancelUpdate(); },
    reset() { controls.reset(); },
    dispose() {
      visible = false;
      observer.disconnect();
      controls.dispose();
      model.dispose();
      environment?.dispose();
      renderer.domElement.remove();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
