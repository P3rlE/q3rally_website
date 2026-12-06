import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';

export function drawWorkshopTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export function concreteTexture(repeatX: number, repeatY: number) {
  const texture = drawWorkshopTexture(128, 128, ctx => {
    const pixels = ctx.createImageData(128, 128);
    let seed = 43;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const tone = 100 + (seed >>> 27);
      pixels.data.set([tone, tone - 3, tone - 6, 255], i);
    }
    ctx.putImageData(pixels, 0, 0);
  });
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  return texture;
}

export function workshopShadowTexture() {
  return drawWorkshopTexture(96, 96, ctx => {
    const gradient = ctx.createRadialGradient(48, 48, 5, 48, 48, 47);
    gradient.addColorStop(0, 'rgba(0,0,0,.8)');
    gradient.addColorStop(.55, 'rgba(0,0,0,.6)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 96, 96);
  });
}
