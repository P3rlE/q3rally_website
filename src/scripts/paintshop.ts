import catalog from '../data/garageCatalog.json';
import vehicleTemplates from '../data/paintshopVehicles.json';
import { downloadPaint, exportPaint, paintBody, paintLayerNames, paintTextureUpload, type Paint, type PaintTemplate } from './paintTextures';
import { initStickerEditor } from './stickerEditor';
import type { PaintUvLayout } from './paintUv';
import type { GarageFavorite } from './garageBay';

const templates = vehicleTemplates as Record<keyof typeof vehicleTemplates, PaintTemplate>;

type Vehicle = keyof typeof templates;
type StripePattern = Exclude<Paint['stripes'], 'none'>;
export type Design = Paint & { id: string; name: string; vehicle: Vehicle; stripePattern?: StripePattern };
type Publication = { id: string; author: string; version: number };
export type GalleryEntry = Pick<Design, 'vehicle' | 'name'> & { version: number; author: string; paint: string };
const positionLabels: Record<string, string> = { roof: 'Roof', hood: 'Hood', rear: 'Rear deck' };
export type ProfileRequest = (body: Record<string, string>) => Promise<{
  designs?: Design[];
  design?: Design;
  publications?: Publication[];
  entries?: GalleryEntry[];
  next?: string | null;
  favorites?: GarageFavorite[];
}>;

export function initPaintshop(
  garage: HTMLElement,
  request: ProfileRequest,
  refreshGallery: () => void,
  baySaved: (slot: number, rows?: GarageFavorite[]) => void,
  backToBay: (slot: number) => void,
) {
  const panel = garage.querySelector<HTMLElement>('[data-paintshop]')!;
  const form = panel.querySelector<HTMLFormElement>('[data-paintshop-form]')!;
  const designsLabel = form.querySelector<HTMLElement>('[data-my-designs]')!;
  const picker = form.querySelector<HTMLSelectElement>('[name="id"]')!;
  const vehiclePicker = form.querySelector<HTMLSelectElement>('[name="vehicle"]')!;
  const unlockHint = form.querySelector<HTMLElement>('[data-paintshop-unlock]')!;
  const name = form.querySelector<HTMLInputElement>('[name="name"]')!;
  const baseColor = form.querySelector<HTMLInputElement>('[name="baseColor"]')!;
  const roofOptions = form.querySelector<HTMLElement>('[data-roof-options]')!;
  const roofLabel = form.querySelector<HTMLElement>('[data-roof-label]')!;
  const customRoof = form.querySelector<HTMLInputElement>('[name="customRoof"]')!;
  const roofColor = form.querySelector<HTMLInputElement>('[name="roofColor"]')!;
  const stripeColor = form.querySelector<HTMLInputElement>('[name="stripeColor"]')!;
  const stripeToggle = form.querySelector<HTMLInputElement>('[name="showStripes"]')!;
  const stripePattern = form.querySelector<HTMLSelectElement>('[name="stripePattern"]')!;
  const raceNumber = form.querySelector<HTMLInputElement>('[name="raceNumber"]')!;
  const numberPosition = form.querySelector<HTMLSelectElement>('[name="numberPosition"]')!;
  const save = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const bayNotice = form.querySelector<HTMLElement>('[data-paintshop-bay]')!;
  const bayName = form.querySelector<HTMLElement>('[data-paintshop-bay-name]')!;
  const bayBack = form.querySelector<HTMLButtonElement>('[data-paintshop-back]')!;
  const savePrivate = form.querySelector<HTMLButtonElement>('[data-save-private]')!;
  const activate = form.querySelector<HTMLButtonElement>('[data-activate-paint]')!;
  const remove = form.querySelector<HTMLButtonElement>('[data-delete-paint]')!;
  const download = form.querySelector<HTMLButtonElement>('[data-export-paint]')!;
  const status = form.querySelector<HTMLElement>('[data-paint-status]')!;
  const publication = form.querySelector<HTMLDetailsElement>('[data-paint-publication]')!;
  const author = form.querySelector<HTMLInputElement>('[name="author"]')!;
  const publish = form.querySelector<HTMLButtonElement>('[data-publish-paint]')!;
  const unpublish = form.querySelector<HTMLButtonElement>('[data-unpublish-paint]')!;
  const publicationStatus = form.querySelector<HTMLElement>('[data-publication-status]')!;
  const previewStatus = panel.querySelector<HTMLElement>('[data-preview-status]')!;
  const previewTools = panel.querySelector<HTMLElement>('[data-preview-tools]')!;
  const touchButton = panel.querySelector<HTMLButtonElement>('[data-touch-placement]')!;
  const resetView = panel.querySelector<HTMLButtonElement>('[data-reset-paint-view]')!;
  const touchPrimary = window.matchMedia('(pointer: coarse)');
  const texture = panel.querySelector<HTMLCanvasElement>('[data-paintshop-texture]')!;
  const showroom = panel.querySelector<HTMLElement>('[data-paintshop-showroom]')!;
  const assets = garage.dataset.assets + 'showroom/';
  const stickers = initStickerEditor(
    form, garage.dataset.assets!, scheduleRender, syncPlacementControls, () => previewReady && !busy ? paintUv : undefined,
  );
  let sources: HTMLImageElement[] = [];
  let previewBodies: HTMLCanvasElement[] = [];
  const designs = new Map<string, Design>();
  const publications = new Map<string, Publication>();
  let publicationsReady = false;
  let viewer: Awaited<ReturnType<typeof import('./vehicleShowroom').openVehicleShowroom>> | undefined;
  let paintUv: PaintUvLayout | undefined;
  let previewReady = false;
  let touchPlacing = false;
  let dragPointer: number | undefined;
  let started = false;
  let loaded = false;
  let signedIn = false;
  let bay: GarageFavorite | undefined;
  let busy = false;
  let session = 0;
  let renderFrame = 0;
  let previewVersion = 0;

  const vehicle = () => vehiclePicker.value as Vehicle;
  const template = (): PaintTemplate => templates[vehicle()];
  const stockPaint = () => template().basePaint ?? 'blue';

  function bodyCanvas() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    return canvas;
  }

  function bodyLayers(canvases: HTMLCanvasElement[]) {
    return paintLayerNames(template()).map((texture, index) => ({ texture, canvas: canvases[index] }));
  }

  function currentPaint(): Paint {
    return {
      baseColor: baseColor.value,
      roofColor: template().roofZone && customRoof.checked ? roofColor.value : '',
      stripeColor: stripeColor.value,
      stripes: stripeToggle.checked ? (stripePattern.value === 'single' ? 'single' : 'twin') : 'none',
      raceNumber: /^[0-9]{0,3}$/.test(raceNumber.value) ? raceNumber.value : '',
      numberPosition: numberPosition.value,
      stickers: stickers.recipe(),
    };
  }

  function setControls() {
    designsLabel.hidden = !signedIn;
    picker.disabled = busy;
    vehiclePicker.disabled = busy || !!bay;
    bayNotice.hidden = !bay;
    bayBack.disabled = busy;
    bayName.textContent = bay ? 'Editing Bay ' + (bay.slot + 1) : '';
    bayBack.textContent = bay ? 'Back to Bay ' + (bay.slot + 1) : 'Back to garage';
    save.textContent = bay ? 'Save to Bay ' + (bay.slot + 1) : 'Save private design';
    save.disabled = !signedIn || busy || (!!bay && !loaded);
    savePrivate.hidden = !bay;
    savePrivate.disabled = !signedIn || busy;
    activate.hidden = !!bay;
    activate.disabled = !signedIn || !loaded || busy;
    remove.hidden = !signedIn || !picker.value;
    remove.disabled = busy;
    stripeColor.disabled = !stripeToggle.checked;
    stripePattern.disabled = !stripeToggle.checked;
    const panelName = template().roofZone?.panel === 'hood' ? 'hood' : 'roof';
    roofOptions.hidden = !template().roofZone;
    roofLabel.textContent = 'Custom ' + panelName + ' color';
    roofColor.setAttribute('aria-label', panelName === 'hood' ? 'Hood color' : 'Roof color');
    roofColor.disabled = !customRoof.checked;
    publication.hidden = !signedIn || !picker.value || !publicationsReady;
    if (publication.hidden) publication.open = false;
    const published = publications.has(picker.value);
    publish.textContent = published ? 'Publish new version' : 'Publish saved design';
    publish.disabled = busy || !loaded;
    unpublish.hidden = !published;
    unpublish.disabled = busy;
    syncPlacementControls();
  }

  function canPlaceSticker() {
    return !panel.hidden && previewReady && stickers.hasActive() && !busy;
  }

  function syncPlacementControls() {
    const canPlace = canPlaceSticker();
    stickers.syncCopyButton();
    if (!canPlace) {
      touchPlacing = false;
      if (dragPointer !== undefined && showroom.hasPointerCapture(dragPointer)) showroom.releasePointerCapture(dragPointer);
      dragPointer = undefined;
    }
    previewTools.hidden = !previewReady;
    touchButton.disabled = !canPlace;
    touchButton.setAttribute('aria-pressed', String(touchPlacing));
    showroom.toggleAttribute('data-placement-active', touchPlacing || dragPointer !== undefined);
    if (previewReady) {
      const help = touchPlacing
        ? 'Tap or drag on the bodywork to place the selected sticker.'
        : touchPrimary.matches ? 'Drag to orbit · pinch to zoom' : 'Scroll to zoom';
      if (previewStatus.textContent !== help) previewStatus.textContent = help;
    }
  }

  touchPrimary.addEventListener('change', syncPlacementControls);
  touchButton.addEventListener('click', () => { touchPlacing = !touchPlacing; syncPlacementControls(); });
  resetView.addEventListener('click', () => viewer?.reset());
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && touchPlacing) {
      touchPlacing = false;
      syncPlacementControls();
      touchButton.focus();
    }
  });

  function placeAtPointer(event: PointerEvent) {
    const location = viewer?.pickPaint(event.clientX, event.clientY);
    if (location) stickers.place(location);
    else if (event.type === 'pointerdown') previewStatus.textContent = 'Choose a painted part of the vehicle.';
  }
  showroom.addEventListener('pointerdown', event => {
    const touchGesture = touchPlacing && event.pointerType === 'touch';
    const placementGesture = touchGesture || event.button === 2;
    if (!placementGesture || !canPlaceSticker()) return;
    // Handle placement before OrbitControls receives the event on the canvas.
    event.stopPropagation();
    if (!event.isPrimary || dragPointer !== undefined) return;
    event.preventDefault();
    showroom.setPointerCapture(event.pointerId);
    dragPointer = event.pointerId;
    syncPlacementControls();
    placeAtPointer(event);
  }, { capture: true });
  showroom.addEventListener('pointermove', event => {
    if (event.pointerId === dragPointer && (event.pointerType === 'touch' || (event.buttons & 2))) {
      placeAtPointer(event);
    }
  });
  showroom.addEventListener('contextmenu', event => {
    if (canPlaceSticker()) event.preventDefault();
  });
  showroom.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== dragPointer) return;
    dragPointer = undefined;
    showroom.toggleAttribute('data-placement-active', touchPlacing);
  });

  function showPublication() {
    const published = publications.get(picker.value);
    if (published) author.value = published.author;
    publicationStatus.textContent = published ? 'This design is in the gallery.' : 'Only the saved version will be shared.';
  }

  function updatePicker(id = '') {
    const sorted = [...designs.values()].filter(row => row.vehicle === vehicle()).sort((a, b) => a.name.localeCompare(b.name));
    picker.replaceChildren(new Option('New design', ''), ...sorted.map(row => new Option(row.name, row.id)));
    picker.value = id;
    setControls();
  }

  function renderTexture() {
    if (!loaded) return;
    const paint = currentPaint();
    const config = template();
    const recipe = stickers.parse(paint.stickers);
    previewBodies.forEach((canvas, index) => {
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      paintBody(context, sources[index], paint, config, index);
      stickers.draw(context, config, index, recipe, paintUv);
    });
  }

  function scheduleRender() {
    if (!loaded || renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      renderTexture();
      viewer?.refreshBody();
    });
  }

  function showTextureOnly() {
    viewer?.dispose();
    viewer = undefined;
    previewReady = false;
    showroom.hidden = true;
    texture.hidden = false;
    syncPlacementControls();
    previewStatus.textContent = '3D preview unavailable. Showing the game texture.';
  }

  async function startPreview() {
    const version = ++previewVersion;
    const selected = vehicle();
    const maps = paintLayerNames(template());
    loaded = false;
    previewReady = false;
    paintUv = undefined;
    download.disabled = true;
    viewer?.dispose();
    viewer = undefined;
    showroom.hidden = true;
    texture.hidden = true;
    previewStatus.textContent = 'Loading vehicle preview…';
    setControls();
    try {
      const originals = await Promise.all(maps.map(async map => {
        const original = new Image();
        original.src = assets + map;
        await original.decode();
        return original;
      }));
      if (version !== previewVersion) return;
      sources = originals;
      previewBodies = originals.map((_, index) => index ? bodyCanvas() : texture);
      loaded = true;
      renderTexture();
      texture.hidden = false;
      download.disabled = false;
      setControls();
    } catch {
      if (version === previewVersion) previewStatus.textContent = 'Could not load this vehicle’s paint template.';
      return;
    }

    try {
      const { openVehicleShowroom } = await import('./vehicleShowroom');
      const next = await openVehicleShowroom(showroom, assets, selected, catalog.vehicles[selected].name, {
        placement: {
          paint: stockPaint(),
          textures: maps,
          onLayout(layout) {
            if (version !== previewVersion) return;
            paintUv = layout;
            renderTexture();
          },
        },
      });
      if (version !== previewVersion) {
        next.dispose();
        return;
      }
      viewer = next;
      await next.update(stockPaint(), 'svt_cobra', bodyLayers(previewBodies));
      if (version !== previewVersion) return;
      showroom.hidden = false;
      texture.hidden = true;
      if (!panel.hidden) next.show();
      previewReady = true;
      syncPlacementControls();
    } catch {
      if (version === previewVersion) showTextureOnly();
    }
  }

  function setVisible(visible: boolean) {
    if (!visible && !panel.hidden && bay) {
      bay = undefined;
      setControls();
    }
    panel.hidden = !visible;
    if (visible) viewer?.show();
    else viewer?.hide();
    syncPlacementControls();
    if (visible && !started) {
      started = true;
      void startPreview();
    }
  }

  function selectPositions() {
    numberPosition.replaceChildren(...Object.keys(template().numbers).map(id => new Option(positionLabels[id], id)));
    stickers.setSurfaces(numberPosition);
    const car = catalog.vehicles[vehicle()];
    const rank = 'unlockRank' in car ? car.unlockRank : undefined;
    unlockHint.hidden = !rank;
    unlockHint.textContent = rank ? `Requires ${rank} rank to apply in Tryout. You can design and save it now.` : '';
  }
  selectPositions();

  function resetDesign() {
    name.value = name.defaultValue;
    baseColor.value = baseColor.defaultValue;
    customRoof.checked = customRoof.defaultChecked;
    roofColor.value = roofColor.defaultValue;
    stripeColor.value = stripeColor.defaultValue;
    stripeToggle.checked = stripeToggle.defaultChecked;
    stripePattern.value = 'twin';
    raceNumber.value = raceNumber.defaultValue;
    numberPosition.selectedIndex = 0;
    stickers.setRecipe();
  }

  vehiclePicker.addEventListener('change', () => {
    selectPositions();
    resetDesign();
    updatePicker();
    showPublication();
    void startPreview();
  });

  function loadDesign(design: Design) {
    name.value = design.name;
    baseColor.value = design.baseColor;
    customRoof.checked = Boolean(design.roofColor);
    roofColor.value = design.roofColor || roofColor.defaultValue;
    stripeColor.value = design.stripeColor;
    stripeToggle.checked = design.stripes !== 'none';
    stripePattern.value = design.stripePattern ?? (design.stripes === 'single' ? 'single' : 'twin');
    raceNumber.value = design.raceNumber;
    numberPosition.value = design.numberPosition;
    stickers.setRecipe(design.stickers);
  }

  function editFavorite(favorite: GarageFavorite, design?: Design | null) {
    const changedVehicle = vehicle() !== favorite.vehicle;
    bay = favorite;
    vehiclePicker.value = favorite.vehicle;
    selectPositions();
    if (design) {
      const current = designs.get(design.id);
      const matches = current && Object.entries(design).every(([key, value]) => current[key as keyof Design] === value);
      updatePicker(matches ? design.id : '');
      loadDesign(design);
      status.textContent = 'Editing the paint saved in this bay.';
    } else {
      updatePicker();
      resetDesign();
      name.value = catalog.vehicles[vehicle()].name + ' · Bay ' + (favorite.slot + 1);
      status.textContent = 'Create a new design for this vehicle.';
    }
    showPublication();
    setControls();
    if (changedVehicle && started) void startPreview();
    else scheduleRender();
  }

  picker.addEventListener('change', () => {
    const design = designs.get(picker.value);
    if (design) loadDesign(design);
    else resetDesign();
    setControls();
    showPublication();
    scheduleRender();
  });
  form.addEventListener('input', event => {
    if (event.target === stripeToggle || event.target === customRoof) setControls();
    if (event.target !== name && event.target !== picker) scheduleRender();
  });
  form.addEventListener('invalid', event => {
    const tool = (event.target as HTMLElement).closest<HTMLDetailsElement>('details[name="paintshop-tool"]');
    if (tool) tool.open = true;
  }, true);

  async function makePaintAssets(paint: Paint) {
    const config = template();
    const originals = sources;
    const activeViewer = viewer;
    const factoryPaint = stockPaint();
    const recipe = stickers.parse(paint.stickers);
    const uv = paintUv;
    if (recipe.some(sticker => sticker.placement && !uv?.path(sticker.placement))) {
      throw new Error('Wait for the vehicle model to load before exporting the placed stickers.');
    }
    await stickers.prepare(recipe);
    const body = originals.map((original, index) => {
      const canvas = bodyCanvas();
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      paintBody(context, original, paint, config, index);
      stickers.draw(context, config, index, recipe, uv);
      return canvas;
    });
    const icon = document.createElement('canvas');
    icon.width = icon.height = 128;
    const ctx = icon.getContext('2d')!;
    const background = ctx.createRadialGradient(64, 59, 0, 64, 59, 83);
    background.addColorStop(0, '#39414a');
    background.addColorStop(1, '#12151a');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, 128, 128);
    const layers = paintLayerNames(config).map((texture, index) => ({ texture, canvas: body[index] }));
    if (!activeViewer || activeViewer !== viewer || !activeViewer.thumbnail(ctx, layers, factoryPaint)) {
      ctx.fillStyle = paint.baseColor;
      ctx.fillRect(12, 24, 104, 80);
      ctx.fillStyle = paint.stripeColor;
      if (paint.stripes === 'single') ctx.fillRect(12, 37, 104, 10);
      if (paint.stripes === 'twin') {
        ctx.fillRect(12, 35, 104, 4);
        ctx.fillRect(12, 43, 104, 4);
      }
      if (paint.raceNumber) {
        ctx.fillStyle = '#f1f0eb';
        ctx.fillRect(38, 53, 52, 39);
        ctx.fillStyle = '#17171a';
        ctx.font = 'bold 25px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(paint.raceNumber, 64, 74);
      }
    }
    return { body, icon };
  }

  async function sendToGame(design: Design, target?: GarageFavorite) {
    const { body, icon } = await makePaintAssets(design);
    const params = new URLSearchParams({ paintshop_design: design.id });
    if (target) {
      params.set('slot', String(target.slot));
      params.set('revision', String(target.revision));
    }
    const response = await fetch(garage.dataset.api! + '?' + params, {
      method: 'POST',
      headers: target ? { 'X-Paintshop-Design': encodeURIComponent(JSON.stringify(design)) } : undefined,
      body: paintTextureUpload(body, icon),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not select this design for the game');
    return result;
  }

  async function mutate(action: 'paintshop_save' | 'paintshop_delete', destination: 'private' | 'game' | 'bay' = 'private') {
    if (!signedIn || busy) return;
    busy = true;
    setControls();
    const version = session;
    const id = picker.value;
    const target = destination === 'bay' ? bay : undefined;
    try {
      const result = await request({
        action, id, vehicle: vehicle(), name: name.value.trim(), stripePattern: stripePattern.value, ...currentPaint(),
      });
      if (version !== session) return;
      if (result.design) {
        designs.set(result.design.id, result.design);
        updatePicker(result.design.id);
        if (destination !== 'private') {
          const { favorites } = await sendToGame(result.design, target);
          if (version !== session) return;
          status.textContent = target
            ? 'Design saved to Bay ' + (target.slot + 1) + '.'
            : 'Ready in Tryout. Choose ' + catalog.vehicles[result.design.vehicle].name + ' and select Load web setup and favorites.';
          if (target && bay === target && !panel.hidden) baySaved(target.slot, favorites);
        } else {
          status.textContent = 'Private design saved.';
        }
        showPublication();
      } else {
        designs.delete(id);
        if (publications.delete(id)) refreshGallery();
        updatePicker();
        resetDesign();
        scheduleRender();
        status.textContent = 'Design deleted.';
      }
    } catch (error) {
      if (version === session) status.textContent = String(error instanceof Error ? error.message : error);
    } finally {
      if (version === session) {
        busy = false;
        setControls();
      }
    }
  }

  async function shareDesign(action: 'publish' | 'unpublish') {
    const design = designs.get(picker.value);
    if (!signedIn || busy || !design) return;
    const creator = author.value.trim();
    if (action === 'publish' && (!loaded || !creator)) {
      publicationStatus.textContent = 'Enter a public creator name.';
      author.focus();
      return;
    }
    busy = true;
    setControls();
    const version = session;
    try {
      if (action === 'publish') {
        const { body, icon } = await makePaintAssets(design);
        const response = await fetch(garage.dataset.api! + '?paintshop_publish=' + encodeURIComponent(design.id), {
          method: 'POST',
          headers: { 'X-Paintshop-Publication': encodeURIComponent(JSON.stringify({ author: creator, design })) },
          body: paintTextureUpload(body, icon),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not publish this design');
        if (version === session) publications.set(design.id, result.publication);
      } else {
        await request({ action: 'paintshop_gallery_unpublish', id: design.id });
        if (version === session) publications.delete(design.id);
      }
      refreshGallery();
      if (version === session) {
        publicationStatus.textContent = action === 'publish' ? 'Published in the gallery.' : 'Removed from the gallery.';
      }
    } catch (error) {
      if (version === session) publicationStatus.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (version === session) {
        busy = false;
        setControls();
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!bay || loaded) void mutate('paintshop_save', bay ? 'bay' : 'private');
  });
  savePrivate.addEventListener('click', () => {
    if (form.reportValidity()) void mutate('paintshop_save');
  });
  bayBack.addEventListener('click', () => {
    if (bay) backToBay(bay.slot);
  });
  activate.addEventListener('click', () => {
    if (loaded && form.reportValidity()) void mutate('paintshop_save', 'game');
  });
  remove.addEventListener('click', () => {
    const question = publications.has(picker.value)
      ? 'Delete this saved design and remove it from the gallery?'
      : 'Delete this saved paint design?';
    if (picker.value && confirm(question)) void mutate('paintshop_delete');
  });
  publish.addEventListener('click', () => void shareDesign('publish'));
  unpublish.addEventListener('click', () => void shareDesign('unpublish'));

  download.addEventListener('click', async () => {
    if (!loaded) return;
    download.disabled = true;
    try {
      const selected = vehicle();
      const config = template();
      const { body, icon } = await makePaintAssets(currentPaint());
      const { id, file } = await exportPaint(selected, config, body, icon);
      downloadPaint(id, file);
      status.textContent = 'Downloaded ' + id + '.pk3';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not export this design.';
    } finally {
      download.disabled = !loaded;
    }
  });

  function setSignedIn(value: boolean) {
    if (value === signedIn) return;
    signedIn = value;
    const version = ++session;
    busy = value;
    designs.clear();
    publications.clear();
    publicationsReady = false;
    author.value = '';
    updatePicker();
    if (!value) {
      bay = undefined;
      resetDesign();
      setControls();
      scheduleRender();
      status.textContent = 'Sign in to save designs to your web profile.';
      return;
    }

    status.textContent = 'Loading private designs…';
    void Promise.allSettled([
      request({ action: 'paintshop_list' }),
      request({ action: 'paintshop_gallery_mine' }),
    ]).then(([privateDesigns, publicDesigns]) => {
      if (version !== session) return;
      if (publicDesigns.status === 'fulfilled') {
        publicationsReady = true;
        for (const item of publicDesigns.value.publications ?? []) publications.set(item.id, item);
      }
      if (privateDesigns.status === 'rejected') throw privateDesigns.reason;
      for (const design of privateDesigns.value.designs ?? []) designs.set(design.id, design);
      updatePicker();
      if (!bay) status.textContent = 'Choose a saved design or create a new one.';
    }).catch(error => {
      if (version === session) status.textContent = String(error instanceof Error ? error.message : error);
    }).finally(() => {
      if (version === session) {
        busy = false;
        setControls();
      }
    });
  }

  function addGalleryDesign(design: Design) {
    if (!signedIn) return;
    designs.set(design.id, design);
    updatePicker(picker.value);
  }

  return { setSignedIn, addGalleryDesign, setVisible, editFavorite };
}
