export type Paint = {
  baseColor: string;
  roofColor?: string;
  stripeColor: string;
  stripes: 'none' | 'single' | 'twin';
  raceNumber: string;
  numberPosition: string;
  stickers?: string;
};

type RoofZone = { layer: number; outline: number[][]; panel?: 'hood'; neutral?: number; preserveWindow?: boolean };

export type PaintTemplate = {
  texture: string;
  extraTextures?: string[];
  basePaint?: string;
  tintChannels?: string[];
  roofZone?: RoofZone;
  preserveViolet?: boolean;
  stripeRegions: number[][];
  stripesCoverTrim?: boolean;
  numbers: Record<string, number[]>;
  skin: Record<string, string | number>;
};

export function paintLayerNames(template: PaintTemplate) {
  return [template.texture, ...(template.extraTextures ?? [])];
}

function rgb(hex: string) {
  return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
}

const roofMasks = new WeakMap<RoofZone, Uint8Array>();

function roofMask(zone: RoofZone) {
  const cached = roofMasks.get(zone);
  if (cached) return cached;

  const size = 512;
  const mask = new Uint8Array(size * size);
  // Rasterize the roof outline in texture space. Keep partial coverage at panel edges.
  for (let y = 0; y < size; y++) {
    const scan = y + .5;
    const intersections: number[] = [];
    zone.outline.forEach(([x, y], index) => {
      const [nextX, nextY] = zone.outline[(index + 1) % zone.outline.length];
      if ((y > scan) !== (nextY > scan)) {
        intersections.push(x + (scan - y) * (nextX - x) / (nextY - y));
      }
    });
    intersections.sort((a, b) => a - b);
    for (let index = 0; index + 1 < intersections.length; index += 2) {
      const left = Math.max(0, intersections[index]);
      const right = Math.min(size, intersections[index + 1]);
      for (let x = Math.floor(left); x < right; x++) {
        const coverage = Math.min(x + 1, right) - Math.max(x, left);
        mask[y * size + x] = Math.round(coverage * 255);
      }
    }
  }
  roofMasks.set(zone, mask);
  return mask;
}

export function paintBody(context: CanvasRenderingContext2D, original: CanvasImageSource, paint: Paint, template: PaintTemplate, layer = 0) {
  // Coordinates use the 512 × 512 body atlas. Saturated factory paint defines the mask.
  const { width, height } = context.canvas;
  // Transparent areas of the atlas must start clean, including behind the previous number.
  context.clearRect(0, 0, width, height);
  context.drawImage(original, 0, 0, width, height);
  const tint = template.tintChannels?.[layer] ?? 'blue';
  const zone = template.roofZone?.layer === layer && paint.roofColor ? template.roofZone : undefined;
  const coverage = zone && roofMask(zone);
  const roof = coverage && rgb(paint.roofColor!);
  if (tint !== 'none' || coverage) {
    const texture = context.getImageData(0, 0, width, height);
    const pixels = texture.data;
    const body = rgb(paint.baseColor);
    const stripe = rgb(paint.stripeColor);
    // Regions specify the bounds along the stripe, its center, axis and texture layer.
    const regions = paint.stripes === 'none' || tint === 'none'
      ? [] : template.stripeRegions.filter(([, , , , index = 0]) => index === layer);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        const red = pixels[offset];
        const green = pixels[offset + 1];
        const blue = pixels[offset + 2];
        if (!pixels[offset + 3] || (template.preserveViolet && red > green + 8)) continue;
        const primary = tint === 'green' ? green : blue;
        const other = tint === 'green' ? blue : green;
        const paintMask = tint === 'none' ? 0 : Math.min(1, Math.max(0, (primary - Math.max(red, other) - 16) / 38));
        const roofCoverage = coverage ? (coverage[y * 512 + x] ?? 0) / 255 : 0;
        if (!paintMask && !template.stripesCoverTrim && !(zone?.neutral && roofCoverage)) continue;
        const striped = regions.some(([start, end, center, vertical]) => {
          const along = vertical ? y : x;
          if (along < start || along >= end) return false;
          const distance = Math.abs((vertical ? x : y) - center);
          return paint.stripes === 'single' ? distance < 10 : distance >= 4 && distance < 12;
        });
        const onTrim = striped && template.stripesCoverTrim;
        const shade = primary / (tint === 'green' ? 85 : 169);
        if (striped) {
          const mask = onTrim ? 1 : paintMask;
          if (!mask) continue;
          for (let channel = 0; channel < 3; channel++) {
            pixels[offset + channel] = pixels[offset + channel] * (1 - mask) +
              stripe[channel] * (onTrim ? Math.max(.82, shade) : shade) * mask;
          }
          continue;
        }
        // Use the stock panel's luminance on white paint, dark paint and canvas.
        // The Slingshot shares its roof texture with a neutral grey rear window.
        const roofShade = zone?.neutral ? (red * .21 + green * .72 + blue * .07) / zone.neutral : shade;
        const roofOpacity = zone?.preserveWindow ? Math.min(1, Math.max(0, (red - blue - 9) / 24))
          : zone?.neutral ? 1 : paintMask;
        for (let channel = 0; channel < 3; channel++) {
          const original = pixels[offset + channel];
          const bodyColor = original * (1 - paintMask) + body[channel] * shade * paintMask;
          pixels[offset + channel] = roof && roofCoverage
            ? bodyColor * (1 - roofCoverage) + (original * (1 - roofOpacity) + roof[channel] * roofShade * roofOpacity) * roofCoverage
            : bodyColor;
        }
      }
    }
    context.putImageData(texture, 0, 0);
  }

  const placement = template.numbers[paint.numberPosition];
  if (paint.raceNumber && placement && (placement[4] ?? 0) === layer) {
    const [x, y, radius, rotation = -90, , aspect = 1] = placement;
    context.save();
    context.translate(x, y);
    context.rotate(rotation * Math.PI / 180);
    context.scale(aspect, 1);
    context.fillStyle = '#f1f0eb';
    context.beginPath();
    context.arc(0, 0, radius, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = '#252428';
    context.lineWidth = 3;
    context.stroke();
    context.fillStyle = '#17171a';
    context.font = 'bold ' + Math.round(radius * 1.1) + 'px Arial, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(paint.raceNumber, 0, radius / 15, radius * 1.68);
    context.restore();
  }
}

function tga(canvas: HTMLCanvasElement) {
  const { width, height } = canvas;
  const rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  const bytes = new Uint8Array(18 + width * height * 3);
  const header = new DataView(bytes.buffer);
  bytes[2] = 2; // Uncompressed true color.
  header.setUint16(12, width, true);
  header.setUint16(14, height, true);
  bytes[16] = 24;
  // Q3Rally's TGA loader always reads rows from the bottom up.
  let destination = 18;
  for (let row = height - 1; row >= 0; row--) {
    const start = row * width * 4;
    for (let source = start; source < start + width * 4; source += 4) {
      bytes[destination++] = rgba[source + 2];
      bytes[destination++] = rgba[source + 1];
      bytes[destination++] = rgba[source];
    }
  }
  return bytes;
}

export function paintTextureUpload(textures: HTMLCanvasElement[], thumbnail: HTMLCanvasElement) {
  return new Blob([...textures.map(tga), tga(thumbnail)], { type: 'application/octet-stream' });
}

export function unpackPaintshopTextures(template: PaintTemplate, data: ArrayBuffer) {
  const bodyBytes = 18 + 512 * 512 * 3;
  const iconBytes = 18 + 128 * 128 * 3;
  const count = paintLayerNames(template).length;
  if (data.byteLength !== bodyBytes * count + iconBytes) throw new Error('Invalid body texture size');
  return {
    body: Array.from({ length: count }, (_, index) => new Uint8Array(data, index * bodyBytes, bodyBytes)),
    icon: new Uint8Array(data, count * bodyBytes, iconBytes),
  };
}

export function decodePaintshopBody(template: PaintTemplate, data: ArrayBuffer) {
  const size = 512;
  const names = paintLayerNames(template);
  const { body } = unpackPaintshopTextures(template, data);
  return names.map((texture, layer) => {
    const bytes = body[layer];
    const header = new DataView(bytes.buffer, bytes.byteOffset, 18);
    if (header.getUint8(2) !== 2 || header.getUint16(12, true) !== size
      || header.getUint16(14, true) !== size || header.getUint8(16) !== 24 || header.getUint8(17) !== 0) {
      throw new Error('Invalid body texture');
    }
    let offset = 18;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(size, size);
    for (let row = size - 1; row >= 0; row--) {
      for (let target = row * size * 4; target < (row + 1) * size * 4; target += 4) {
        image.data[target + 2] = bytes[offset++];
        image.data[target + 1] = bytes[offset++];
        image.data[target] = bytes[offset++];
        image.data[target + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    return { texture, canvas };
  });
}

export async function exportPaint(vehicle: string, template: PaintTemplate, textures: HTMLCanvasElement[], thumbnail: HTMLCanvasElement) {
  const images = textures.map(tga);
  const icon = tga(thumbnail);
  const bytes = await new Blob([...images, vehicle]).arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = 'paintshop_' + Array.from(hash.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
  return { id, file: await packPaint(vehicle, template, id, images, icon) };
}

export async function packPaint(vehicle: string, template: PaintTemplate, id: string, images: Uint8Array[], icon: Uint8Array) {
  const { zipSync, strToU8 } = await import('three/addons/libs/fflate.module.js');
  const folder = 'models/players/' + vehicle + '/';
  const imagePaths = images.map((_, index) => folder + id + (index ? '_' + (index + 1) : '') + '.tga');
  const mappings = Object.entries(template.skin).map(([surface, image]) =>
    `${surface},${typeof image === 'number' ? imagePaths[image] : image || imagePaths[0]}`);
  const files = zipSync({
    [folder + id + '.skin']: strToU8(mappings.join('\n') + '\n'),
    ...Object.fromEntries(images.map((image, index) => [imagePaths[index], image])),
    [folder + 'icon_' + id + '.tga']: icon,
  });
  return new Blob([files], { type: 'application/zip' });
}

export function downloadPaint(id: string, file: Blob) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = id + '.pk3';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
