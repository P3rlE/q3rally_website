import catalog from '../data/garageCatalog.json';
import vehicleTemplates from '../data/paintshopVehicles.json';
import { decodePaintshopBody, downloadPaint, packPaint, unpackPaintshopTextures, type PaintTemplate } from './paintTextures';
import type { Design, GalleryEntry, ProfileRequest } from './paintshop';
import type { GarageFavorite } from './garageBay';

const templates = vehicleTemplates as Record<keyof typeof vehicleTemplates, PaintTemplate>;

export function initPaintGallery(
  garage: HTMLElement,
  request: ProfileRequest,
  addDesign: (design: Design) => void,
  openProfile: () => void,
  baySaved: (slot: number, rows?: GarageFavorite[]) => void,
) {
  const panel = garage.querySelector<HTMLElement>('[data-paint-gallery]')!;
  const vehicle = panel.querySelector<HTMLSelectElement>('[data-gallery-vehicle]')!;
  const list = panel.querySelector<HTMLElement>('[data-gallery-list]')!;
  const status = panel.querySelector<HTMLElement>('[data-gallery-status]')!;
  const nextButton = panel.querySelector<HTMLButtonElement>('[data-gallery-next]')!;
  const card = panel.querySelector<HTMLTemplateElement>('[data-gallery-card]')!;
  const showcase = panel.querySelector<HTMLElement>('[data-gallery-showcase]')!;
  const viewport = panel.querySelector<HTMLElement>('[data-gallery-showroom]')!;
  const cover = panel.querySelector<HTMLImageElement>('[data-gallery-preview-image]')!;
  const empty = panel.querySelector<HTMLElement>('[data-gallery-empty]')!;
  const emptyStatus = panel.querySelector<HTMLElement>('[data-gallery-empty-status]')!;
  const clearFilter = panel.querySelector<HTMLButtonElement>('[data-gallery-clear-filter]')!;
  const openPaintshop = panel.querySelector<HTMLAnchorElement>('[data-gallery-open-paintshop]')!;
  const controls = panel.querySelector<HTMLElement>('[data-gallery-controls]')!;
  const previewStatus = panel.querySelector<HTMLElement>('[data-gallery-preview-status]')!;
  const reset = panel.querySelector<HTMLButtonElement>('[data-gallery-reset]')!;
  const details = panel.querySelector<HTMLElement>('[data-gallery-details]')!;
  const title = panel.querySelector<HTMLElement>('[data-gallery-title]')!;
  const credit = panel.querySelector<HTMLElement>('[data-gallery-credit]')!;
  const rank = panel.querySelector<HTMLElement>('[data-gallery-rank]')!;
  const install = panel.querySelector<HTMLButtonElement>('[data-install-design]')!;
  const download = panel.querySelector<HTMLButtonElement>('[data-download-design]')!;
  const signInLink = panel.querySelector<HTMLAnchorElement>('[data-gallery-sign-in]')!;
  const feedback = panel.querySelector<HTMLElement>('[data-design-status]')!;
  const dialog = panel.querySelector<HTMLDialogElement>('[data-gallery-destination]')!;
  const destinationForm = dialog.querySelector<HTMLFormElement>('[data-gallery-bay-form]')!;
  const destination = dialog.querySelector<HTMLSelectElement>('[data-gallery-bay-slot]')!;
  const destinationTitle = dialog.querySelector<HTMLElement>('[data-gallery-install-title]')!;
  const confirmDestination = dialog.querySelector<HTMLButtonElement>('[data-gallery-bay-confirm]')!;
  const cancelDestination = dialog.querySelector<HTMLButtonElement>('[data-gallery-bay-cancel]')!;
  const destinationStatus = dialog.querySelector<HTMLElement>('[data-gallery-bay-status]')!;
  const assets = garage.dataset.assets + 'showroom/';
  const mobile = window.matchMedia('(max-width: 760px)');
  const vehicleNames: Record<string, { name: string }> = catalog.vehicles;
  let installing = false;
  let destinationRequest = 0;
  let destinationEntry: GalleryEntry | undefined;
  let bays: GarageFavorite[] = [];
  const downloading = new Set<number>();
  let entries: GalleryEntry[] = [];
  let selected: GalleryEntry | undefined;
  let viewer: Awaited<ReturnType<typeof import('./vehicleShowroom').openVehicleShowroom>> | undefined;
  let pendingPreview: AbortController | undefined;
  let previewId = 0;
  let signedIn = false;
  let session = 0;
  let requestId = 0;
  let next: string | null = null;
  let needsRefresh = true;

  function assetURL(kind: 'preview' | 'textures', entry: GalleryEntry) {
    return garage.dataset.api! + '?gallery_' + kind + '=' + entry.version;
  }

  function entryCredit(entry: GalleryEntry) {
    return catalog.vehicles[entry.vehicle].name + ' · by ' + entry.author;
  }

  function syncActions() {
    install.hidden = !signedIn;
    signInLink.hidden = signedIn;
    install.disabled = !selected || installing;
    download.disabled = !selected || downloading.has(selected.version);
  }

  async function getTextures(entry: GalleryEntry, signal?: AbortSignal) {
    const response = await fetch(assetURL('textures', entry), { signal });
    if (!response.ok) throw new Error('This gallery version is no longer available.');
    return response.arrayBuffer();
  }

  async function showPreview(entry: GalleryEntry, revision: number, signal: AbortSignal) {
    let preview: typeof viewer;
    try {
      const [data, { openVehicleShowroom }] = await Promise.all([getTextures(entry, signal), import('./vehicleShowroom')]);
      if (revision !== previewId) return;
      const template: PaintTemplate = templates[entry.vehicle];
      const body = decodePaintshopBody(template, data);
      const mount = document.createElement('div');
      preview = await openVehicleShowroom(mount, assets, entry.vehicle, catalog.vehicles[entry.vehicle].name, { stage: 'gallery' });
      if (revision !== previewId) {
        preview.dispose();
        return;
      }
      await preview.update(template.basePaint ?? 'blue', 'svt_cobra', body);
      if (revision !== previewId) {
        preview.dispose();
        return;
      }
      viewer = preview;
      viewport.replaceChildren(mount);
      viewport.hidden = false;
      cover.hidden = true;
      reset.hidden = false;
      if (!panel.hidden) viewer.show();
      previewStatus.textContent = 'Drag to rotate · scroll or pinch to zoom';
    } catch {
      preview?.dispose();
      if (revision === previewId) {
        viewer = undefined;
        viewport.replaceChildren();
        viewport.hidden = true;
        cover.hidden = false;
        reset.hidden = true;
        previewStatus.textContent = '3D preview unavailable. Showing the published image.';
      }
    }
  }

  function select(entry: GalleryEntry | undefined) {
    for (const button of list.querySelectorAll<HTMLButtonElement>('[data-gallery-select]')) {
      button.setAttribute('aria-pressed', String(entry?.version === Number(button.dataset.gallerySelect)));
    }
    if (entry && selected?.version === entry.version) return;
    selected = entry;
    const revision = ++previewId;
    pendingPreview?.abort();
    viewer?.dispose();
    viewer = undefined;
    viewport.replaceChildren();
    viewport.hidden = true;
    reset.hidden = true;
    cover.hidden = !entry;
    controls.hidden = !entry;
    details.hidden = !entry;
    empty.hidden = Boolean(entry);
    feedback.textContent = '';
    syncActions();
    if (!entry) {
      cover.removeAttribute('src');
      return;
    }

    const car = catalog.vehicles[entry.vehicle];
    title.textContent = entry.name;
    credit.textContent = entryCredit(entry);
    rank.hidden = !('unlockRank' in car);
    rank.textContent = 'unlockRank' in car ? 'Requires ' + car.unlockRank + ' rank to apply in Tryout.' : '';
    cover.alt = entry.name + ' on ' + car.name;
    cover.src = assetURL('preview', entry);
    previewStatus.textContent = 'Loading 3D preview…';
    pendingPreview = new AbortController();
    void showPreview(entry, revision, pendingPreview.signal);
  }

  function addCard(entry: GalleryEntry) {
    const fragment = card.content.cloneNode(true) as DocumentFragment;
    const button = fragment.querySelector<HTMLButtonElement>('[data-gallery-select]')!;
    button.dataset.gallerySelect = String(entry.version);
    fragment.querySelector<HTMLElement>('[data-design-title]')!.textContent = entry.name;
    fragment.querySelector<HTMLElement>('[data-design-credit]')!.textContent = entryCredit(entry);
    fragment.querySelector('img')!.src = assetURL('preview', entry);
    button.addEventListener('click', () => {
      select(entry);
      if (mobile.matches) showcase.scrollIntoView({ block: 'start' });
    });
    list.append(fragment);
  }

  function showEmpty(message: string, controlsAvailable = false) {
    emptyStatus.textContent = message;
    clearFilter.hidden = !controlsAvailable || !vehicle.value;
    openPaintshop.hidden = !controlsAvailable || Boolean(vehicle.value);
  }

  async function load(append = false) {
    const version = ++requestId;
    const filter = vehicle.value;
    nextButton.hidden = true;
    if (selected) status.textContent = 'Loading designs…';
    else showEmpty('Loading the public gallery…');
    needsRefresh = false;
    try {
      const result = await request({ action: 'paintshop_gallery_list', vehicle: filter, before: append ? next ?? '' : '' });
      if (version !== requestId) return;
      const rows = result.entries ?? [];
      if (!append) list.replaceChildren();
      entries = append ? [...entries, ...rows] : rows;
      for (const entry of rows) addCard(entry);
      next = result.next ?? null;
      status.textContent = '';
      select(entries.find(entry => entry.version === selected?.version) ?? entries[0]);
      if (!entries.length) showEmpty('No published designs for this selection yet.', true);
    } catch (error) {
      if (version !== requestId) return;
      const message = error instanceof Error ? error.message : String(error);
      if (append) status.textContent = message;
      else {
        entries = [];
        next = null;
        list.replaceChildren();
        select(undefined);
        status.textContent = '';
        showEmpty(message);
      }
      needsRefresh = !append;
    } finally {
      if (version === requestId) nextButton.hidden = !next;
    }
  }

  function changeDestination() {
    const slot = Number(destination.value);
    const occupied = bays.some(bay => bay.slot === slot);
    confirmDestination.textContent = (occupied ? 'Replace Bay ' : 'Save to Bay ') + (slot + 1);
    confirmDestination.disabled = destination.disabled;
  }

  async function loadDestinations() {
    const id = ++destinationRequest;
    destination.disabled = confirmDestination.disabled = true;
    destinationStatus.textContent = 'Loading your garage bays…';
    destination.replaceChildren();
    try {
      const result = await request({ action: 'favorites_list' });
      if (id !== destinationRequest || !dialog.open) return;
      bays = result.favorites ?? [];
      const slots = [0, 1, 2, 3];
      destination.replaceChildren(...slots.map(slot => {
        const favorite = bays.find(bay => bay.slot === slot);
        const car = favorite ? vehicleNames[favorite.vehicle]?.name ?? favorite.vehicle : 'Empty';
        return new Option('Bay ' + (slot + 1) + ' · ' + car, String(slot));
      }));
      destination.value = String(slots.find(slot => !bays.some(bay => bay.slot === slot)) ?? 0);
      destinationStatus.textContent = '';
      destination.disabled = false;
      changeDestination();
      destination.focus();
    } catch (error) {
      if (id === destinationRequest && dialog.open) {
        destinationStatus.textContent = error instanceof Error ? error.message : String(error);
      }
    }
  }

  install.addEventListener('click', () => {
    if (!signedIn || !selected || installing) return;
    destinationEntry = selected;
    destinationTitle.textContent = selected.name + ' · ' + catalog.vehicles[selected.vehicle].name;
    dialog.showModal();
    void loadDestinations();
  });
  destination.addEventListener('change', changeDestination);
  cancelDestination.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (installing) event.preventDefault(); });
  destinationForm.addEventListener('submit', async event => {
    event.preventDefault();
    const entry = destinationEntry;
    if (!signedIn || !entry || installing || destination.disabled) return;
    const slot = Number(destination.value);
    const previous = bays.find(bay => bay.slot === slot);
    const currentSession = session;
    installing = true;
    destination.disabled = confirmDestination.disabled = cancelDestination.disabled = true;
    syncActions();
    destinationStatus.textContent = 'Saving to Bay ' + (slot + 1) + '…';
    try {
      const { design, favorites } = await request({
        action: 'paintshop_gallery_install', version: String(entry.version), slot: String(slot),
        revision: previous ? String(previous.revision) : 'empty',
      });
      if (currentSession !== session) return;
      if (design) addDesign(design);
      dialog.close();
      baySaved(slot, favorites);
    } catch (error) {
      if (currentSession === session) {
        destinationStatus.textContent = error instanceof Error ? error.message : String(error);
        destination.disabled = false;
        changeDestination();
      }
    } finally {
      installing = false;
      cancelDestination.disabled = false;
      syncActions();
    }
  });

  download.addEventListener('click', async () => {
    const entry = selected;
    if (!entry || downloading.has(entry.version)) return;
    downloading.add(entry.version);
    syncActions();
    feedback.textContent = 'Preparing PK3…';
    try {
      const template = templates[entry.vehicle];
      const { body, icon } = unpackPaintshopTextures(template, await getTextures(entry));
      const file = await packPaint(entry.vehicle, template, entry.paint, body, icon);
      downloadPaint(entry.paint, file);
      if (selected?.version === entry.version) feedback.textContent = 'Downloaded ' + entry.paint + '.pk3.';
    } catch (error) {
      if (selected?.version === entry.version) feedback.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      downloading.delete(entry.version);
      syncActions();
    }
  });

  function refresh() {
    if (!panel.hidden) void load();
    else needsRefresh = true;
  }

  function setSignedIn(value: boolean) {
    if (value === signedIn) return;
    ++session;
    signedIn = value;
    if (dialog.open) dialog.close();
    destinationRequest++;
    feedback.textContent = '';
    syncActions();
  }

  signInLink.addEventListener('click', event => {
    event.preventDefault();
    openProfile();
  });
  vehicle.addEventListener('change', () => void load());
  nextButton.addEventListener('click', () => void load(true));
  reset.addEventListener('click', () => viewer?.reset());
  clearFilter.addEventListener('click', () => {
    vehicle.value = '';
    void load();
  });
  function setVisible(visible: boolean) {
    panel.hidden = !visible;
    if (visible) {
      viewer?.show();
      if (needsRefresh) void load();
    } else {
      viewer?.hide();
      if (dialog.open) dialog.close();
    }
  }
  return { refresh, setSignedIn, setVisible };
}
