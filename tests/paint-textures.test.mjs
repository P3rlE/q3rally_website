import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'three/addons/libs/fflate.module.js';
import { readFileSync } from 'node:fs';
import { BufferGeometry, Float32BufferAttribute, Mesh, Vector2 } from 'three';
import { exportPaint, paintBody } from '../src/scripts/paintTextures.ts';
import { createPaintUvLayout } from '../src/scripts/paintUv.ts';
const templates = JSON.parse(readFileSync(new URL('../src/data/paintshopVehicles.json', import.meta.url), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('../src/data/garageCatalog.json', import.meta.url), 'utf8'));
const showroom = JSON.parse(readFileSync(new URL('../public/garage/showroom/materials.json', import.meta.url), 'utf8'));

test('sticker catalogue includes PNG assets and defaults to readable copies for lettered artwork', () => {
  const { stickers, categories } = JSON.parse(readFileSync(new URL('../src/data/paintshopStickers.json', import.meta.url), 'utf8'));
  const motifs = new Map(stickers.map(sticker => [sticker.id, sticker]));
  assert.equal(motifs.size, stickers.length);
  assert.deepEqual(new Set(stickers.map(sticker => sticker.category)), new Set(categories));
  for (const { id } of stickers) {
    const png = readFileSync(new URL('../public/garage/stickers/' + id + '.png', import.meta.url));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', id);
  }
  for (const id of ['word_speed', 'world_dustbowl', 'mark_tow', 'ach_distance', 'pace_left_3']) {
    assert.equal(motifs.get(id).keepReadable, true, id);
  }
  for (const id of ['stripe_fade', 'pat_tiger', 'pace_left_hairpin']) {
    assert.equal(Boolean(motifs.get(id).keepReadable), false, id);
  }
});

test('copies a door sticker across the model into the matching texture and UV axes', () => {
  function door(name, z, uv) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, 0, z, 1, 0, z, -1, 2, z], 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.setIndex(z > 0 ? [0, 1, 2] : [0, 2, 1]);
    const mesh = new Mesh(geometry);
    mesh.name = mesh.userData.surface = name;
    return mesh;
  }
  const left = door('left', 1, [0, 0, .5, 0, 0, .5]);
  const right = door('right', -1, [.5, .5, .5, 1, 1, .5]);
  const layout = createPaintUvLayout([left, right], { left: 'l', right: 'r' }, ['l', 'r']);
  const source = layout.location('left', 0, new Vector2(.125, .25));
  const copy = layout.oppositeSide(source);
  assert.deepEqual(copy.placement, { texture: 1, mesh: 'right', face: 0, u: 384, v: 320 });
  assert.deepEqual([copy.right.x, copy.right.y, copy.down.x, copy.down.y], [0, 1, 1, 0]);
  // With these UV axes, the asymmetric end of the decal has to flip horizontally
  // after rotation to keep pointing toward the front of the car.
  assert.equal(copy.flipX, true);
  assert.deepEqual(layout.oppositeSide(copy.placement).placement, source);

  const aligned = door('aligned', -1, [.5, .5, 1, .5, .5, 1]);
  const alignedLayout = createPaintUvLayout([left, aligned], { left: 'l', aligned: 'r' }, ['l', 'r']);
  assert.equal(alignedLayout.oppositeSide(source).flipX, false);

  const shared = door('shared', -1, [0, 0, .5, 0, 0, .5]);
  const sharedLayout = createPaintUvLayout([left, shared], { left: 'l', shared: 'l' }, ['l']);
  assert.equal(sharedLayout.oppositeSide(source), 'shared');
});

function canvas(pixels) {
  return {
    width: 1,
    height: pixels.length / 4,
    getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(pixels) }) }),
  };
}

test('redrawing a transparent atlas clears pixels from the previous design', () => {
  const data = new Uint8ClampedArray([241, 240, 235, 255]);
  const context = {
    canvas: { width: 1, height: 1 },
    clearRect(x, y, width, height) {
      assert.deepEqual([x, y, width, height], [0, 0, 1, 1]);
      data.fill(0);
    },
    drawImage() { /* a fully transparent source leaves the destination unchanged */ },
    getImageData: () => ({ data }),
    putImageData() {},
  };
  paintBody(context, {}, {
    baseColor: '#eb531b', stripeColor: '#f4eee3', stripes: 'none', raceNumber: '', numberPosition: 'hood',
  }, templates.alpine);
  assert.deepEqual([...data], [0, 0, 0, 0]);
});

test('preserves the Gremlin window color in its shared body texture', () => {
  const data = new Uint8ClampedArray([52, 19, 96, 255, 17, 25, 63, 255]);
  const context = {
    canvas: { width: 2, height: 1 },
    clearRect() {},
    drawImage() {},
    getImageData: () => ({ data }),
    putImageData() {},
  };
  paintBody(context, {}, {
    baseColor: '#eb531b', stripeColor: '#f4eee3', stripes: 'none', raceNumber: '', numberPosition: 'hood',
  }, templates.gremlin);
  assert.deepEqual([...data.slice(0, 4)], [52, 19, 96, 255]);
  assert.notDeepEqual([...data.slice(4)], [17, 25, 63, 255]);
});

test('Alpine roof recolors the factory white panel and preserves the surrounding atlases', () => {
  const { context, pixel } = atlas([234, 234, 234, 255]);
  const paint = {
    baseColor: '#eb531b', stripeColor: '#ffffff', stripes: 'none', raceNumber: '', numberPosition: 'roof',
  };
  paintBody(context, {}, paint, templates.alpine);
  assert.deepEqual(pixel(270, 320), [234, 234, 234, 255]);
  paintBody(context, {}, { ...paint, roofColor: '#8164bf' }, templates.alpine);
  assert.deepEqual(pixel(270, 320), [129, 100, 191, 255]);
  assert.deepEqual(pixel(270, 240), [234, 234, 234, 255]);
});

test('Camaro roof color applies to the body atlas beneath the racing stripe', () => {
  const paint = {
    baseColor: '#d65d20', roofColor: '#10acce', stripeColor: '#ffffff',
    stripes: 'single', raceNumber: '', numberPosition: 'roof',
  };
  const { context, pixel } = atlas([20, 30, 169, 255]);
  paintBody(context, {}, paint, templates.camaro);
  assert.deepEqual(pixel(220, 275), [16, 172, 206, 255]);
  assert.deepEqual(pixel(253, 275), [255, 255, 255, 255]);
  assert.deepEqual(pixel(220, 160), [214, 93, 32, 255]);
  paintBody(context, {}, paint, templates.camaro, 1);
  assert.deepEqual(pixel(220, 275), [214, 93, 32, 255]);
});

test('Slingshot recolors the separate fabric roof while keeping the rear window', () => {
  const paint = {
    baseColor: '#eb531b', roofColor: '#46c9ae', stripeColor: '#ffffff',
    stripes: 'none', raceNumber: '', numberPosition: 'roof',
  };
  const fabric = atlas([150, 116, 72, 255]);
  const glass = atlas([69, 72, 74, 255]);
  paintBody(fabric.context, {}, paint, templates.slingshot, 1);
  paintBody(glass.context, {}, paint, templates.slingshot, 1);
  assert.notDeepEqual(fabric.pixel(260, 260), [150, 116, 72, 255]);
  assert.deepEqual(glass.pixel(400, 260), [69, 72, 74, 255]);
});

function atlas(original) {
  const width = 512;
  const data = new Uint8ClampedArray(width * width * 4);
  const context = {
    canvas: { width, height: width },
    clearRect() {},
    drawImage() { for (let offset = 0; offset < data.length; offset += 4) data.set(original, offset); },
    getImageData: () => ({ data }),
    putImageData() {},
  };
  return {
    context,
    pixel(x, y) {
      const offset = (y * width + x) * 4;
      return [...data.subarray(offset, offset + 4)];
    },
  };
}

test('exports an Alpine skin, game texture and garage icon with bottom-up TGA rows', async () => {
  const body = canvas([255, 0, 0, 255, 0, 255, 0, 255]);
  const icon = canvas([0, 0, 255, 255]);
  const { id, file } = await exportPaint('alpine', templates.alpine, [body], icon);
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const folder = 'models/players/alpine/';
  assert.match(id, /^paintshop_[a-f0-9]{16}$/);
  assert.deepEqual(Object.keys(files), [
    folder + id + '.skin',
    folder + id + '.tga',
    folder + 'icon_' + id + '.tga',
  ]);
  assert.match(strFromU8(files[folder + id + '.skin']), new RegExp(`^b_main,${folder}${id}\\.tga$`, 'm'));
  const tga = files[folder + id + '.tga'];
  assert.deepEqual([...tga.slice(12, 18)], [1, 0, 2, 0, 24, 0]);
  assert.deepEqual([...tga.slice(18)], [0, 255, 0, 0, 0, 255]);
});

test('exports vehicle-specific body surfaces and keeps factory texture paths', async () => {
  const body = canvas([255, 0, 0, 255]);
  const icon = canvas([0, 0, 255, 255]);
  for (const [vehicle, surface, original] of [
    ['viper', 'Main', 'Windows,models/players/viper/windows.tga'],
    ['roadster', 'b_main', 'b_steer,models/gibs/steer.tga'],
  ]) {
    const { id, file } = await exportPaint(vehicle, templates[vehicle], [body], icon);
    const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const folder = 'models/players/' + vehicle + '/';
    const skin = strFromU8(files[folder + id + '.skin']).split('\n');
    assert.ok(skin.includes(surface + ',' + folder + id + '.tga'));
    assert.ok(skin.includes(original));
  }
});

test('exports every Camaro texture with a separate path and binds the matching surfaces', async () => {
  const textures = Array.from({ length: 4 }, (_, index) => canvas([index, 0, 0, 255]));
  const { id, file } = await exportPaint('camaro', templates.camaro, textures, canvas([0, 0, 0, 255]));
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const folder = 'models/players/camaro/';
  const names = [id, id + '_2', id + '_3', id + '_4'];
  assert.deepEqual(names.map(name => files[folder + name + '.tga'][20]), [0, 1, 2, 3]);
  const skin = strFromU8(files[folder + id + '.skin']).split('\n');
  for (const [index, surface] of ['Body1', 'Base', 'BumperF1', 'MirrorL1'].entries()) {
    assert.ok(skin.includes(surface + ',' + folder + names[index] + '.tga'));
  }
});

test('every Web Garage vehicle has a Paintshop template with matching showroom textures', () => {
  assert.deepEqual(Object.keys(templates).sort(), Object.keys(catalog.vehicles).sort());
  for (const [vehicle, template] of Object.entries(templates)) {
    const layers = [template.texture, ...(template.extraTextures ?? [])];
    const stock = Object.values(showroom.vehicles[vehicle][template.basePaint ?? 'blue']);
    assert.ok(layers.every(layer => stock.includes(layer)), vehicle);
    for (const placement of Object.values(template.numbers)) {
      assert.ok(layers[placement[4] ?? 0], vehicle);
    }
    const zone = template.roofZone;
    assert.ok(zone && layers[zone.layer], vehicle);
    assert.ok(zone.outline.length >= 3 && zone.outline.flat().every(value => Number.isFinite(value) && value >= 0 && value <= 512), vehicle);
  }
  assert.deepEqual(Object.keys(templates).filter(id => templates[id].roofZone.panel === 'hood'),
    ['cobra', 'db12', 'gt500', 'reaper', 'roadster']);
});

test('uses the game rank requirements for the seven locked vehicles', () => {
  const ranks = Object.fromEntries(Object.entries(catalog.vehicles)
    .filter(([, vehicle]) => vehicle.unlockRank)
    .map(([id, vehicle]) => [id, vehicle.unlockRank]));
  assert.deepEqual(ranks, {
    bountyhunter: 'Street Newbie',
    cutlass: 'Track Learner',
    gt500: 'Track Dominator',
    gtr: 'Grand Champion',
    mustang: 'Pro Racer',
    ridgeback: 'Street Racer',
    skyline: 'Racing Legend',
  });
  assert.equal(templates.bountyhunter.basePaint, 'highway');
});
