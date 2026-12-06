import { Box3, Raycaster, Triangle, Vector2, Vector3, type Mesh } from 'three';

export type PaintLocation = { texture: number; mesh: string; face: number; u: number; v: number };
export type PaintUvLayout = ReturnType<typeof createPaintUvLayout>;

const atlasSize = 512;

function faceTriangle(mesh: Mesh, face: number, attribute: 'position' | 'uv') {
  const { index } = mesh.geometry;
  const data = mesh.geometry.getAttribute(attribute);
  const point = (corner: number) => {
    const offset = face * 3 + corner;
    const vertex = index?.getX(offset) ?? offset;
    const value = new Vector3(data.getX(vertex), data.getY(vertex), attribute === 'position' ? data.getZ(vertex) : 0);
    return attribute === 'position' ? value.applyMatrix4(mesh.matrixWorld) : value;
  };
  return new Triangle(point(0), point(1), point(2));
}

function mapPoint(point: Vector3, source: Triangle, destination: Triangle) {
  const weights = source.getBarycoord(point, new Vector3());
  return weights && destination.a.clone().multiplyScalar(weights.x)
    .addScaledVector(destination.b, weights.y).addScaledVector(destination.c, weights.z);
}

function uvIslandPaths(mesh: Mesh) {
  const { index } = mesh.geometry;
  const uv = mesh.geometry.getAttribute('uv');
  const count = (index?.count ?? uv.count) / 3;
  const triangles: [Vector2, Vector2, Vector2][] = [];
  const parents: number[] = [];
  const edges = new Map<string, number>();
  const key = (point: Vector2) => Math.round(point.x * 100000) + ',' + Math.round(point.y * 100000);
  function root(face: number) {
    while (parents[face] !== face) {
      parents[face] = parents[parents[face]];
      face = parents[face];
    }
    return face;
  }
  for (let face = 0; face < count; face++) {
    parents.push(face);
    const points = [0, 1, 2].map(corner => {
      const offset = face * 3 + corner;
      const vertex = index?.getX(offset) ?? offset;
      return new Vector2(uv.getX(vertex), uv.getY(vertex));
    }) as [Vector2, Vector2, Vector2];
    triangles.push(points);
    const corners = points.map(key);
    corners.forEach((start, corner) => {
      const end = corners[(corner + 1) % 3];
      if (start === end) return;
      const edge = [start, end].sort().join('/');
      const previous = edges.get(edge);
      if (previous === undefined) edges.set(edge, face);
      else parents[root(face)] = root(previous);
    });
  }

  const paths = new Map<number, Path2D>();
  return triangles.map(([a, b, c], face) => {
    const island = root(face);
    const path = paths.get(island) ?? new Path2D();
    const winding = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const [second, third] = winding >= 0 ? [b, c] : [c, b];
    path.moveTo(a.x * atlasSize, a.y * atlasSize);
    path.lineTo(second.x * atlasSize, second.y * atlasSize);
    path.lineTo(third.x * atlasSize, third.y * atlasSize);
    path.closePath();
    paths.set(island, path);
    return path;
  });
}

export function createPaintUvLayout(meshes: Mesh[], maps: Record<string, string>, textures: readonly string[]) {
  const surfaces = new Map<string, { mesh: Mesh; texture: number; paths?: Path2D[] }>();
  for (const mesh of meshes) {
    const texture = textures.indexOf(maps[mesh.userData.surface]);
    if (texture >= 0 && mesh.geometry.hasAttribute('uv')) surfaces.set(mesh.name, { mesh, texture });
  }
  function location(mesh: string, face: number, uv: Vector2): PaintLocation | undefined {
    const surface = surfaces.get(mesh);
    if (!surface || uv.x < 0 || uv.x > 1 || uv.y < 0 || uv.y > 1) return;
    return {
      texture: surface.texture, mesh, face,
      u: Math.min(atlasSize - 1, Math.round(uv.x * atlasSize)),
      v: Math.min(atlasSize - 1, Math.round(uv.y * atlasSize)),
    };
  }

  let halfWidth: number | undefined;
  function oppositeSide(source: PaintLocation) {
    const surface = surfaces.get(source.mesh);
    if (!surface || surface.texture !== source.texture) return;
    const { mesh } = surface;
    if (source.face * 3 + 2 >= (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('uv').count)) return;
    if (halfWidth === undefined) {
      const bounds = new Box3();
      for (const { mesh } of surfaces.values()) bounds.expandByObject(mesh);
      halfWidth = Math.max(-bounds.min.z, bounds.max.z);
    }

    // The exported models face along X and use Z for left/right, with the centerline at Z = 0.
    const body = faceTriangle(mesh, source.face, 'position');
    if (Math.abs(body.getNormal(new Vector3()).z) < .35) return;
    const uv = faceTriangle(mesh, source.face, 'uv');
    const nearestUv = uv.closestPointToPoint(new Vector3(source.u / atlasSize, source.v / atlasSize, 0), new Vector3());
    const point = mapPoint(nearestUv, uv, body);
    if (!point || Math.abs(point.z) < halfWidth * .4) return;
    const side = -Math.sign(point.z);
    const ray = new Raycaster(new Vector3(point.x, point.y, side * (halfWidth + 1)), new Vector3(0, 0, -side));
    const [hit] = ray.intersectObjects(meshes, false);
    if (!hit?.uv || hit.faceIndex == null || Math.abs(hit.point.z + point.z) > halfWidth * .15) return;
    const placement = location(hit.object.name, hit.faceIndex, hit.uv);
    if (!placement) return;
    if (placement.texture === source.texture && Math.hypot(placement.u - source.u, placement.v - source.v) < 3) {
      return 'shared' as const;
    }

    const target = faceTriangle(hit.object as Mesh, hit.faceIndex, 'position');
    if (Math.abs(target.getNormal(new Vector3()).z) < .35) return;
    const targetUv = faceTriangle(hit.object as Mesh, hit.faceIndex, 'uv');
    for (const triangle of [body, target]) triangle.a.z = triangle.b.z = triangle.c.z = 0;
    // Compare the two texture axes through the same longitudinal/vertical model plane.
    function axis(u: number, v: number) {
      const modelPoint = mapPoint(uv.a.clone().add(new Vector3(u, v, 0)), uv, body);
      return modelPoint && mapPoint(modelPoint, target, targetUv);
    }
    const origin = axis(0, 0), right = axis(1, 0), down = axis(0, 1);
    if (!origin || !right || !down) return;
    right.sub(origin);
    down.sub(origin);
    const flipX = right.x * down.y - right.y * down.x < 0;
    return { placement, right, down, flipX };
  }

  return {
    location,
    oppositeSide,
    path(location: PaintLocation) {
      const surface = surfaces.get(location.mesh);
      if (!surface || surface.texture !== location.texture) return;
      surface.paths ??= uvIslandPaths(surface.mesh);
      return surface.paths[location.face];
    },
  };
}
