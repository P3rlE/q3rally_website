import { CanvasTexture, Color, Mesh, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader, type Material } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

type Materials = {
  vehicles: Record<string, Record<string, Record<string, string>>>;
  wheels: Record<string, Record<string, string>>;
};
export type BodyTexture = { canvas: HTMLCanvasElement; texture: string };

let materials: Promise<Materials> | undefined;

function loadMaterials(base: string) {
  materials ??= fetch(base + 'materials.json').then(response => {
    if (!response.ok) throw new Error('Showroom materials unavailable');
    return response.json() as Promise<Materials>;
  }).catch(error => {
    materials = undefined;
    throw error;
  });
  return materials;
}

export function configureVehicleTexture(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  texture.flipY = false;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  return texture;
}

export async function loadShowroomVehicle(base: string, vehicle: string) {
  const [model, variants] = await Promise.all([
    new GLTFLoader().loadAsync(base + vehicle + '.glb'),
    loadMaterials(base),
  ]);
  const paints = variants.vehicles[vehicle];
  const meshes: Mesh[] = [];
  const surfaces: { name: string; material: MeshStandardMaterial }[] = [];
  const originals = new Set<Material>();
  model.scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    meshes.push(node);
    for (const original of [node.material].flat()) originals.add(original);
    const material = new MeshStandardMaterial({ color: 0x3a3a3a, roughness: .78 });
    node.material = material;
    surfaces.push({ name: node.userData.surface, material });
  });
  for (const material of originals) material.dispose();

  const loader = new TextureLoader();
  let textures = new Map<string, Texture>();
  let liveBody: Texture[] = [];
  let generation = 0;

  async function update(paint: string, wheels: string, body: BodyTexture[] = []) {
    const current = ++generation;
    const maps: Record<string, string> = { ...paints?.[paint], ...variants.wheels[wheels] };
    if (!paints?.[paint] || !maps.w_rim) throw new Error('Unsupported showroom setup');
    const next = new Map<string, Texture>();
    const loaded = await Promise.allSettled([...new Set(Object.values(maps))].map(async filename => {
      const replacement = body.find(layer => layer.texture === filename);
      const texture = replacement ? new CanvasTexture(replacement.canvas) : await loader.loadAsync(base + filename);
      next.set(filename, configureVehicleTexture(texture));
    }));
    if (current !== generation || loaded.some(result => result.status === 'rejected')) {
      for (const texture of next.values()) texture.dispose();
      if (current === generation) throw new Error('Could not load showroom textures');
      return;
    }
    for (const { name, material } of surfaces) {
      material.map = next.get(maps[name]) ?? null;
      material.color = new Color(material.map ? 0xffffff : 0x3a3a3a);
      material.needsUpdate = true;
    }
    for (const texture of textures.values()) texture.dispose();
    textures = next;
    liveBody = body.flatMap(({ texture }) => next.has(texture) ? [next.get(texture)!] : []);
  }

  return {
    object: model.scene, meshes, paints, surfaces,
    supportsWheels(wheels: string) { return Boolean(variants.wheels[wheels]?.w_rim); },
    get ready() { return textures.size !== 0; },
    update,
    refreshBody() { for (const texture of liveBody) texture.needsUpdate = true; },
    cancelUpdate() { generation++; },
    dispose() {
      generation++;
      for (const texture of textures.values()) texture.dispose();
      for (const { material } of surfaces) material.dispose();
      for (const mesh of meshes) mesh.geometry.dispose();
      model.scene.removeFromParent();
    },
  };
}
