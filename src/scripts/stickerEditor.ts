import stickerSet from '../data/paintshopStickers.json';
import type { PaintTemplate } from './paintTextures';
import type { PaintLocation, PaintUvLayout } from './paintUv';

type Sticker = { id: string; surface: string; x: number; y: number; scale: number; rotation: number; color: string; placement?: PaintLocation; flipX?: true };
const motifs = new Map(stickerSet.stickers.map(motif => [motif.id, motif]));
const maxStickers = 8;
const starterOffsets = [[0, 0], [-38, 0], [38, 0], [0, -38], [0, 38], [-38, -38], [38, -38], [38, 38]];

export function initStickerEditor(
  form: HTMLFormElement, assets: string, redraw: () => void, selectionChanged: () => void,
  currentLayout: () => PaintUvLayout | undefined,
) {
  const editor = form.querySelector<HTMLElement>('[data-sticker-editor]')!;
  const category = editor.querySelector<HTMLSelectElement>('[data-sticker-category]')!;
  const motif = editor.querySelector<HTMLSelectElement>('[data-sticker-motif]')!;
  const sample = editor.querySelector<HTMLImageElement>('[data-sticker-sample]')!;
  const add = editor.querySelector<HTMLButtonElement>('[data-sticker-add]')!;
  const selection = editor.querySelector<HTMLElement>('[data-sticker-selection]')!;
  const layers = editor.querySelector<HTMLOListElement>('[data-sticker-layers]')!;
  const layerTemplate = editor.querySelector<HTMLTemplateElement>('[data-sticker-layer-template]')!;
  const count = editor.querySelector<HTMLElement>('[data-sticker-count]')!;
  const surface = editor.querySelector<HTMLSelectElement>('[data-sticker-surface]')!;
  const colorLabel = editor.querySelector<HTMLElement>('[data-sticker-tint]')!;
  const color = editor.querySelector<HTMLInputElement>('[data-sticker-color]')!;
  const status = editor.querySelector<HTMLElement>('[data-sticker-status]')!;
  const reset = editor.querySelector<HTMLButtonElement>('[data-sticker-reset]')!;
  const copy = editor.querySelector<HTMLButtonElement>('[data-sticker-copy]')!;
  const keepReadable = editor.querySelector<HTMLInputElement>('[data-sticker-readable]')!;
  const fields = ['x', 'y', 'scale', 'rotation'] as const;
  const sliders = fields.map(field => ({
    field,
    input: editor.querySelector<HTMLInputElement>('[data-sticker-transform="' + field + '"]')!,
    output: editor.querySelector<HTMLOutputElement>('output[for="sticker-' + field + '"]')!,
  }));
  const defaults = Object.fromEntries(
    sliders.map(({ field, input }) => [field, Number(input.defaultValue)]),
  ) as Pick<Sticker, typeof fields[number]>;
  const imageURL = (id: string) => assets + 'stickers/' + id + '.png';
  const images = new Map<string, HTMLImageElement>();
  const loading = new Map<string, Promise<void>>();
  const tintCanvas = document.createElement('canvas');
  const tint = tintCanvas.getContext('2d')!;
  let stickers: Sticker[] = [];
  let activeIndex = -1;
  const activeSticker = () => stickers[activeIndex];

  function syncCopyButton() {
    copy.disabled = !activeSticker()?.placement || !currentLayout() || stickers.length >= maxStickers;
    copy.title = stickers.length >= maxStickers
      ? 'Remove a sticker to make room for a copy.'
      : activeSticker()?.placement ? '' : 'Place the sticker on the side of the 3D model first.';
  }

  function prepare(values: Sticker[]) {
    return Promise.all([...new Set(values.map(value => value.id))].map(id => {
      if (images.has(id)) return Promise.resolve();
      const request = loading.get(id);
      if (request) return request;
      const image = new Image();
      image.src = imageURL(id);
      const promise = image.decode().then(() => { images.set(id, image); }).finally(() => loading.delete(id));
      loading.set(id, promise);
      return promise;
    }));
  }

  function updateImage() { sample.src = imageURL(motif.value); }
  function updateMotifs() {
    motif.replaceChildren(...stickerSet.stickers.filter(item => item.category === category.value)
      .map(item => new Option(item.name, item.id)));
    updateImage();
  }
  category.addEventListener('change', updateMotifs);
  motif.addEventListener('change', updateImage);
  updateMotifs();

  function showSliderValue({ input, output }: typeof sliders[number]) {
    output.value = input.value + (output.dataset.unit ?? '');
    if (output.dataset.unit) input.setAttribute('aria-valuetext', output.value);
  }

  function showTransform(sticker: Sticker) {
    for (const slider of sliders) {
      slider.input.value = String(sticker[slider.field]);
      showSliderValue(slider);
    }
  }

  function showLayer() {
    const active = activeSticker();
    selection.hidden = !active;
    layers.querySelectorAll('[data-sticker-select]').forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index === activeIndex));
    });
    selectionChanged();
    if (!active) return;
    surface.value = active.placement ? 'free' : active.surface;
    showTransform(active);
    color.value = active.color;
    colorLabel.hidden = !motifs.get(active.id)?.tint;
  }

  function selectLayer(index: number) {
    activeIndex = index;
    const sticker = activeSticker();
    keepReadable.checked = Boolean(sticker && motifs.get(sticker.id)?.keepReadable);
    showLayer();
  }

  function updateLayers(index = stickers.length - 1) {
    layers.replaceChildren(...stickers.map((item, index) => {
      const row = layerTemplate.content.cloneNode(true) as DocumentFragment;
      const label = (index + 1) + '. ' + motifs.get(item.id)?.name;
      row.querySelector('img')!.src = imageURL(item.id);
      row.querySelector('span')!.textContent = label;
      row.querySelector('[data-sticker-select]')!.addEventListener('click', () => {
        if (index !== activeIndex) selectLayer(index);
      });
      const remove = row.querySelector<HTMLButtonElement>('[data-sticker-remove]')!;
      remove.setAttribute('aria-label', 'Remove sticker ' + label);
      remove.addEventListener('click', () => removeLayer(index));
      return row;
    }));
    add.disabled = stickers.length >= maxStickers;
    add.textContent = stickers.length ? 'Add another sticker' : 'Add sticker';
    count.textContent = stickers.length + ' / ' + maxStickers + ' stickers';
    status.textContent = '';
    selectLayer(index);
  }

  function changed() {
    redraw();
    void prepare(stickers).then(redraw).catch(() => { status.textContent = 'Could not load a sticker image.'; });
  }

  add.addEventListener('click', () => {
    if (stickers.length >= maxStickers || !surface.options.length) return;
    const presets = stickers.filter(sticker => !sticker.placement);
    const unused = Array.from(surface.options).find(option =>
      !option.disabled && !presets.some(sticker => sticker.surface === option.value));
    const position = unused?.value ?? activeSticker()?.surface ?? surface.options[0].value;
    const [x, y] = starterOffsets.find(([x, y]) =>
      !presets.some(sticker => sticker.surface === position && sticker.x === x && sticker.y === y)) ?? starterOffsets[0];
    stickers.push({ ...defaults, id: motif.value, surface: position, x, y, color: '#ffffff' });
    updateLayers();
    changed();
  });
  surface.addEventListener('change', () => {
    const sticker = activeSticker();
    if (!sticker || surface.value === 'free') return;
    sticker.surface = surface.value;
    delete sticker.placement;
    delete sticker.flipX;
    syncCopyButton();
    redraw();
  });
  copy.addEventListener('click', () => {
    const sticker = activeSticker();
    if (!sticker?.placement || stickers.length >= maxStickers) return;
    const target = currentLayout()?.oppositeSide(sticker.placement);
    if (target === 'shared') {
      status.textContent = 'Both sides share this texture. The sticker already appears on the other side.';
      return;
    }
    if (!target) {
      status.textContent = 'No separate painted area on the opposite side. Try placing the sticker farther onto the side panel.';
      return;
    }

    const { placement, right, down, flipX } = target;
    const limitedOffset = (value: number) => Math.round(Math.max(-100, Math.min(100, value)));
    const angle = sticker.rotation * Math.PI / 180;
    const downX = -Math.sin(angle) * right.x + Math.cos(angle) * down.x;
    const downY = -Math.sin(angle) * right.y + Math.cos(angle) * down.y;
    const layer: Sticker = {
      ...sticker, placement,
      x: limitedOffset(sticker.x * right.x + sticker.y * down.x),
      y: limitedOffset(sticker.x * right.y + sticker.y * down.y),
      rotation: Math.round(Math.atan2(-downX, downY) * 180 / Math.PI),
    };
    const flip = keepReadable.checked ? !flipX : flipX;
    if (flip !== Boolean(sticker.flipX)) layer.flipX = true;
    else delete layer.flipX;
    stickers.push(layer);
    updateLayers();
    status.textContent = 'Sticker copied to the opposite side.';
    layers.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    redraw();
  });
  sliders.forEach(slider => slider.input.addEventListener('input', () => {
    const sticker = activeSticker();
    if (!sticker) return;
    sticker[slider.field] = slider.input.valueAsNumber;
    showSliderValue(slider);
    redraw();
  }));
  reset.addEventListener('click', () => {
    const sticker = activeSticker();
    if (!sticker) return;
    Object.assign(sticker, defaults);
    showTransform(sticker);
    redraw();
  });
  color.addEventListener('input', () => {
    const sticker = activeSticker();
    if (!sticker) return;
    sticker.color = color.value;
    redraw();
  });
  function removeLayer(index: number) {
    stickers.splice(index, 1);
    const next = index === activeIndex ? Math.min(index, stickers.length - 1) : activeIndex - Number(index < activeIndex);
    updateLayers(next);
    (layers.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? add).focus();
    redraw();
  }

  function setSurfaces(positions: HTMLSelectElement) {
    surface.replaceChildren(...Array.from(positions.options, option => option.cloneNode(true)));
    const free = new Option('Placed on 3D model', 'free');
    free.disabled = true;
    surface.add(free);
  }

  function place(location: PaintLocation) {
    const sticker = activeSticker();
    if (!sticker) return;
    sticker.x = sticker.y = 0;
    sticker.placement = location;
    status.textContent = '';
    showLayer();
    redraw();
  }

  function parse(value = '[]'): Sticker[] {
    return JSON.parse(value);
  }

  function setRecipe(value?: string) {
    stickers = parse(value);
    updateLayers();
    changed();
  }

  function draw(context: CanvasRenderingContext2D, template: PaintTemplate, textureLayer: number, values: Sticker[], uv?: PaintUvLayout) {
    for (const sticker of values) {
      const area = template.numbers[sticker.surface];
      const image = images.get(sticker.id);
      if (!area || !image || (sticker.placement?.texture ?? area[4] ?? 0) !== textureLayer) continue;
      const path = sticker.placement && uv?.path(sticker.placement);
      if (sticker.placement && !path) continue;
      const [x, y, radius, orientation = -90, , aspect = 1] = sticker.placement
        ? [sticker.placement.u, sticker.placement.v, 60, 0, textureLayer, 1]
        : area;
      const size = radius * 2 * sticker.scale / 100;
      const ratio = image.naturalWidth / image.naturalHeight;
      const width = size * Math.min(1, ratio);
      const height = size * Math.min(1, 1 / ratio);
      context.save();
      if (path) context.clip(path);
      context.translate(x, y);
      context.rotate(orientation * Math.PI / 180);
      context.scale(aspect, 1);
      if (!path) {
        context.beginPath();
        context.arc(0, 0, radius, 0, Math.PI * 2);
        context.clip();
      }
      context.translate(sticker.x * radius / 150, sticker.y * radius / 150);
      context.rotate(sticker.rotation * Math.PI / 180);
      if (sticker.flipX) context.scale(-1, 1);
      let source: CanvasImageSource = image;
      if (motifs.get(sticker.id)?.tint && sticker.color !== '#ffffff') {
        tintCanvas.width = image.naturalWidth;
        tintCanvas.height = image.naturalHeight;
        tint.drawImage(image, 0, 0);
        tint.globalCompositeOperation = 'source-in';
        tint.fillStyle = sticker.color;
        tint.fillRect(0, 0, tintCanvas.width, tintCanvas.height);
        source = tintCanvas;
      }
      context.drawImage(source, -width / 2, -height / 2, width, height);
      context.restore();
    }
  }

  return { setSurfaces, setRecipe, hasActive: () => Boolean(activeSticker()), place, syncCopyButton,
    recipe: () => JSON.stringify(stickers), parse, prepare, draw };
}
