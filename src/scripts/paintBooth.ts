import {
  AmbientLight, Box3, BoxGeometry, DirectionalLight, Group, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PlaneGeometry, Vector3, type BufferGeometry, type Material,
} from 'three';
import { concreteTexture, workshopShadowTexture } from './workshopTextures';

const modelScale = .034;
type Dimensions = [number, number, number];

export function createPaintBooth(bounds: Box3, meshes: Mesh[]) {
  const origin = bounds.getCenter(new Vector3());
  origin.y = bounds.min.y;
  const size = bounds.getSize(new Vector3()).multiplyScalar(modelScale);
  const root = new Group();
  root.position.copy(origin);
  root.scale.setScalar(1 / modelScale);
  const cube = new BoxGeometry(1, 1, 1);
  const plane = new PlaneGeometry(1, 1);
  const concrete = concreteTexture(9, 8);
  const shadowMap = workshopShadowTexture();

  const mat = (color: number, roughness = .88) => new MeshStandardMaterial({ color, roughness });
  const panels = mat(0x42494f);
  const panelsAlt = mat(0x3c4349);
  const metal = mat(0x272d32, .67);
  const seam = mat(0x202428);
  const edges = mat(0x7d817f);
  const orange = mat(0x925132);
  const diffuser = new MeshBasicMaterial({ color: 0xf1f5f6, toneMapped: false });
  const floor = new MeshStandardMaterial({ color: 0xaaa9a4, map: concrete, roughness: .94 });
  const contact = new MeshBasicMaterial({ map: shadowMap, transparent: true, opacity: .8, depthWrite: false });

  function block(parent: Group, dimensions: Dimensions, position: Dimensions, material: Material) {
    const mesh = new Mesh(cube, material);
    mesh.scale.set(...dimensions);
    mesh.position.set(...position);
    parent.add(mesh);
  }

  function ground(width: number, depth: number, x: number, z: number, material: Material, y = 0) {
    const mesh = new Mesh(plane, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.scale.set(width, depth, 1);
    mesh.position.set(x, y, z);
    root.add(mesh);
  }

  ground(19, 17, 0, 0, floor);
  ground(size.x * 1.17, size.z * 1.38, 0, 0, contact, .008);
  for (const mesh of meshes) {
    if (mesh.userData.surface !== 'w_tread') continue;
    const wheel = new Box3().setFromObject(mesh).getCenter(new Vector3()).sub(origin).multiplyScalar(modelScale);
    ground(.88, .61, wheel.x, wheel.z, contact, .012);
  }
  for (const side of [-1, 1]) {
    block(root, [5.74, .012, .038], [0, .008, side * 1.49], edges);
    block(root, [.5, .012, .065], [2.67, .012, side * 1.49], orange);
    block(root, [.042, .012, .49], [2.89, .012, side * 1.25], orange);
  }
  const vent = new Group();
  root.add(vent);
  block(vent, [4.1, .014, .31], [-.12, .007, -2.57], seam);
  for (let step = 0; step < 21; step++) {
    block(vent, [.063, .012, .26], [-2.04 + step * .193, .015, -2.57], edges);
  }

  const wallDepth = 4.05;
  const wallWidth = 3.18;
  const wallHeight = 3.24;
  const walls: { group: Group; axis: 'x' | 'z'; direction: number; distance: number }[] = [];

  function createWall(axis: 'x' | 'z', direction: number, distance: number) {
    const group = new Group();
    group.position[axis] = direction * distance;
    // Each local facade faces +Z. Turn it into the room.
    group.rotation.y = axis === 'x' ? -direction * Math.PI / 2 : (direction > 0 ? Math.PI : 0);
    walls.push({ group, axis, direction, distance });
    root.add(group);
    return group;
  }

  function sideWall(direction: number) {
    const wall = createWall('z', direction, wallWidth);
    block(wall, [8.14, wallHeight, .10], [0, wallHeight / 2, -.06], metal);
    for (let panel = 0; panel < 8; panel++) {
      const x = -3.55 + panel * 1.015;
      block(wall, [.99, 2.95, .045], [x, 1.61, .004], panel % 2 ? panels : panelsAlt);
    }
    block(wall, [8.12, .16, .055], [0, .26, .034], seam);
    block(wall, [8.12, .035, .06], [0, .42, .036], orange);
    block(wall, [8.1, .12, .41], [0, 3.16, .165], metal);
    for (const x of [-2.54, -.02, 2.5]) {
      block(wall, [.34, 1.6, .076], [x, 1.95, .058], metal);
      block(wall, [.225, 1.43, .023], [x, 1.95, .103], diffuser);
      block(wall, [1.12, .075, .095], [x, 3.025, .32], diffuser);
    }
  }
  sideWall(-1);
  sideWall(1);

  const rear = createWall('x', -1, wallDepth);
  block(rear, [6.45, wallHeight, .12], [0, wallHeight / 2, -.065], panelsAlt);
  block(rear, [6.42, .17, .08], [0, 3.12, .053], metal);
  block(rear, [6.1, .06, .03], [0, 2.97, .076], orange);
  block(rear, [2.92, .13, .56], [.7, 1, .34], edges);
  block(rear, [2.65, .52, .45], [.7, .675, .34], metal);
  block(rear, [2.54, .032, .025], [.7, .83, .576], edges);
  block(rear, [.13, .49, .43], [-.62, .245, .34], metal);
  block(rear, [.13, .49, .43], [2.01, .245, .34], metal);
  block(rear, [2.93, .12, .24], [.7, 2.18, .16], metal);
  block(rear, [2.53, .048, .027], [.7, 2.094, .225], diffuser);
  for (let row = 0; row < 7; row++) block(rear, [2.88, .055, .028], [.7, 1.16 + row * .118, .022], metal);
  const toolCabinet = 2.67;
  block(rear, [.94, 1.11, .65], [toolCabinet, .61, .365], metal);
  for (let row = 0; row < 5; row++) {
    block(rear, [.88, .165, .031], [toolCabinet, .218 + row * .178, .701], orange);
    block(rear, [.46, .027, .033], [toolCabinet, .248 + row * .178, .722], edges);
  }
  for (const z of [-2.25, 2.27]) {
    block(rear, [.18, .48, .17], [z, 1.33, .18], metal);
    block(rear, [.11, .36, .05], [z, 1.33, .285], panelsAlt);
  }

  const portal = createWall('x', 1, wallDepth);
  for (const side of [-1, 1]) block(portal, [.31, 3.2, .26], [side * 3.15, 1.6, -.015], metal);
  block(portal, [6.5, .26, .28], [0, 3.16, -.013], metal);
  block(portal, [3.6, .065, .075], [0, 2.99, .081], diffuser);

  const lights = new Group();
  const key = new DirectionalLight(0xfffcf6, 2.1);
  key.position.set(4, 8, 3);
  const fill = new DirectionalLight(0xf5f8ff, 1.37);
  fill.position.set(-2, 4, -5);
  const rim = new DirectionalLight(0xffffff, .55);
  rim.position.set(-4, 3, 3);
  lights.add(key, fill, rim, new AmbientLight(0xffffff, 1.32));

  return {
    root, lights,
    setCamera(position: Vector3) {
      // Cut away any near wall that would occlude the car when orbiting.
      for (const { group, axis, direction, distance } of walls) {
        group.visible = (position[axis] - origin[axis]) * modelScale * direction < distance - .24;
      }
    },
    dispose() {
      const materials = new Set<Material>();
      const geometries = new Set<BufferGeometry>();
      root.traverse(node => {
        if (!(node instanceof Mesh)) return;
        for (const material of [node.material].flat()) materials.add(material);
        geometries.add(node.geometry);
      });
      for (const material of materials) material.dispose();
      for (const geometry of geometries) geometry.dispose();
      concrete.dispose();
      shadowMap.dispose();
      root.removeFromParent();
      lights.removeFromParent();
    },
  };
}
