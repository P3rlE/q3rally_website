import {
  AmbientLight, Box3, CylinderGeometry, DirectionalLight, Group, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PlaneGeometry, RingGeometry, Vector3, type BufferGeometry, type Material,
} from 'three';
import { workshopShadowTexture } from './workshopTextures';

const modelScale = .034;

export function createGalleryStage(bounds: Box3) {
  const origin = bounds.getCenter(new Vector3());
  origin.y = bounds.min.y;
  const size = bounds.getSize(new Vector3()).multiplyScalar(modelScale);
  const radius = Math.max(2.62, Math.hypot(size.x, size.z) * .55);
  const root = new Group();
  root.position.copy(origin);
  root.scale.setScalar(1 / modelScale);

  const shadow = workshopShadowTexture();
  const floor = new Mesh(new PlaneGeometry(104, 104), new MeshStandardMaterial({ color: 0x1d2126, roughness: .88 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -.29;
  root.add(floor);

  const base = new Mesh(new CylinderGeometry(radius + .04, radius + .11, .26, 96),
    new MeshStandardMaterial({ color: 0x242b31, roughness: .58, metalness: .22 }));
  base.position.y = -.16;
  root.add(base);
  const deck = new Mesh(new CylinderGeometry(radius, radius + .025, .04, 96),
    new MeshStandardMaterial({ color: 0x474b4f, roughness: .7, metalness: .16 }));
  deck.position.y = -.02;
  root.add(deck);

  const rim = new Mesh(new RingGeometry(radius - .065, radius - .023, 96),
    new MeshBasicMaterial({ color: 0xca723c }));
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = .008;
  root.add(rim);

  const contact = new Mesh(new PlaneGeometry(size.x * 1.18, size.z * 1.47),
    new MeshBasicMaterial({ map: shadow, transparent: true, opacity: .78, depthWrite: false }));
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = .013;
  root.add(contact);

  const lights = new Group();
  const key = new DirectionalLight(0xfffcf8, 2.35);
  key.position.set(5, 6, 4);
  const fill = new DirectionalLight(0xf0f6ff, 1.25);
  fill.position.set(-5, 4, -4);
  const edge = new DirectionalLight(0xffffff, .52);
  edge.position.set(-3, 5, 3);
  lights.add(key, fill, edge, new AmbientLight(0xffffff, 1.1));

  return {
    root, lights,
    dispose() {
      const materials = new Set<Material>();
      const geometries = new Set<BufferGeometry>();
      root.traverse(node => {
        if (!(node instanceof Mesh)) return;
        geometries.add(node.geometry);
        for (const material of [node.material].flat()) materials.add(material);
      });
      for (const material of materials) material.dispose();
      for (const geometry of geometries) geometry.dispose();
      shadow.dispose();
      root.removeFromParent();
      lights.removeFromParent();
    },
  };
}
