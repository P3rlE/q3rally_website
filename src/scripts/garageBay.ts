import {
  AmbientLight, Box3, BoxGeometry, Color, DirectionalLight, Group, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Raycaster,
  Scene, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import templates from '../data/paintshopVehicles.json';
import { decodePaintshopBody, type PaintTemplate } from './paintTextures';
import { loadShowroomVehicle, type BodyTexture } from './showroomVehicle';
import { concreteTexture, drawWorkshopTexture, workshopShadowTexture } from './workshopTextures';

export type GarageFavorite = { slot: number; revision: number; readyForGame: number; vehicle: string; paint: string; wheels: string; head: string; plate: string; paintName?: string };
const slotCount = 4;
const stockWheel = 'svt_cobra';
const carScale = .034;

function buildGarage(scene: Scene) {
  const cube = new BoxGeometry(1, 1, 1);
  const block = (
    size: [number, number, number],
    position: [number, number, number],
    material: MeshStandardMaterial | MeshBasicMaterial,
  ) => {
    const mesh = new Mesh(cube, material);
    mesh.scale.set(...size);
    mesh.position.set(...position);
    scene.add(mesh);
    return mesh;
  };

  const concrete = concreteTexture(10, 7);
  const floor = new Mesh(new PlaneGeometry(23, 24), new MeshStandardMaterial({ color: 0x7d7a75, map: concrete, roughness: .92 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = 3.5;
  scene.add(floor);

  const wall = new MeshStandardMaterial({ color: 0x282c30, roughness: .85 });
  const metal = new MeshStandardMaterial({ color: 0x3c434b, roughness: .6, metalness: .24 });
  const seam = new MeshStandardMaterial({ color: 0x20262d, roughness: .75 });
  const amber = new MeshStandardMaterial({ color: 0xa6552b, roughness: .65 });
  const light = new MeshBasicMaterial({ color: 0xffe6b9 });
  const framing = new MeshStandardMaterial({ color: 0x62615a, roughness: .8 });
  block([18.7, 5, .28], [0, 2.5, -4.25], wall);
  block([.22, 3.9, 8], [-9.26, 1.95, -.2], wall);
  block([.22, 3.9, 8], [9.26, 1.95, -.2], wall);
  block([18.7, .33, .45], [0, 4.12, -3.96], metal);
  block([18.7, .1, .07], [0, .35, -4.05], amber);
  const shadow = workshopShadowTexture();
  const shadowMaterial = new MeshBasicMaterial({ map: shadow, transparent: true, depthWrite: false });
  const shadowGeometry = new PlaneGeometry(4.85, 2.55);
  const focusMaterial = new MeshBasicMaterial({ color: 0xff8144 });
  const hitMaterial = new MeshBasicMaterial({ visible: false });
  const hitGeometry = new PlaneGeometry(4.22, 5.75);
  const bays = Array.from({ length: slotCount }, (_, slot) => {
    const x = (slot - 1.5) * 4.34;
    block([.16, 3.32, .32], [x - 1.99, 1.66, -4.02], metal);
    block([3.67, 2.99, .1], [x, 1.6, -4.03], metal);
    for (let row = 0; row < 12; row++) block([3.64, .026, .025], [x, .26 + row * .235, -3.97], seam);
    block([2.5, .16, .075], [x, 3.18, -3.97], seam);
    block([2.2, .055, .025], [x, 3.18, -3.92], light);
    const number = drawWorkshopTexture(128, 64, ctx => {
      ctx.font = 'bold 42px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#e6bc98';
      ctx.fillText(String(slot + 1).padStart(2, '0'), 64, 34);
    });
    const sign = new Mesh(new PlaneGeometry(1.05, .525), new MeshBasicMaterial({ map: number, transparent: true }));
    sign.position.set(x, 3.61, -3.965);
    scene.add(sign);

    block([.045, .008, 5.55], [x - 2, .01, -.18], framing);
    block([.045, .008, 5.55], [x + 2, .01, -.18], framing);
    const marker = block([3.98, .012, .055], [x, .014, 2.59], framing);
    const surface = new Mesh(hitGeometry, hitMaterial);
    surface.rotation.x = -Math.PI / 2;
    surface.position.set(x, .024, -.12);
    surface.userData.slot = slot;
    scene.add(surface);

    const car = new Group();
    car.position.set(x, 0, -.2);
    car.rotation.y = -Math.PI / 2 + Math.PI / 9;
    car.userData.slot = slot;
    const carShadow = new Mesh(shadowGeometry, shadowMaterial);
    carShadow.rotation.x = -Math.PI / 2;
    carShadow.position.y = .022;
    carShadow.visible = false;
    car.add(carShadow);
    scene.add(car);
    return { x, car, carShadow, marker, surface };
  });
  return { bays, focusMaterial, framing };
}

export function openGarageBay(
  container: HTMLElement, assets: string, api: string, onSelect: (slot: number) => void,
) {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
  const scene = new Scene();
  scene.background = new Color(0x151719);
  const { bays, focusMaterial, framing } = buildGarage(scene);
  const key = new DirectionalLight(0xffeddb, 2.2);
  key.position.set(-7, 10, 6);
  const fill = new DirectionalLight(0xe4eeff, 1.15);
  fill.position.set(6, 5, -4);
  scene.add(key, fill, new AmbientLight(0xffffff, 1.35));

  const camera = new PerspectiveCamera(38, 1, .1, 120);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.minPolarAngle = Math.PI / 5.5;
  controls.maxPolarAngle = Math.PI / 2.13;
  controls.minAzimuthAngle = -.55;
  controls.maxAzimuthAngle = .55;
  controls.enableZoom = false;
  const ray = new Raycaster();
  const pointer = new Vector2();
  const pickables = bays.flatMap(bay => [bay.car, bay.surface]);
  const models = new Map<number, Awaited<ReturnType<typeof loadShowroomVehicle>>>();
  let visible = true;
  let selected: number | null = null;
  let frame = 0;
  let revision = 0;

  function render() {
    if (visible && container.clientWidth) renderer.render(scene, camera);
  }

  function focus(slot: number | null, animate = true) {
    selected = slot;
    bays.forEach((bay, i) => { bay.marker.material = slot === i ? focusMaterial : framing; });
    const bay = slot === null ? undefined : bays[slot];
    const horizontalFit = 10 / (Math.tan(camera.fov * Math.PI / 360) * camera.aspect);
    const distance = Math.max(12.8, horizontalFit);
    const target = new Vector3(bay?.x ?? 0, bay ? .75 : 1.05, bay ? -.2 : -.9);
    const position = bay
      ? new Vector3(bay.x + 1.1, 3.55, Math.max(5.5, 2.65 / (Math.tan(camera.fov * Math.PI / 360) * camera.aspect)))
      : new Vector3(0, distance * .34, distance);
    cancelAnimationFrame(frame);
    frame = 0;
    if (!animate || !visible || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      camera.position.copy(position);
      controls.target.copy(target);
      controls.enabled = true;
      if (!controls.update()) render();
      return;
    }
    const from = camera.position.clone();
    const look = controls.target.clone();
    const began = performance.now();
    controls.enabled = false;
    function move(now: number) {
      const progress = Math.min(1, (now - began) / 520);
      const eased = 1 - (1 - progress) ** 3;
      camera.position.lerpVectors(from, position, eased);
      controls.target.lerpVectors(look, target, eased);
      if (!controls.update()) render();
      if (progress < 1) frame = requestAnimationFrame(move);
      else { frame = 0; controls.enabled = true; }
    }
    frame = requestAnimationFrame(move);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!visible || !width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    focus(selected, false);
  }

  let pressed: { id: number; x: number; y: number } | undefined;
  renderer.domElement.addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) pressed = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  renderer.domElement.addEventListener('pointerup', event => {
    const start = pressed;
    pressed = undefined;
    if (!start || event.pointerId !== start.id || Math.hypot(start.x - event.clientX, start.y - event.clientY) > 6) return;
    const rect = renderer.domElement.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    ray.setFromCamera(pointer, camera);
    const [hit] = ray.intersectObjects(pickables, true);
    for (let object = hit?.object; object; object = object.parent ?? undefined) {
      if (Number.isInteger(object.userData.slot)) {
        onSelect(object.userData.slot);
        break;
      }
    }
  });
  controls.addEventListener('change', render);
  renderer.domElement.setAttribute('aria-label', '3D garage with four parking bays');
  container.append(renderer.domElement);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  async function loadFavorite(favorite: GarageFavorite) {
    const template = (templates as Record<string, PaintTemplate>)[favorite.vehicle];
    if (!template) throw new Error('This vehicle is not available in the 3D garage.');
    const model = await loadShowroomVehicle(assets, favorite.vehicle);
    const stockPaint = template.basePaint ?? 'blue';
    const wheels = model.supportsWheels(favorite.wheels) ? favorite.wheels : stockWheel;
    let body: BodyTexture[] = [];
    if (favorite.paint.startsWith('paintshop_')) {
      try {
        const response = await fetch(api, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'favorite_paint', slot: favorite.slot, paint: favorite.paint }),
        });
        if (response.ok) body = decodePaintshopBody(template, await response.arrayBuffer());
      } catch {
        // A favorite can outlive the archived texture. Keep the vehicle visible.
      }
    }
    const paint = model.paints?.[favorite.paint] ? favorite.paint : stockPaint;
    const originalPaint = paint !== favorite.paint && body.length === 0;
    try {
      await model.update(paint, wheels, body);
    } catch (error) {
      model.dispose();
      throw error;
    }
    return { model, originalPaint, originalWheels: wheels !== favorite.wheels };
  }

  return {
    focus,
    setVisible(value: boolean) {
      visible = value;
      if (visible) resize();
      else { cancelAnimationFrame(frame); controls.enabled = true; }
    },
    async setFavorites(favorites: GarageFavorite[]) {
      const version = ++revision;
      const results = await Promise.allSettled(favorites.map(loadFavorite));
      if (version !== revision) {
        for (const result of results) if (result.status === 'fulfilled') result.value.model.dispose();
        return [];
      }
      for (const model of models.values()) model.dispose();
      models.clear();
      bays.forEach(bay => { bay.carShadow.visible = false; });
      const notes = results.map((result, index) => {
        const { slot } = favorites[index];
        if (result.status === 'rejected') return { slot, message: '3D preview unavailable for this favorite.' };
        const { model, originalPaint, originalWheels } = result.value;
        const bounds = new Box3().setFromObject(model.object);
        const center = bounds.getCenter(new Vector3());
        model.object.scale.setScalar(carScale);
        model.object.position.set(-center.x * carScale, -bounds.min.y * carScale + .025, -center.z * carScale);
        models.set(slot, model);
        bays[slot].car.add(model.object);
        bays[slot].carShadow.visible = true;
        const message = originalPaint && originalWheels ? 'Showing stock paint and wheels.'
          : originalPaint ? 'Showing stock paint.' : originalWheels ? 'Showing stock wheels.' : '';
        return { slot, message };
      });
      render();
      return notes;
    },
  };
}
