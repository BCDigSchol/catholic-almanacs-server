import {
  Component, Input, Output, EventEmitter, OnInit, AfterViewInit, ViewChild, ElementRef,
  OnChanges, SimpleChanges, HostListener, ChangeDetectorRef
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Router } from '@angular/router';
import { Settings } from '../../../app.settings';
import { ThemeService } from '../../../services/theme.service';
import { Subscription } from 'rxjs';
import { LegendEntry } from './map-grouping';
import { MapContextPoint, MapLabel, MapLink } from './map-overlays';
import { INKS, COUNT_RAMP, HIGHLIGHT_INK } from '../../../utils/palette';
import maplibregl from 'maplibre-gl';

/** The given point, moved inside Settings.mapBounds if it lies outside. */
function clampToUs(lngLat: maplibregl.LngLat): maplibregl.LngLat {
  const [[w, s], [e, n]] = Settings.mapBounds;
  return new maplibregl.LngLat(Math.min(e, Math.max(w, lngLat.lng)), Math.min(n, Math.max(s, lngLat.lat)));
}

/**
 * The centre that keeps a view of `width` × `height` pixels at `zoom` inside
 * Settings.mapViewBounds (the relief's extent), nearest to the centre asked
 * for. Along an axis where the view is larger than the box, it is centred on
 * the box instead. MapLibre's world is 512 px at zoom 0.
 */
/** Degrees of tilt from which the land is raised as 3D terrain. */
const TERRAIN_FROM_PITCH = 5;

function keepViewInside(lngLat: maplibregl.LngLat, zoom: number, width: number, height: number): maplibregl.LngLat {
  const [[w, s], [e, n]] = Settings.mapViewBounds;
  const world = 512 * Math.pow(2, zoom);
  const sw = maplibregl.MercatorCoordinate.fromLngLat([w, s]), ne = maplibregl.MercatorCoordinate.fromLngLat([e, n]);
  const c = maplibregl.MercatorCoordinate.fromLngLat(clampToUs(lngLat));
  const half = (px: number) => px / world / 2;
  const axis = (v: number, lo: number, hi: number, h: number) => hi - lo <= 2 * h ? (lo + hi) / 2 : Math.min(hi - h, Math.max(lo + h, v));
  // mercator y grows southward: ne.y is the top edge, sw.y the bottom
  return new maplibregl.MercatorCoordinate(axis(c.x, sw.x, ne.x, half(width)), axis(c.y, ne.y, sw.y, half(height))).toLngLat();
}

/** A circle radius expression scaled by zoom: half at country zoom (3), as given at 8, larger from 12. */
function zoomRadius(r: any): any {
  return ['interpolate', ['linear'], ['zoom'], 3, ['*', r, 0.5], 6, ['*', r, 0.75], 8, r, 12, ['*', r, 1.4]];
}

/** The last almanac year in the data: what county lines show on a map with no year. */
const LATEST_ALMANAC_YEAR = 1870;

@Component({
  selector: 'app-map-vis',
    imports: [
    CommonModule, MatCardModule, MatIconModule,
    MatFormFieldModule, MatSelectModule, MatInputModule, FormsModule
  ],
  templateUrl: './map-vis.component.html',
  styleUrl: './map-vis.component.scss'
})
export class MapVisComponent {
@ViewChild('map', { static: false }) private mapRef!: ElementRef<HTMLDivElement>;
  @ViewChild('headerRef', { static: false }) headerRef?: ElementRef<HTMLElement>;
  @ViewChild('resizeBarRef', { static: false }) resizeBarRef?: ElementRef<HTMLElement>;
  @ViewChild('dropdownRef', { static: false }) dropdownRef?: ElementRef<HTMLElement>;
  @Input() label: string = '';
  @Input() data: any[] = [];
  @Input() isOpen: boolean = false;
  @Input() simple: boolean = false;
  /** When true (non-simple only), the map grows to fill the viewport height. */
  @Input() fillScreen: boolean = false;
  /** Legend entries (label + colour) overlaid on the map; empty = hidden. */
  @Input() legend: LegendEntry[] = [];
  /**
   * Opt-in: turn the map into a cross-filter control. When true, clicking near
   * any data point emits that point's payload via (featureClick) — works in
   * every display mode (heatmap included) by hit-testing the data directly, not
   * a specific layer. Off by default so existing maps are unaffected.
   */
  @Input() clickToSelect: boolean = false;
  @Output() featureClick = new EventEmitter<any>();
  /** Display modes to hide from the in-map control, e.g. ['cluster']. */
  @Input() excludeModes: string[] = [];
  /** When false, the map does NOT recenter on data updates (the host controls
   *  the view, e.g. via fitToBounds). Initial centering still applies. */
  @Input() autoCenter: boolean = true;
  /** The almanac year shown: the base map then draws that year's states and
   *  territories in place of today's. null = today's (e.g. all years). */
  @Input() year: number | null = null;
  /** Draw that year's diocese territories (needs a year; the self-hosted
   *  base map's dioceses source, a work in progress). */
  @Input() dioceses = false;
  /** A diocese id (e.g. 'bal.md') whose territory is shaded, when dioceses are drawn. */
  @Input() dioceseFocus: string | null = null;
  /** Draw the Indian land cessions (Royce): with a year, land still held then
   *  apart from land ceded in the ten years before; without, their outlines. */
  @Input() cessions = false;
  /** Shade each diocese territory with a colour (id -> colour; a choropleth); needs [dioceses]. */
  @Input() dioceseShades: Record<string, string> | null = null;
  /** Shade each county of the map's year with a colour (id -> colour). */
  @Input() countyShades: Record<string, string> | null = null;
  /** The focus layers' own paint, kept to restore when a shading is cleared. */
  private focusPaint: Record<string, { color: any; opacity: any }> = {};
  /** Draw the post offices open in the map's year (the Frontier dashboard). */
  @Input() postOffices = false;
  /** Historical county id(s) to shade (e.g. 'ohs_noble', or a metro's counties), as they stood in the map's year (or 1870). */
  @Input() countyFocus: string | string[] | null = null;
  /** Emphasised marker(s) drawn on top of the data layer (e.g. a centroid). */
  @Input() overlayMarkers: { lat: number; lng: number; color?: string; title?: string; radius?: number }[] = [];
  /** Faint circles of the given radii in miles around points (e.g. a see's rings), drawn under the data. */
  @Input() rings: { lat: number; lng: number; miles: number[]; color?: string }[] = [];
  /** A polyline [lng,lat][] drawn under the markers (e.g. a centroid's path). */
  @Input() overlayTrack: [number, number][] = [];
  /** Lines between places, drawn as arcs under the data (circuits, careers). */
  @Input() links: MapLink[] = [];
  /** Faint points under the data, for context; clickable when they carry a link. */
  @Input() context: MapContextPoint[] = [];
  /** Small italic labels beside places, drawn on top. */
  @Input() labels: MapLabel[] = [];
  /** A [west, south, east, north] box to frame (whenever it changes, and on
   *  load); replaces the automatic centring. A tiny box opens at town zoom. */
  @Input() fitTo: [number, number, number, number] | null = null;
  @Input() options: {
    zoom?: number;
    mode?: 'normal' | 'heatmap' | 'cluster' | 'point' | 'bins';
    modeControl?: boolean;
    modeOptions?: any;
    center?: { lat: number; lng: number };
    size: { width: string; height: string };
  } = {
    zoom: 2,
    mode: 'normal',
    modeOptions: {},
    modeControl: false,
    size: { width: '100%', height: '400px' }
  };

  map: any = null;
  markers: any[] = [];
  /** The base-map style in use: the light or dark one, following the site theme. */
  currentStyle: string = Settings.mapStyles.light;
  private themeSub?: Subscription;
  settings = Settings;
  currentMode: string = 'normal';
  // Once the user picks a display mode from the control, remember it so a data
  // update (e.g. the parent changing the year) doesn't revert to options.mode.
  private userMode: string | null = null;
  possibleModes = [
    { value: 'normal', label: 'Normal' },
    { value: 'heatmap', label: 'Heatmap' },
    { value: 'cluster', label: 'Cluster' },
    { value: 'point', label: 'Points' },
    { value: 'bins', label: 'Grid' }
  ];
  private binsPopup?: any;
  private pointPopup?: any;
  private binsConfig: any = null;
  private binsViewHandler?: any;
  private heatConfig: any = null;
  private heatViewHandler?: any;
  private renderRetries = 0;
  private dark = false;
  private hoverPopup?: any;
  /** A cession tooltip pinned by a click (it has links). */
  private cessionPin?: any;

  /** Modes shown in the Display control, minus any the host excluded. */
  get displayModes() {
    return this.possibleModes.filter(m => !this.excludeModes.includes(m.value));
  }
  loading: boolean = true;

  private isResizing = false;
  private startY = 0;
  private startHeight = 0;
  private resizeObserver?: ResizeObserver;

  constructor(private router: Router, private cdr: ChangeDetectorRef, private theme: ThemeService) {}

  /**
   * On component initialization, sets the current map mode and loading state.
   */
  ngOnInit(): void {
    this.currentMode = this.options.mode || 'normal';
    this.loading = false;
  }

  /**
   * After the view initializes, sets the current map style and initializes the map.
   */
  ngAfterViewInit(): void {
    // The first emission picks the style the map starts with; later ones
    // (the theme toggle, or the OS switching) swap it in place.
    this.themeSub = this.theme.isDarkTheme$.subscribe(dark => {
      this.dark = dark;
      const style = dark ? Settings.mapStyles.dark : Settings.mapStyles.light;
      if (style !== this.currentStyle) this.changeMapStyle(style);
    });
    this.initializeMap();
    setTimeout(() => {
      if (!this.simple && this.fillScreen) {
        this.setMapHeightToFillScreen();
      }
      if (this.autoCenter && !this.fitTo) this.updateMapCenter();
      // The container may have been sized (or revealed) after the map was
      // created, which leaves MapLibre stuck at its 400x300 fallback canvas.
      // Sync the canvas to the real container size now and on any later change.
      this.resizeWhenReady();
      this.observeContainerResize();
      this.cdr.detectChanges();
    });
  }

  /**
   * Watches the map container for size changes and resizes the MapLibre canvas
   * to match, so the map stays full-size when layout settles or the viewport
   * changes (e.g. an initial 0-width measurement, or mobile <-> desktop).
   */
  private observeContainerResize(): void {
    if (this.resizeObserver || !this.mapRef?.nativeElement || typeof ResizeObserver === 'undefined') {
      return;
    }
    this.resizeObserver = new ResizeObserver(() => this.map?.resize());
    this.resizeObserver.observe(this.mapRef.nativeElement);
  }

  /**
   * Resize the MapLibre canvas to match its container once the container
   * actually has width. The container can be 0-wide at init (hidden behind a
   * loading state, or measured before layout settles); retry across a few
   * frames until it has width, then sync. Stops as soon as width is real.
   */
  private resizeWhenReady(attempts = 0): void {
    if (!this.map || !this.mapRef?.nativeElement) return;
    const w = this.mapRef.nativeElement.clientWidth;
    if (w > 0) {
      const canvasW = this.map.getCanvas ? this.map.getCanvas().clientWidth : 0;
      if (Math.abs(w - canvasW) > 2) this.map.resize();
      return;
    }
    if (attempts < 20) {
      requestAnimationFrame(() => this.resizeWhenReady(attempts + 1));
    }
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.flashFrame);
    clearTimeout(this.flashFrame);
    this.themeSub?.unsubscribe();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }

  /**
   * On changes to input properties, updates map center and re-renders features.
   * @param changes Changes to input properties
   */
  ngOnChanges(changes: SimpleChanges): void {
    if (!this.map) return;
    if (changes['fitTo']) this.applyFit();
    if (changes['data'] && Array.isArray(this.data) && this.data.length > 0 && this.autoCenter && !this.fitTo) {
      this.updateMapCenter();
    }
    if (changes['year'] || changes['dioceses'] || changes['dioceseFocus'] || changes['cessions'] || changes['countyFocus'] || changes['postOffices'] || changes['dioceseShades'] || changes['countyShades']) this.applyYear();
    // Honour a user-selected mode over options.mode so it survives data updates.
    this.currentMode = this.userMode ?? (this.options.mode || 'normal');
    this.renderMapFeatures();
    // Data often arrives just as the map becomes visible (e.g. a dashboard
    // revealing it after a fetch). The ResizeObserver can miss that hidden->
    // visible transition, leaving the canvas at MapLibre's 400x300 fallback, so
    // re-sync to the real container size once it has width.
    if (changes['data']) {
      this.resizeWhenReady();
    }
  }

  /**
   * Swaps the base-map style (e.g. light to dark) and redraws the data layers,
   * which a new style drops.
   * @param styleUrl The URL of the new map style to apply.
   */
  private changeMapStyle(styleUrl: string): void {
    this.currentStyle = styleUrl;
    if (this.map) {
      this.map.setStyle(this.currentStyle);
      this.map.once('style.load', () => this.renderMapFeatures());
    }
  }

  /**
   * Shows the base map as of 1 January of `year` (the almanacs were compiled
   * at the turn of the year): that day's states, territories and borders, and
   * its streets where OpenHistoricalMap has them, in place of today's; with no
   * year, today's. Each layer's `metadata['almanac:dated']` in the style
   * (tiles/make-styles.py) says what it does on a dated map: 'show' (a dated
   * layer, filtered to the day), 'hide' (today's lines and names), or an
   * opacity to fade to, 'dioceses' (a dated layer drawn only when the host
   * sets [dioceses]; diocese-focus only for [dioceseFocus]), or 'latest' (a
   * dated layer that, with no year, shows the latest almanac year instead of
   * hiding: county lines). Styles without it (the Carto fallback) are untouched.
   */
  /**
   * 3D terrain while the map is tilted, from the style's `terrain` source (the
   * elevation the hillshade already shades): on from a few degrees of tilt,
   * off again when the map is flat, since terrain costs a little on every
   * frame. The exaggeration falls as the reader zooms in, so the mountains
   * read at country scale without towering over a county. Maps on a style
   * without the source (the Carto fallback) stay flat.
   */
  private terrainOn = false;
  private terrainExaggeration = 0;
  private applyTerrain(force = false): void {
    if (!this.map) return;
    const tilted = this.map.getPitch() >= TERRAIN_FROM_PITCH;
    const hasSource = !!this.map.getSource?.('terrain');
    if (!tilted || !hasSource) {
      if (this.terrainOn || force) { this.map.setTerrain(null); this.terrainOn = false; }
      return;
    }
    const z = this.map.getZoom();
    const exaggeration = z < 5 ? 4 : z < 7 ? 2.5 : z < 10 ? 1.6 : 1.2;
    if (this.terrainOn && !force && exaggeration === this.terrainExaggeration) return;
    this.map.setTerrain({ source: 'terrain', exaggeration });
    this.terrainOn = true;
    this.terrainExaggeration = exaggeration;
  }

  /**
   * True once this map has drawn any of the city streets of 1880
   * (streets1880.pmtiles, Brown University's grids): the template then says,
   * under the map, that the streets are 1880's whatever year is shown. It
   * stays on once seen, so the line doesn't come and go as the reader zooms.
   */
  streetsOf1880 = false;
  private noteOldStreets = (): void => {
    if (this.streetsOf1880 || !this.map?.getLayer?.('streets1880-roads')) return;
    if (this.map.getZoom() < 10) return;
    if (!this.map.queryRenderedFeatures({ layers: ['streets1880-roads'] }).length) return;
    this.streetsOf1880 = true;
    this.map.off('idle', this.noteOldStreets);
    this.cdr.detectChanges();
  };

  private applyYear(): void {
    const layers: any[] = this.map?.getStyle?.()?.layers ?? [];
    const dated = this.year != null;
    const day = (this.year ?? 0) * 10000 + 101;
    for (const layer of layers) {
      const rule = layer.metadata?.['almanac:dated'];
      if (rule === 'show') {
        // a dated layer's filter is ['all', <from test>, <to test>, ...more]:
        // swap in this day, keep the rest
        const f = layer.filter;
        if (dated && Array.isArray(f) && f[0] === 'all') {
          this.map.setFilter(layer.id, ['all', ['<=', ['get', 'from'], day], ['>=', ['get', 'to'], day], ...f.slice(3)]);
        }
        this.map.setLayoutProperty(layer.id, 'visibility', dated ? 'visible' : 'none');
      } else if (rule === 'latest') {
        const f = layer.filter;
        const at = (this.year ?? LATEST_ALMANAC_YEAR) * 10000 + 101;
        const focus = layer.id === 'county-focus';
        const shaded = focus && this.shadeFocus(layer, this.countyShades);
        if (Array.isArray(f) && f[0] === 'all') {
          const ids = shaded ? Object.keys(this.countyShades!) : [this.countyFocus ?? []].flat();
          const rest = focus ? [['in', ['get', 'id'], ['literal', ids]]] : f.slice(3);
          this.map.setFilter(layer.id, ['all', ['<=', ['get', 'from'], at], ['>=', ['get', 'to'], at], ...rest]);
        }
        this.map.setLayoutProperty(layer.id, 'visibility', !focus || shaded || [this.countyFocus ?? []].flat().length ? 'visible' : 'none');
      } else if (rule === 'cessions') {
        // ceded is the treaty's date (yyyymmdd): held = ceded after the map's
        // day; recent = ceded within the ten years before it
        const part = layer.metadata?.['almanac:cession'];
        const show = this.cessions && (part === 'lines' || part === 'hit' || dated);
        if (show && part === 'held') this.map.setFilter(layer.id, ['>', ['get', 'ceded'], day]);
        if (show && part === 'recent') this.map.setFilter(layer.id, ['all', ['<=', ['get', 'ceded'], day], ['>', ['get', 'ceded'], day - 100000]]);
        this.map.setLayoutProperty(layer.id, 'visibility', show ? 'visible' : 'none');
      } else if (rule === 'dioceses') {
        const f = layer.filter;
        const shaded = layer.id === 'diocese-focus' && this.shadeFocus(layer, this.dioceseShades);
        const show = dated && this.dioceses && (layer.id !== 'diocese-focus' || shaded || !!this.dioceseFocus);
        if (show && Array.isArray(f) && f[0] === 'all') {
          const rest = layer.id !== 'diocese-focus' ? f.slice(3)
            : shaded ? [['in', ['get', 'id'], ['literal', Object.keys(this.dioceseShades!)]]]
            : [['==', ['get', 'id'], this.dioceseFocus]];
          this.map.setFilter(layer.id, ['all', ['<=', ['get', 'from'], day], ['>=', ['get', 'to'], day], ...rest]);
        }
        this.map.setLayoutProperty(layer.id, 'visibility', show ? 'visible' : 'none');
      } else if (rule === 'postoffices') {
        const f = layer.filter;
        const show = dated && this.postOffices;
        if (show && Array.isArray(f) && f[0] === 'all') {
          this.map.setFilter(layer.id, ['all', ['<=', ['get', 'from'], day], ['>=', ['get', 'to'], day], ...f.slice(3)]);
        }
        this.map.setLayoutProperty(layer.id, 'visibility', show ? 'visible' : 'none');
      } else if (rule === 'hide') {
        this.map.setLayoutProperty(layer.id, 'visibility', dated ? 'none' : 'visible');
      } else if (typeof rule === 'number') {
        this.map.setPaintProperty(layer.id, `${layer.type}-opacity`, dated ? rule : 1);
      }
    }
  }

  /**
   * Changes the current map mode and re-renders the map features.
   * @param mode The mode to set for the map (e.g., 'normal', 'heatmap', 'cluster').
   */
  changeMapMode(mode: string): void {
    this.currentMode = mode;
    this.userMode = mode;
    this.renderMapFeatures();
  }

  /**
   * Resets the map by removing all markers and re-rendering the map features.
   */
  resetMap(): void {
    this.removeAllMarkers();
    this.renderMapFeatures();
  }

  /**
   * Toggles the visibility of the map panel. If opened, initializes the map.
   */
  togglePanel(): void {
    this.isOpen = !this.isOpen;
    if (this.isOpen) {
      if (this.mapRef?.nativeElement) {
        this.mapRef.nativeElement.style.width = this.options.size.width;
        this.mapRef.nativeElement.style.height = this.options.size.height;
      }
      this.initializeMap();
      setTimeout(() => {
        this.map?.resize();
      }, 0);
    }
  }

  /**
   * Initializes the map with the specified options and controls,
   * if the map container is available, then renders the map features.
   */
  private initializeMap(): void {
    if (!this.mapRef?.nativeElement) {
      console.warn('container not found — skipping initializeMap');
      return;
    }
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
    this.map = new maplibregl.Map({
      container: this.mapRef.nativeElement,
      style: this.currentStyle,
      center: this.options.center,
      zoom: this.options.zoom || 1,
      minZoom: 1,
      maxZoom: Settings.mapTilesMaxZoom || 8,
      renderWorldCopies: false,
      attributionControl: false,
      // keep the centre over the US and the whole view over the relief
      // (maxBounds would keep the view inside the country, so a narrow map could
      // never show all of it); a custom constrain replaces the default one, so
      // it clamps zoom too
      transformConstrain: (lngLat, zoom) => {
        const z = Math.min(this.map?.getMaxZoom() ?? 24, Math.max(this.map?.getMinZoom() ?? 1, zoom));
        const el = this.map?.getContainer();
        return { center: el ? keepViewInside(lngLat, z, el.clientWidth, el.clientHeight) : clampToUs(lngLat), zoom: z };
      },
    })
      // the compass tilts with the map, so a tilted view shows it can be reset
      .addControl(new maplibregl.NavigationControl({ visualizePitch: true }))
      .addControl(new maplibregl.FullscreenControl())
      .addControl(new maplibregl.ScaleControl({ maxWidth: 80, unit: 'metric' }))
      // Compact: an (i) button that expands, instead of a long caption over the map.
      // The credits come from the style's sources (Natural Earth, OpenStreetMap, GeoNames).
      .addControl(new maplibregl.AttributionControl({ compact: true }));
    // zoom out no further than shows the whole country in this container
    const fitUs = () => {
      const fit = this.map.cameraForBounds(Settings.mapBounds);
      if (fit?.zoom != null) this.map.setMinZoom(Math.max(1, fit.zoom));
    };
    fitUs();
    // frame the host's box straight away, so the first tiles fetched are the right ones
    this.applyFit();
    this.map.on('resize', fitUs);
    // every style load (the first, and each theme swap) starts from the style's
    // defaults, so set the year's boundaries again
    this.map.on('style.load', () => { this.applyYear(); this.applyTerrain(true); });
    // tilting the map raises the land: the relief's elevation as 3D terrain
    this.map.on('pitch', () => this.applyTerrain());
    this.map.on('zoomend', () => this.applyTerrain());
    this.map.on('idle', this.noteOldStreets);
    this.bindUnderlayEvents();
    this.bindCessionEvents();
    this.bindDioceseEvents();
    this.map.on('load', () => {
      this.applyFit();
      this.renderMapFeatures();
    });
    // MapLibre opens the compact credits whenever a source adds its own
    // (several times while a map loads), covering much of a small map: keep
    // them closed until the reader opens them with the (i) button.
    const container = this.map.getContainer();
    let readerOpened = false;
    container.addEventListener('click', (e: Event) => {
      if ((e.target as HTMLElement).closest?.('.maplibregl-ctrl-attrib-button')) readerOpened = true;
    });
    const keepCreditsClosed = () => {
      if (!readerOpened) container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show');
    };
    this.map.on('sourcedata', keepCreditsClosed);
    this.map.on('resize', keepCreditsClosed);

    // Cross-filter mode: a single map-level click/hover hit-test against the
    // data, so selection works regardless of the active display mode.
    if (this.clickToSelect) {
      this.map.on('click', (e: any) => {
        const hit = this.nearestPoint(e.point);
        if (hit) this.featureClick.emit(hit);
      });
      this.map.on('mousemove', (e: any) => {
        this.map.getCanvas().style.cursor = this.nearestPoint(e.point) ? 'pointer' : '';
      });
    }
  }

  /**
   * Returns the data point whose projected position is within ~22px of the given
   * screen point, or null. Used by clickToSelect mode to hit-test in any display
   * mode (the heatmap has no clickable features of its own).
   */
  private nearestPoint(screenPoint: { x: number; y: number }): any {
    if (!this.map || !Array.isArray(this.data)) return null;
    let best: any = null;
    let bestDist = Infinity;
    for (const d of this.data) {
      const lat = Number(d.latitude), lng = Number(d.longitude);
      // Skip missing or out-of-range coords — project() throws on those.
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      let p;
      try { p = this.map.project([lng, lat]); } catch { continue; }
      const dx = p.x - screenPoint.x;
      const dy = p.y - screenPoint.y;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) { bestDist = dist; best = d; }
    }
    return best && Math.sqrt(bestDist) <= 22 ? best : null;
  }

  /**
   * Sets the map height to fill the screen minus header and resize bar heights.
   */
  setMapHeightToFillScreen() {
    const headerHeight = this.headerRef?.nativeElement.offsetHeight || 0;
    const resizeBarHeight = this.resizeBarRef?.nativeElement.offsetHeight || 0;
    const dropdownHeight = this.dropdownRef?.nativeElement.offsetHeight || 0;
    const paddingHeight = 30;
    const totalOffset = headerHeight + resizeBarHeight + dropdownHeight + paddingHeight;
    this.options.size.height = `calc(100vh - ${totalOffset + 212}px)`;
    if (this.mapRef?.nativeElement) {
      this.mapRef.nativeElement.style.height = this.options.size.height;
    }
    if (this.map) {
      this.map.resize();
    }
  }

  /**
   * Updates the map center based on the data points.
   * If no center is specified in options, calculates the center from data.
   * Also adjusts zoom level if not set or too low.
   */
  private updateMapCenter(): void {
    const center = this.options.center ? this.options.center : this.getCenterFromData();
    const zoom = this.options.zoom ? this.options.zoom : this.getAutoZoomLevel();
    if (center) {
      this.options.center = center;
      this.map.setCenter([center.lng, center.lat]);
      if (zoom) {
        this.map.setZoom(zoom);
      }
    }
  }

  /**
   * Renders map features based on the current mode (normal, heatmap, cluster).
   * Removes existing layers and markers before calling the appropriate rendering method
   * for the selected mode.
   */
  private renderMapFeatures(): void {
    if (!this.map) return;
    // addSource/addLayer throw if the base-map style isn't ready yet. MapLibre's
    // isStyleLoaded() is unreliable (it can stay false even when the style is
    // perfectly usable, and 'idle' may not fire), so rather than gate on it we
    // ATTEMPT the render and retry shortly if MapLibre rejects it as not-ready.
    try {
      this.removeMapLayersAndSources();
      this.removeAllMarkers();
      this.renderUnderlay();   // context points + links, beneath the data
      const features = this.data
        .filter(item => item.latitude && item.longitude)
        .map(item => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [item.longitude, item.latitude] },
          properties: {
            value: item.options?.value || 1,
            title: item.title || '',
            color: item.options?.color || this.options.modeOptions?.color || INKS[0],
            radius: item.options?.radius || this.options.modeOptions?.radius || 8,
            internalLink: item.internalLink || null,
            isNew: !!item.options?.isNew
          }
        }));
      const geojson = { type: 'FeatureCollection', features };

      if (this.currentMode === 'heatmap') {
        this.addHeatmapLayer(geojson);
      } else if (this.currentMode === 'cluster') {
        this.addClusterLayer(geojson);
      } else if (this.currentMode === 'point') {
        this.addPointLayer(geojson);
      } else if (this.currentMode === 'bins') {
        this.addBinsLayer();
      } else {
        this.addMarkerLayer();
      }
      this.renderOverlay();   // emphasised markers + track, always on top
      this.flashNew(features.filter(f => f.properties.isNew));
      this.renderRetries = 0;
    } catch (e) {
      if (this.renderRetries < 40) {
        this.renderRetries++;
        setTimeout(() => this.renderMapFeatures(), 150);
      } else {
        console.warn('map-vis: could not render features', e);
      }
    }
  }

  /**
   * Draws the `context` points and the `links` (as arcs) beneath the data
   * layer, so the data's own markers stay on top.
   */
  private renderUnderlay(): void {
    this.removeUnderlay();
    const paper = this.dark ? '#14130f' : '#ffffff';
    const links = (this.links || []).filter(l => l && this.okLngLat(l.from) && this.okLngLat(l.to));
    if (links.length) {
      this.map.addSource('links-src', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: links.map((l, i) => ({
            type: 'Feature', id: i,
            geometry: { type: 'LineString', coordinates: l.straight ? [l.from, l.to] : this.arc(l.from, l.to) },
            properties: {
              color: l.color || INKS[5], width: l.width ?? 1.6, dashed: !!l.dashed,
              title: l.title || '', link: l.link ? JSON.stringify(l.link) : '', query: l.query ? JSON.stringify(l.query) : '',
            },
          })),
        },
      });
      const paint = { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': 0.85 };
      this.map.addLayer({ id: 'links-line', type: 'line', source: 'links-src', filter: ['!', ['get', 'dashed']],
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint });
      this.map.addLayer({ id: 'links-dashed', type: 'line', source: 'links-src', filter: ['get', 'dashed'],
        layout: { 'line-join': 'round' }, paint: { ...paint, 'line-dasharray': [2, 1.6] } });
    }
    const pts = (this.context || []).filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (pts.length) {
      this.map.addSource('context-src', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: pts.map(p => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
            properties: {
              color: p.color || INKS[5], radius: p.radius ?? 3.5,
              title: p.title || '', link: p.link ? JSON.stringify(p.link) : '', query: p.query ? JSON.stringify(p.query) : '',
            },
          })),
        },
      });
      this.map.addLayer({ id: 'context-points', type: 'circle', source: 'context-src', paint: {
        'circle-radius': zoomRadius(['get', 'radius']), 'circle-color': ['get', 'color'], 'circle-opacity': 0.7,
        'circle-stroke-width': 1, 'circle-stroke-color': paper,
      } });
    }
  }

  private removeUnderlay(): void {
    if (!this.map) return;
    ['links-line', 'links-dashed', 'context-points'].forEach(id => { if (this.map.getLayer(id)) this.map.removeLayer(id); });
    ['links-src', 'context-src'].forEach(id => { if (this.map.getSource(id)) this.map.removeSource(id); });
  }

  private okLngLat(c: any): boolean {
    return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[1]) <= 90;
  }

  /** A gentle arc from a to b (a quadratic curve bowed to one side). */
  private arc(a: [number, number], b: [number, number]): [number, number][] {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const bow = 0.18;
    const c: [number, number] = [(a[0] + b[0]) / 2 - dy * bow, (a[1] + b[1]) / 2 + dx * bow];
    const pts: [number, number][] = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, u = 1 - t;
      pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
    }
    return pts;
  }

  /**
   * Hover titles and click-through for the context points and links. Bound
   * once: MapLibre keeps layer-scoped handlers across the layers being
   * re-added and across style swaps.
   */
  /**
   * Indian land cessions: hovering shows every cession under the pointer (the
   * nations, the treaty's date, and what it meant in the map's year); a click
   * pins it, with links to the treaty and Royce's schedule. Dots win: over a
   * data point its own title shows instead.
   */
  private bindCessionEvents(): void {
    const overData = (point: any) => this.map.getLayer('data-point-layer')
      && this.map.queryRenderedFeatures(point, { layers: ['data-point-layer'] }).length > 0;
    this.map.on('mousemove', 'cession-hit', (e: any) => {
      if (this.cessionPin || overData(e.point)) return;
      const html = this.cessionHtml(e.features ?? [], false);
      if (!html) return;
      this.hoverPopup ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-vis-hover', offset: 8 });
      this.hoverPopup.setLngLat(e.lngLat).setHTML(html).addTo(this.map);
    });
    this.map.on('mouseleave', 'cession-hit', () => { if (!this.cessionPin) this.hoverPopup?.remove(); });
    this.map.on('click', 'cession-hit', (e: any) => {
      if (overData(e.point)) return;
      const html = this.cessionHtml(e.features ?? [], true);
      if (!html) return;
      this.hoverPopup?.remove();
      this.cessionPin?.remove();
      this.cessionPin = new maplibregl.Popup({ closeButton: true, closeOnClick: true, className: 'map-vis-cession', offset: 8, maxWidth: '320px' })
        .setLngLat(e.lngLat).setHTML(html).addTo(this.map);
      this.cessionPin.on('close', () => this.cessionPin = undefined);
    });
  }

  /**
   * Diocese territories: hovering one shows its name that year and the years
   * this outline of it held (the shapes are a work in progress). Dots win.
   */
  private bindDioceseEvents(): void {
    const overData = (point: any) => this.map.getLayer('data-point-layer')
      && this.map.queryRenderedFeatures(point, { layers: ['data-point-layer'] }).length > 0;
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    this.map.on('mousemove', 'diocese-hit', (e: any) => {
      const p = e.features?.[0]?.properties;
      if (!p || overData(e.point)) { this.hoverPopup?.remove(); return; }
      const from = Math.floor(p.from / 10000), to = Math.floor(p.to / 10000);
      const span = from === to ? `${from}` : `${from}–${to}`;
      this.hoverPopup ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-vis-hover', offset: 8 });
      this.hoverPopup.setLngLat(e.lngLat).setHTML(
        `<div class="cession-tip"><p><strong>${esc(p.name)}</strong><span class="cession-num">territory as drawn for ${esc(span)}</span></p></div>`,
      ).addTo(this.map);
    });
    this.map.on('mouseleave', 'diocese-hit', () => this.hoverPopup?.remove());
  }

  /** The cessions under a point, oldest first, as the tooltip's HTML (with links when pinned). */
  private cessionHtml(features: any[], pinned: boolean): string {
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    const seen = new Set<string>();
    const rows = features.map(f => f.properties)
      .filter(p => p?.cession && !seen.has(p.cession) && seen.add(p.cession))
      .sort((a, b) => a.ceded - b.ceded);
    if (!rows.length) return '';
    const date = (n: number) => new Date(Date.UTC(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100))
      .toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const day = this.year != null ? this.year * 10000 + 101 : null;
    const shown = rows.slice(0, 4).map(p => {
      const when = day == null ? '' : p.ceded > day ? ` · <em>still held in ${this.year}</em>`
        : ` · ${this.year! - Math.floor(p.ceded / 10000)} years before ${this.year}`;
      const links = pinned ? [p.treaty && `<a href="${esc(p.treaty)}" target="_blank" rel="noopener">Treaty</a>`,
        p.schedule && `<a href="${esc(p.schedule)}" target="_blank" rel="noopener">Royce's schedule</a>`].filter(Boolean).join(' · ') : '';
      return `<p><strong>${esc(p.tribes)}</strong><br>ceded ${esc(date(p.ceded))}${when}`
        + `<span class="cession-num">Royce cession ${esc(p.cession)}${links ? ' · ' + links : ''}</span></p>`;
    });
    const more = rows.length > 4 ? `<p class="cession-more">and ${rows.length - 4} more cessions of this ground</p>` : '';
    const hint = pinned ? '' : '<p class="cession-more">Click for the treaties</p>';
    return `<div class="cession-tip">${shown.join('')}${more}${hint}</div>`;
  }

  private bindUnderlayEvents(): void {
    for (const layer of ['context-points', 'links-line', 'links-dashed']) {
      this.map.on('mousemove', layer, (e: any) => {
        const f = e.features?.[0];
        if (!f) return;
        this.map.getCanvas().style.cursor = f.properties.link ? 'pointer' : '';
        if (!f.properties.title) return;
        this.hoverPopup ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-vis-hover', offset: 8 });
        this.hoverPopup.setLngLat(e.lngLat).setText(f.properties.title).addTo(this.map);
      });
      this.map.on('mouseleave', layer, () => {
        this.map.getCanvas().style.cursor = '';
        this.hoverPopup?.remove();
      });
      this.map.on('click', layer, (e: any) => {
        const props = e.features?.[0]?.properties;
        if (props?.link) this.router.navigate(JSON.parse(props.link), props.query ? { queryParams: JSON.parse(props.query) } : {});
      });
    }
  }

  /**
   * Draws the optional `track` polyline and emphasised `markers` on top of the
   * data layer — e.g. a centroid and the path it has travelled. Re-rendered
   * after every data/mode change so it stays above the data.
   */
  private renderOverlay(): void {
    if (!this.map) return;
    this.removeOverlay();

    const rings = (this.rings || []).filter(r => r && Number.isFinite(r.lat) && Number.isFinite(r.lng) && r.miles?.length);
    if (rings.length) {
      // each ring as a 72-point circle on the sphere, a faint dotted line
      const circle = (lat: number, lng: number, miles: number) => {
        const d = miles / 3958.8, la = lat * Math.PI / 180, lo = lng * Math.PI / 180, out: [number, number][] = [];
        for (let i = 0; i <= 72; i++) {
          const b = i / 72 * 2 * Math.PI;
          const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
          const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
          out.push([lo2 * 180 / Math.PI, la2 * 180 / Math.PI]);
        }
        return out;
      };
      this.map.addSource('overlay-rings-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: rings.flatMap(r => r.miles.map(m => ({
          type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: circle(r.lat, r.lng, m) },
          properties: { color: r.color || '#8f897d' },
        }))) },
      });
      const below = this.map.getLayer('context-points') ? 'context-points' : undefined;
      this.map.addLayer({
        id: 'overlay-rings', type: 'line', source: 'overlay-rings-src',
        paint: { 'line-color': ['get', 'color'], 'line-width': 0.8, 'line-opacity': 0.55, 'line-dasharray': [1, 2] },
      }, below);
    }

    if (Array.isArray(this.overlayTrack) && this.overlayTrack.length > 1) {
      const coords = this.overlayTrack.filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]));
      if (coords.length > 1) {
        this.map.addSource('overlay-track-src', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }
        });
        this.map.addLayer({
          id: 'overlay-track', type: 'line', source: 'overlay-track-src',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#1b1a17', 'line-width': 2, 'line-opacity': 0.65, 'line-dasharray': [1.5, 1.2] }
        });
      }
    }

    const pts = (this.overlayMarkers || []).filter(m => m && Number.isFinite(m.lat) && Number.isFinite(m.lng));
    if (pts.length) {
      this.map.addSource('overlay-markers-src', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: pts.map(m => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [m.lng, m.lat] },
            properties: { color: m.color || HIGHLIGHT_INK, title: m.title || '', radius: m.radius ?? 8 }
          }))
        }
      });
      this.map.addLayer({
        id: 'overlay-markers-halo', type: 'circle', source: 'overlay-markers-src',
        paint: { 'circle-radius': ['*', ['get', 'radius'], 2], 'circle-color': ['get', 'color'], 'circle-opacity': 0.22 }
      });
      this.map.addLayer({
        id: 'overlay-markers', type: 'circle', source: 'overlay-markers-src',
        paint: {
          'circle-radius': ['get', 'radius'], 'circle-color': ['get', 'color'],
          'circle-stroke-width': 2.5, 'circle-stroke-color': this.ringColor()
        }
      });
    }

    const labels = (this.labels || []).filter(l => l && l.text && Number.isFinite(l.lat) && Number.isFinite(l.lng));
    if (labels.length) {
      this.map.addSource('overlay-labels-src', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: labels.map(l => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [l.lng, l.lat] }, properties: { text: l.text } })),
        },
      });
      this.map.addLayer({
        id: 'overlay-labels', type: 'symbol', source: 'overlay-labels-src',
        layout: {
          'text-field': ['get', 'text'], 'text-font': Settings.mapFonts.italic, 'text-size': 13,
          'text-anchor': 'left', 'text-offset': [0.9, 0], 'text-max-width': 12,
          'text-allow-overlap': false, 'text-optional': true,
        },
        paint: {
          'text-color': this.dark ? '#ece7dc' : '#1b1a17',
          'text-halo-color': this.dark ? '#14130f' : '#ffffff', 'text-halo-width': 1.6,
        },
      });
    }
  }

  private removeOverlay(): void {
    if (!this.map) return;
    ['overlay-labels', 'overlay-markers', 'overlay-markers-halo', 'overlay-track', 'overlay-rings'].forEach(id => {
      if (this.map.getLayer(id)) this.map.removeLayer(id);
    });
    ['overlay-labels-src', 'overlay-markers-src', 'overlay-track-src', 'overlay-rings-src'].forEach(id => {
      if (this.map.getSource(id)) this.map.removeSource(id);
    });
  }

  /**
   * Paints a focus fill layer by area id from `shades` (a choropleth), or
   * restores its own paint when there is nothing to shade. True when shaded.
   */
  private shadeFocus(layer: any, shades: Record<string, string> | null): boolean {
    const ids = shades ? Object.keys(shades) : [];
    if (!this.focusPaint[layer.id]) {
      const p = layer.paint || {};
      this.focusPaint[layer.id] = { color: p['fill-color'], opacity: p['fill-opacity'] };
    }
    if (ids.length) {
      this.map.setPaintProperty(layer.id, 'fill-color', ['match', ['get', 'id'], ...ids.flatMap(id => [id, shades![id]]), 'rgba(0,0,0,0)']);
      this.map.setPaintProperty(layer.id, 'fill-opacity', 0.55);
      return true;
    }
    const own = this.focusPaint[layer.id];
    this.map.setPaintProperty(layer.id, 'fill-color', own.color);
    this.map.setPaintProperty(layer.id, 'fill-opacity', own.opacity);
    return false;
  }

  /**
   * Builds a point layer with interactivity.
   * Expects this.options.modeOptions to looks like...
   * {
   *   point: {
   *     paint: { ... }
   *   }
   * }
   * @param geojson geojson with datapoints to be added to the heatmap
   */
  private flashFrame = 0;

  /**
   * "New this year": rings in the rubric red pulse out from the points whose
   * data item has `options.isNew` (hosts set it for institutions first listed
   * in the year shown), twice, then go. Works over any display mode. With
   * reduced motion the rings show still for a moment instead.
   */
  private flashNew(features: any[]): void {
    cancelAnimationFrame(this.flashFrame);
    clearTimeout(this.flashFrame);
    if (!this.map) return;
    if (this.map.getLayer('new-flash')) this.map.removeLayer('new-flash');
    if (this.map.getSource('new-flash-src')) this.map.removeSource('new-flash-src');
    if (!features.length) return;
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--rubric').trim() || '#a1121f';
    this.map.addSource('new-flash-src', { type: 'geojson', data: { type: 'FeatureCollection', features } });
    this.map.addLayer({
      id: 'new-flash', type: 'circle', source: 'new-flash-src',
      paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ink, 'circle-stroke-width': 2, 'circle-radius': 7, 'circle-stroke-opacity': 0.9 }
    });
    const done = () => {
      if (this.map?.getLayer('new-flash')) this.map.removeLayer('new-flash');
      if (this.map?.getSource('new-flash-src')) this.map.removeSource('new-flash-src');
    };
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      this.flashFrame = window.setTimeout(done, 1600) as unknown as number;
      return;
    }
    const start = performance.now(), PULSE = 700, PULSES = 2;
    const step = (now: number) => {
      if (!this.map?.getLayer('new-flash')) return;
      const t = (now - start) / PULSE;
      if (t >= PULSES) { done(); return; }
      const p = t % 1;
      this.map.setPaintProperty('new-flash', 'circle-radius', 4 + p * 14);
      this.map.setPaintProperty('new-flash', 'circle-stroke-opacity', 0.9 * (1 - p));
      this.flashFrame = requestAnimationFrame(step);
    };
    this.flashFrame = requestAnimationFrame(step);
  }

  /** The paper's colour, for the thin ring that lifts a dot off the map (white rings glare on the dark map). */
  private ringColor(): string {
    return this.dark ? '#14130f' : '#ffffff';
  }

  private addPointLayer(geojson: any): void {
    let pointPaint = this.options.modeOptions?.point?.paint || {
      // scaled by zoom: half size at country zoom, so a thousand dots read as
      // a texture, and larger than asked once a region fills the view
      'circle-radius': zoomRadius(['coalesce', ['get', 'radius'], 8]),
      'circle-color': ['coalesce', ['get', 'color'], INKS[0]],
      'circle-stroke-width': 1,
      'circle-stroke-color': this.ringColor(),
      'circle-opacity': 0.8
    };
    this.map.addSource('data-point-src', { type: 'geojson', data: geojson });
    this.map.addLayer({
      id: 'data-point-layer',
      type: 'circle',
      source: 'data-point-src',
      paint: pointPaint
    });
    this.map.on('click', 'data-point-layer', (e: any) => {
      const feature = e.features[0];
      this.followLink(feature.properties.internalLink);
    });
    // Hover names the point, so it's clear what a click will open.
    this.pointPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
    this.map.on('mousemove', 'data-point-layer', (e: any) => {
      const f = e.features?.[0];
      this.map.getCanvas().style.cursor = f?.properties.internalLink ? 'pointer' : '';
      if (!f?.properties.title) return;
      this.pointPopup.setLngLat(f.geometry.coordinates).setText(f.properties.title).addTo(this.map);
    });
    this.map.on('mouseleave', 'data-point-layer', () => {
      this.map.getCanvas().style.cursor = '';
      this.pointPopup?.remove();
    });
  }

  /**
   * Grid-binning mode: aggregate the data points into a lat/lng grid and render
   * each occupied cell as a filled square shaded (discrete sqrt levels) by its
   * total — a lightweight gridded choropleth. Reusable for any density/coverage
   * view.
   *
   * Each point contributes its `options.value` (default 1) to the cell it falls
   * in. By default the grid REFINES as you zoom in (cells halve each zoom level)
   * so detail emerges on zoom. Configurable via options.modeOptions.bins:
   *   { size?: degrees at base zoom (default 0.5), ramp?: string[] light->dark,
   *     opacity?: number, adaptive?: boolean (default true), minSize?: degrees }
   */
  private addBinsLayer(): void {
    const cfg = this.options.modeOptions?.bins || {};
    const ramp: string[] = cfg.ramp || COUNT_RAMP;
    this.binsConfig = {
      baseSize: cfg.size || 0.5,
      ramp,
      opacity: cfg.opacity ?? 0.82,
      adaptive: cfg.adaptive !== false,
      // Scale the colour ramp to the darkest cell currently IN VIEW (not the
      // global max), so local variation stays visible when you zoom past
      // outliers. Recomputed on every pan/zoom.
      viewportScale: cfg.viewportScale !== false,
      baseZoom: this.options.zoom || 3,
      minSize: cfg.minSize || (cfg.size || 0.5) / 16
    };

    // Discrete colour per level (1..N) — reads variation better than a gradient.
    const matchExpr: any[] = ['match', ['get', 'level']];
    ramp.forEach((col, i) => matchExpr.push(i + 1, col));
    matchExpr.push(ramp[ramp.length - 1]);

    this.map.addSource('data-bins-src', { type: 'geojson', data: this.binsGeojson() });
    this.map.addLayer({
      id: 'data-bins-fill',
      type: 'fill',
      source: 'data-bins-src',
      paint: {
        'fill-color': matchExpr,
        'fill-opacity': this.binsConfig.opacity,
        'fill-outline-color': 'rgba(255,255,255,0.25)'
      }
    });

    // Hover shows the cell's total.
    this.binsPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 4 });
    this.map.on('mousemove', 'data-bins-fill', (e: any) => {
      const f = e.features?.[0];
      if (!f) return;
      this.map.getCanvas().style.cursor = 'pointer';
      this.binsPopup.setLngLat(e.lngLat).setHTML(`<strong>${f.properties.value}</strong>`).addTo(this.map);
    });
    this.map.on('mouseleave', 'data-bins-fill', () => {
      this.map.getCanvas().style.cursor = '';
      this.binsPopup?.remove();
    });

    // Recompute on pan/zoom: re-bin at the zoom-appropriate size and re-scale
    // the colour ramp to the cells now in view.
    if (this.binsConfig.adaptive || this.binsConfig.viewportScale) {
      this.binsViewHandler = () => {
        const src = this.map?.getSource('data-bins-src');
        if (src) src.setData(this.binsGeojson());
      };
      this.map.on('moveend', this.binsViewHandler);
    }
  }

  /** Cell size for the current zoom (halves each level in beyond base zoom). */
  private currentBinSize(): number {
    const c = this.binsConfig;
    if (!c.adaptive || !this.map) return c.baseSize;
    const steps = Math.max(0, Math.round(this.map.getZoom() - c.baseZoom));
    return Math.max(c.minSize, c.baseSize / Math.pow(2, steps));
  }

  /** Aggregate this.data into square cells of the current size; one feature each. */
  private binsGeojson(): any {
    const size = this.currentBinSize();
    const cells = new Map<string, { lat: number; lng: number; value: number }>();
    for (const item of this.data) {
      const lat = Number(item.latitude), lng = Number(item.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      const blat = Math.floor(lat / size) * size;
      const blng = Math.floor(lng / size) * size;
      const key = blat.toFixed(4) + '|' + blng.toFixed(4);
      let c = cells.get(key);
      if (!c) { c = { lat: blat, lng: blng, value: 0 }; cells.set(key, c); }
      c.value += (item.options?.value ?? 1);
    }

    // Scale the ramp to the darkest cell IN VIEW (so local variation survives
    // big outliers like New York), falling back to the global max if the
    // viewport is empty.
    let bounds: any = null;
    if (this.binsConfig.viewportScale && this.map) { try { bounds = this.map.getBounds(); } catch { /* not ready */ } }
    let max = 0;
    for (const c of cells.values()) {
      if (bounds) {
        const clat = c.lat + size / 2, clng = c.lng + size / 2;
        if (clat < bounds.getSouth() || clat > bounds.getNorth() || clng < bounds.getWest() || clng > bounds.getEast()) continue;
      }
      if (c.value > max) max = c.value;
    }
    if (!max) for (const c of cells.values()) if (c.value > max) max = c.value;
    max = max || 1;

    const n = this.binsConfig.ramp.length;
    const sm = Math.sqrt(max);
    const features = Array.from(cells.values()).map(c => ({
      type: 'Feature',
      properties: { value: c.value, level: Math.min(n, Math.max(1, Math.ceil((Math.sqrt(c.value) / sm) * n))) },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [c.lng, c.lat], [c.lng + size, c.lat], [c.lng + size, c.lat + size], [c.lng, c.lat + size], [c.lng, c.lat]
        ]]
      }
    }));
    return { type: 'FeatureCollection', features };
  }

  /** Fit the map to the current data points (used to focus a selection). */
  fitToData(padding = 48): void {
    const b = this.boundsOfPoints(this.data);
    if (b) this.fitToBounds(b, padding);
  }

  /** Frame the `fitTo` box, grown to at least ~10 km across. */
  private applyFit(): void {
    if (!this.map || !this.fitTo) return;
    const [w, s, e, n] = this.fitTo;
    const pad = (lo: number, hi: number, min: number) => hi - lo >= min ? [lo, hi] : [(lo + hi) / 2 - min / 2, (lo + hi) / 2 + min / 2];
    const [x0, x1] = pad(w, e, 0.12), [y0, y1] = pad(s, n, 0.09);
    this.map.fitBounds([[x0, y0], [x1, y1]], { padding: 40, maxZoom: 13, duration: 0 });
  }

  /** Fit the map to an explicit [west, south, east, north] box. */
  fitToBounds(b: [number, number, number, number], padding = 48): void {
    if (!this.map) return;
    this.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding, maxZoom: 9, duration: 0 });
  }

  private boundsOfPoints(pts: any[]): [number, number, number, number] | null {
    if (!Array.isArray(pts) || !pts.length) return null;
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const d of pts) {
      const lat = Number(d.latitude), lng = Number(d.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      if (lng < w) w = lng; if (lng > e) e = lng;
      if (lat < s) s = lat; if (lat > n) n = lat;
    }
    return w === Infinity ? null : [w, s, e, n];
  }

  /**
   * Builds a heatmap layer with interactivity.
   * Expects this.options.modeOptions to looks like...
   * {
   *   heat: {
   *    maxZoom: 10,
   *    paint: { ... },
   *   },
   *   point: {
   *     minZoom: 10,
   *     paint: { ... }
   *   }
   * }
   * @param geojson geojson with datapoints to be added to the heatmap
   */
  private addHeatmapLayer(geojson: any): void {
    let heatZoom = this.options.modeOptions?.heat?.maxZoom || 10;
    const customPaint = this.options.modeOptions?.heat?.paint;
    let heatPaint = customPaint || {
      // Heavier cells weigh more, capped so a single outlier doesn't dominate.
      'heatmap-weight': ['interpolate', ['linear'], ['get', 'value'], 0, 0, 10, 1],
      'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 3],
      'heatmap-color': [
        'interpolate', ['linear'], ['heatmap-density'],
        0, 'rgba(33,102,172,0)',
        0.2, 'rgb(103,169,207)',
        0.4, 'rgb(209,229,240)',
        0.6, 'rgb(253,219,199)',
        0.8, 'rgb(239,138,98)',
        1, 'rgb(178,24,43)'
      ],
      // Roughly-constant pixel radius so points separate (merge less) as you
      // zoom in, and blend together when zoomed out.
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 0, 4, 5, 16, 10, 16],
      'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 7, 1, 10, 0]
    };
    let pointZoom = this.options.modeOptions?.point?.minZoom || 10;
    let pointPaint = this.options.modeOptions?.point?.paint || {
      'circle-radius': 6,
      'circle-color': ['get', 'color'],
      'circle-stroke-width': 1,
      'circle-stroke-color': this.ringColor(),
      'circle-opacity': 0.8
    };
    this.map.addSource('data-heatmap-src', { type: 'geojson', data: geojson });
    this.map.addLayer({
      id: 'data-heatmap',
      type: 'heatmap',
      source: 'data-heatmap-src',
      maxzoom: heatZoom,
      paint: heatPaint
    });
    // Heatmap is a density view, not a click-through one — no navigation here
    // (the discrete Points / Normal modes handle click-to-detail).
    this.map.addLayer({
      id: 'data-heatmap-points',
      type: 'circle',
      source: 'data-heatmap-src',
      minzoom: pointZoom,
      paint: pointPaint
    });

    // Auto-exposure: rescale the heatmap's colour to the points currently in
    // view, recomputed on pan/zoom (unless the host supplied custom paint).
    this.heatConfig = { viewportScale: !customPaint && this.options.modeOptions?.heat?.viewportScale !== false };
    if (this.heatConfig.viewportScale) {
      this.tuneHeatmap();
      this.heatViewHandler = () => this.tuneHeatmap();
      this.map.on('moveend', this.heatViewHandler);
    }
  }

  /**
   * Auto-expose the heatmap to the points in view: estimate the densest visible
   * cluster (a coarse viewport grid of capped per-cell weight) and set intensity
   * inversely — sparse views get brighter, dense views dimmer — so local
   * variation stays readable on pan/zoom. Only intensity is touched, so the
   * heatmap never washes out to nothing.
   */
  private tuneHeatmap(): void {
    if (!this.map || !this.map.getLayer('data-heatmap')) return;
    let bounds: any = null;
    try { bounds = this.map.getBounds(); } catch { /* not ready */ }
    const W = bounds ? bounds.getWest() : -180, E = bounds ? bounds.getEast() : 180;
    const S = bounds ? bounds.getSouth() : -90, N = bounds ? bounds.getNorth() : 90;

    const GRID = 28;
    const cells = new Map<string, number>();
    let peak = 0, any = false;
    for (const item of this.data) {
      const lat = Number(item.latitude), lng = Number(item.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      if (lat < S || lat > N || lng < W || lng > E) continue;
      any = true;
      const w = Math.min(1, (item.options?.value ?? 1) / 10);   // matches the weight cap
      const gx = Math.min(GRID - 1, Math.floor(((lng - W) / ((E - W) || 1)) * GRID));
      const gy = Math.min(GRID - 1, Math.floor(((lat - S) / ((N - S) || 1)) * GRID));
      const k = gx + '_' + gy;
      const nv = (cells.get(k) || 0) + w;
      cells.set(k, nv);
      if (nv > peak) peak = nv;
    }
    if (!any) peak = 1;
    peak = peak || 1;

    // Densest visible cell should land near the top of the colour ramp.
    const base = Math.max(0.8, Math.min(6, 7 / peak));
    this.map.setPaintProperty('data-heatmap', 'heatmap-intensity',
      ['interpolate', ['linear'], ['zoom'], 0, base, 10, base * 2.6]);
  }

  /**
   * Builds a cluster map layer with interactivity.
   * Expects this.options.modeOptions to looks like...
   * {
   *   cluster: {
   *    maxZoom: 10,
   *    radius: 50,
   *    paint: { ... },
   *   },
   *   point: {
   *     paint: { ... }
   *   }
   * }
   * @param geojson geojson with the datapoints for the cluster map
   */
  private addClusterLayer(geojson: any): void {
    let clusterMaxZoom = this.options.modeOptions?.cluster?.maxZoom || 14;
    let clusterRadius = this.options.modeOptions?.cluster?.radius || 50;
    let clusterPaint = this.options.modeOptions?.cluster?.paint || {
      'circle-color': [
        'step', ['get', 'point_count'],
        COUNT_RAMP[1], 10,
        COUNT_RAMP[2], 30,
        COUNT_RAMP[3]
      ],
      'circle-radius': [
        'step', ['get', 'point_count'],
        15, 10, 20, 30, 25
      ]
    };
    let pointPaint = this.options.modeOptions?.point?.paint || {
      'circle-color': ['get', 'color'],
      'circle-radius': 8,
      'circle-stroke-width': 1,
      'circle-stroke-color': this.ringColor()
    };
    this.map.addSource('data-cluster-src', {
      type: 'geojson',
      data: geojson,
      cluster: true,
      clusterMaxZoom: clusterMaxZoom,
      clusterRadius: clusterRadius
    });
    this.map.addLayer({
      id: 'data-cluster',
      type: 'circle',
      source: 'data-cluster-src',
      filter: ['has', 'point_count'],
      paint: clusterPaint
    });
    this.map.addLayer({
      id: 'data-cluster-count',
      type: 'symbol',
      source: 'data-cluster-src',
      filter: ['has', 'point_count'],
      layout: {
        'text-field': '{point_count_abbreviated}',
        'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
        'text-size': 12
      }
    });
    this.map.addLayer({
      id: 'data-unclustered-point',
      type: 'circle',
      source: 'data-cluster-src',
      filter: ['!', ['has', 'point_count']],
      paint: pointPaint
    });
    this.map.on('click', 'data-cluster', (e: any) => {
      const features = this.map.queryRenderedFeatures(e.point, { layers: ['data-cluster'] });
      const clusterId = features[0].properties.cluster_id;
      (this.map.getSource('data-cluster-src') as any).getClusterExpansionZoom(clusterId, (err: any, zoom: number) => {
        if (err) return;
        this.map.easeTo({ center: features[0].geometry.coordinates, zoom });
      });
    });
    this.map.on('click', 'data-unclustered-point', (e: any) => {
      const feature = e.features[0];
      this.followLink(feature.properties.internalLink);
    });
    this.map.on('mouseenter', 'data-cluster', () => {
      this.map.getCanvas().style.cursor = 'pointer';
    });
    this.map.on('mouseleave', 'data-cluster', () => {
      this.map.getCanvas().style.cursor = '';
    });
  }

  /**
   * Opens a data point's `internalLink`: router commands (an array, which
   * MapLibre hands back JSON-encoded from a feature's properties) or a URL,
   * which may carry a query (`/institutions/x?year=1868`).
   */
  private followLink(link: any): void {
    if (!link) return;
    if (typeof link === 'string' && link.startsWith('[')) {
      try { link = JSON.parse(link); } catch { /* a plain URL after all */ }
    }
    if (Array.isArray(link)) this.router.navigate(link);
    else this.router.navigateByUrl(String(link));
  }

  /**
   * Adds individual markers to the map for each data point in normal mode.
   */
  private addMarkerLayer(): void {
    this.data.forEach(item => {
      if (item.latitude && item.longitude) {
        const marker = new maplibregl.Marker({
          color: item.options?.color || INKS[0],
          opacity: item.options?.opacity || 1,
          scale: item.options?.scale || 1
        })
          .setLngLat([item.longitude, item.latitude])
          .setPopup(new maplibregl.Popup({ offset: 25 }).setText(item.title || 'No label'))
          .addTo(this.map);
        marker.getElement().addEventListener('click', () => {
          this.followLink(item.internalLink);
        });
        this.markers.push(marker);
      }
    });
  }

  /**
   * Removes all map layers and sources related to heatmap and cluster modes.
   */
  private removeMapLayersAndSources(): void {
    [
      'data-heatmap', 'data-heatmap-points',
      'data-cluster', 'data-cluster-count', 'data-unclustered-point',
      'data-point-layer', 'data-bins-fill'
    ].forEach(layerId => {
      if (this.map && this.map.getLayer(layerId)) {
        this.map.removeLayer(layerId);
      }
    });
    ['data-heatmap-src', 'data-cluster-src', 'data-point-src', 'data-bins-src'].forEach(srcId => {
      if (this.map && this.map.getSource(srcId)) {
        this.map.removeSource(srcId);
      }
    });
    if (this.map) {
      this.map.off('click', 'data-heatmap-points');
      this.map.off('click', 'data-cluster');
      this.map.off('click', 'data-unclustered-point');
      this.map.off('mouseenter', 'data-cluster');
      this.map.off('mouseleave', 'data-cluster');
      this.map.off('click', 'data-point-layer');
      this.map.off('mousemove', 'data-point-layer');
      this.map.off('mouseleave', 'data-point-layer');
      this.pointPopup?.remove();
      this.map.off('mousemove', 'data-bins-fill');
      this.map.off('mouseleave', 'data-bins-fill');
      if (this.binsViewHandler) { this.map.off('moveend', this.binsViewHandler); this.binsViewHandler = undefined; }
      if (this.heatViewHandler) { this.map.off('moveend', this.heatViewHandler); this.heatViewHandler = undefined; }
      this.binsPopup?.remove();
    }
  }

  /**
   * Removes all markers from the map, when markers are used instead of layers.
   */
  private removeAllMarkers(): void {
    this.markers.forEach(marker => marker.remove());
    this.markers = [];
  }

  /**
   * Calculates the average latitude and longitude from the data points to center the map.
   * @returns {{ lat: number; lng: number } | null} Calculated lat/lng of the map center
   */
  private getCenterFromData(): { lat: number; lng: number } | null {
    if (this.data.length === 0) return null;
    if (this.data.length === 1) {
      const item = this.data[0];
      return { lat: item.latitude, lng: item.longitude };
    }
    let sumLat = 0, sumLng = 0, count = 0;
    this.data.forEach(item => {
      if (item.latitude && item.longitude) {
        sumLat += item.latitude;
        sumLng += item.longitude;
        count++;
      }
    });
    if (count === 0) return null;
    return { lat: sumLat / count, lng: sumLng / count };
  }

  /**
   * Calculates the optimal zoom level to fit all data points on the map, without being
   * too zoomed in or out.
   * @returns {integer} Optimal zoom level to display all data
   */
  private getAutoZoomLevel(): number {
    if (!Array.isArray(this.data) || this.data.length === 0) return this.options.zoom || 2;
    if (this.data.length === 1) return 12;
    // Get bounds & calculate max distance
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    this.data.forEach(item => {
      if (item.latitude && item.longitude) {
        minLat = Math.min(minLat, item.latitude);
        maxLat = Math.max(maxLat, item.latitude);
        minLng = Math.min(minLng, item.longitude);
        maxLng = Math.max(maxLng, item.longitude);
      }
    });
    const latDiff = maxLat - minLat;
    const lngDiff = maxLng - minLng;
    const maxDiff = Math.max(latDiff, lngDiff);

    // Sliding scale for zoom levels
    if (maxDiff < 0.01) return 14;
    if (maxDiff < 0.05) return 12;
    if (maxDiff < 0.2) return 10;
    if (maxDiff < 1) return 8;
    if (maxDiff < 5) return 6;
    return 2;
  }

  /**
   * Called to trigger the start of a map resize operation.
   * @param event Mouse event
   */
  startResize(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isResizing = true;
    this.startY = event.clientY;
    this.startHeight = this.mapRef.nativeElement.offsetHeight;
  }

  /**
   * Recalculates and applies the new map height during a resize operation.
   * @param event Mouse event
   */
@HostListener('document:mousemove', ['$event'])
onMouseMove(event: MouseEvent): void {
  if (!this.isResizing) return;
  const deltaY = event.clientY - this.startY;
  const newHeight = Math.max(200, this.startHeight + deltaY);
  this.options.size.height = `${newHeight}px`;
  if (this.mapRef?.nativeElement) {
    this.mapRef.nativeElement.style.height = `${newHeight}px`;
  }
  if (this.map) {
    this.map.resize();
  }
}

  /**
   * Ends the map resize operation.
   */
  @HostListener('document:mouseup')
  onMouseUp(): void {
    this.isResizing = false;
  }
}
