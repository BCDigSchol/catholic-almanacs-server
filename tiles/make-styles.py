#!/usr/bin/env python3
"""Writes the two map styles, styles/almanac-light.json and almanac-dark.json.

One layer list, two palettes, so light and dark never drift apart. The look
follows the site's "Directory" design (client/src/styles.scss): white paper,
ink linework, hairline state lines, italic display-face names, and no colour
of its own, so the data drawn on top is the only strong colour on the map.

Run it after changing a colour or a layer, then rebuild the tiles server image:
    python3 tiles/make-styles.py && docker compose up -d --build tiles
"""
import json
from pathlib import Path

FONT = "Old Standard TT"
REGULAR, ITALIC, BOLD = [f"{FONT} Regular"], [f"{FONT} Italic"], [f"{FONT} Bold"]

PALETTES = {
    "light": {
        "land": "#ffffff", "water": "#dfe6ea", "river": "#a9bcc6", "coast": "#9a9384",
        "state": "#b9b1a3", "border": "#5f5a50",
        "ink": "#1b1a17", "ink2": "#3d3a33", "ink3": "#5f5a50", "water_label": "#56707e",
        "dot": "#3d3a33",
        "road_minor": "#dcd7cc", "road_secondary": "#c4bcae", "road_major": "#9a9384",
        "rail": "#8a8478", "green": "#f3f1ea", "cemetery": "#ebe9e0",
        "foreign": "#ebe8e0", "old_road": "#5f5a50",
        "diocese": "#7a4a6a",
        "held": "#c08a2e", "recent": "#8a5a3a", "cession_line": "#a88a62",
        "shade": "#4a4036", "relief_light": "#ffffff", "trail": "#8a5a3a",
        "wash_light": "#e9e4d6", "wash": "#cfc6b0", "wash_dark": "#b3a98f",
    },
    "dark": {
        "land": "#14130f", "water": "#1c2227", "river": "#3b4b55", "coast": "#5a5548",
        "state": "#4a463c", "border": "#a39c8d",
        "ink": "#ece7dc", "ink2": "#cfc8b9", "ink3": "#a39c8d", "water_label": "#7f97a4",
        "dot": "#8a8476",
        "road_minor": "#2e2c26", "road_secondary": "#403d35", "road_major": "#625d52",
        "rail": "#7a7466", "green": "#1a1915", "cemetery": "#1e1d19",
        "foreign": "#22211c", "old_road": "#b5ae9f",
        "diocese": "#c49ab5",
        "held": "#d2a457", "recent": "#b98c6c", "cession_line": "#7d6a52",
        "shade": "#000000", "relief_light": "#4a463c", "trail": "#c9a06a",
        "wash_light": "#3a3729", "wash": "#5a5440", "wash_dark": "#7d7558",
    },
}

ATTRIBUTION = (
    '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a>'
    ' · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>'
    ' · <a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a>'
    ' (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>)'
)


# What a layer does on a map set to a year (map-vis applies it): "show" (a
# dated layer, hidden otherwise), "hide" (today's lines and names), or an
# opacity to fade to (today's streets, under the historical ones).
SHOW, HIDE = {"almanac:dated": "show"}, {"almanac:dated": "hide"}
# Diocese territories: dated like SHOW, but drawn only on maps that ask for
# them (map-vis [dioceses]); the fill only for the diocese a map picks out.
DIOCESES = {"almanac:dated": "dioceses"}
# Post offices (postoffices.pmtiles): dated, drawn only on maps that ask
# (map-vis [postOffices]), the Frontier dashboard's settled country.
POST_OFFICES = {"almanac:dated": "postoffices"}
# Dated, but on a map with no year (a record's "All years") drawn as of the
# latest almanac year rather than hidden: county lines, railroads, canals and
# steamboat rivers, which have no "today" layer to fall back on.
LATEST = {"almanac:dated": "latest"}
# Indian land cessions, on maps that ask for them (map-vis [cessions]): which
# part of the cession (held, recent, lines) a layer draws for the map's year.
def cessions(part):
    return {"almanac:dated": "cessions", "almanac:cession": part}


def fade(opacity):
    return {"almanac:dated": opacity}


# A dated layer's filter until a map picks a date: matches nothing. It is
# always ["all", <from test>, <to test>, ...more]: map-vis replaces the two
# date tests with the year's day and keeps the rest.
NO_DATE = ["all", ["<=", ["get", "from"], 0], [">=", ["get", "to"], 0]]

# the street detail around recorded places is today's OpenStreetMap (ODbL)
DETAIL_ATTRIBUTION = (
    'Street detail: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">'
    '© OpenStreetMap contributors</a> (ODbL)'
)

CESSION_ATTRIBUTION = (
    'Indian land cessions: <a href="https://data-usfs.hub.arcgis.com/datasets/usfs::tribal-lands-ceded-to-the-united-states-feature-layer"'
    ' target="_blank" rel="noopener">Tribal Lands Ceded to the United States</a>, U.S. Forest Service'
    ' (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>), after C. C. Royce (1899)'
)

COUNTY_ATTRIBUTION = (
    'Counties by year: <a href="https://publications.newberry.org/ahcb/" target="_blank" rel="noopener">'
    'Atlas of Historical County Boundaries</a>, The Newberry Library'
    ' (<a href="https://creativecommons.org/licenses/by-nc-sa/2.5/" target="_blank" rel="noopener">CC BY-NC-SA 2.5</a>)'
)

# the historical boundaries' provenance, shown in the map's (i) credit line
# whenever a map is set to a year (see README "Boundaries by year")
HISTORY_ATTRIBUTION = (
    'Boundaries by year: <a href="https://publications.newberry.org/ahcb/" target="_blank" rel="noopener">'
    'Atlas of Historical County Boundaries</a>, ed. John H. Long, The Newberry Library'
    ' (<a href="https://creativecommons.org/licenses/by-nc-sa/2.5/" target="_blank" rel="noopener">CC BY-NC-SA 2.5</a>)'
)


TRANSPORT_ATTRIBUTION = (
    'Railroads, canals and steamboat rivers by year: <a href="https://my.vanderbilt.edu/jeremyatack/data-downloads/"'
    ' target="_blank" rel="noopener">historical transportation GIS, Jeremy Atack, Vanderbilt University</a>'
)

DIOCESE_ATTRIBUTION = 'Diocese territories: Catholic Almanacs project, Boston College (in progress)'

TERRAIN_ATTRIBUTION = (
    'Terrain: United States 3DEP, SRTM and GMTED2010 data courtesy of the '
    '<a href="https://www.usgs.gov/3d-elevation-program" target="_blank" rel="noopener">U.S. Geological Survey</a>;'
    ' tiles by <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Mapzen</a>'
)

POST_OFFICE_ATTRIBUTION = (
    'Post offices by year: <a href="https://doi.org/10.7910/DVN/NUKCNA" target="_blank" rel="noopener">'
    'Cameron Blevins and Richard W. Helbock, US Post Offices</a> (CC0)'
)

TRAILS_ATTRIBUTION = (
    'Historic trails: <a href="https://www.nps.gov/orgs/1453/gis-data.htm" target="_blank" rel="noopener">'
    'National Park Service, National Trails office</a>'
)

# Brown's 1880 street grids, used with their written permission (8 Dec 2026);
# the credit and the citation are conditions of it (README.md, "City streets of 1880")
STREETS_1880_ATTRIBUTION = (
    'Streets as of 1880: <a href="https://s4.ad.brown.edu/Projects/UTP2/39cities.htm" target="_blank" rel="noopener">'
    'Urban Transition Historical GIS Project</a>, Brown University'
    ' (Logan, Jindrich, Shin and Zhang 2011), with permission'
)

OHM_ATTRIBUTION = (
    'Streets by year: <a href="https://www.openhistoricalmap.org/copyright" target="_blank" rel="noopener">'
    '© OpenHistoricalMap contributors</a> (CC0)'
)


def zoom(*stops):
    return ["interpolate", ["linear"], ["zoom"], *stops]


def layers(c):
    halo = c["land"]
    return [
        {"id": "water", "type": "background", "paint": {"background-color": c["water"]}},
        {"id": "land", "type": "fill", "source": "base", "source-layer": "land",
         "paint": {"fill-color": c["land"], "fill-antialias": False}},
        # A dated map tints all land as foreign, then lays the United States of
        # that day over it in paper, so the border falls wherever it was then
        # (Mexico's north before 1848, Texas as a republic) rather than today.
        {"id": "history-foreign", "metadata": SHOW, "type": "fill", "source": "base", "source-layer": "land",
         "layout": {"visibility": "none"},
         "paint": {"fill-color": c["foreign"], "fill-antialias": False}},
        {"id": "history-fill", "metadata": SHOW, "type": "fill", "source": "history", "source-layer": "states",
         "layout": {"visibility": "none"},
         # the United States proper: not the Texas Republic or Oregon Country
         "filter": [*NO_DATE, ["match", ["get", "kind"], ["state", "territory", "district"], True, False]],
         "paint": {"fill-color": c["land"], "fill-antialias": False}},
        # an engraved coastline: one fine ink line around the land
        # ── the relief (terrain.pmtiles, elevation the map shades itself):
        # faint, under the water and everything drawn; eased off where the
        # streets take over
        {"id": "hillshade", "type": "hillshade", "source": "terrain", "maxzoom": 14,
         "paint": {"hillshade-exaggeration": zoom(3, 0.45, 9, 0.35, 12, 0.2, 14, 0.08),
                   # on the dark page the land is near black, so the relief is in the lit slopes
                   "hillshade-shadow-color": c["shade"], "hillshade-highlight-color": c["relief_light"],
                   "hillshade-accent-color": c["shade"], "hillshade-illumination-direction": 335}},
        {"id": "coast", "type": "line", "source": "base", "source-layer": "land",
         "paint": {"line-color": c["coast"], "line-width": zoom(2, 0.3, 8, 0.7)}},
        {"id": "lakes", "type": "fill", "source": "base", "source-layer": "lakes",
         "paint": {"fill-color": c["water"], "fill-outline-color": c["coast"]}},
        {"id": "rivers", "type": "line", "source": "base", "source-layer": "rivers",
         "layout": {"line-cap": "round", "line-join": "round"},
         "paint": {"line-color": c["river"],
                   "line-width": zoom(3, ["case", ["<=", ["get", "rank"], 4], 0.7, 0.3],
                                      8, ["case", ["<=", ["get", "rank"], 4], 1.6, 0.8]),
                   # Natural Earth's lines are too coarse at street zoom, where
                   # the detail layer draws the real banks
                   "line-opacity": zoom(10, 1, 11, 0)}},
        # ── street detail around recorded places (zoom 10+; detail.pmtiles) ──
        {"id": "detail-green", "type": "fill", "source": "detail", "source-layer": "green",
         "paint": {"fill-color": ["match", ["get", "kind"], "cemetery", c["cemetery"], c["green"]],
                   "fill-outline-color": c["road_minor"]}},
        {"id": "detail-water", "type": "fill", "source": "detail", "source-layer": "water",
         "paint": {"fill-color": c["water"]}},
        {"id": "detail-waterways", "type": "line", "source": "detail", "source-layer": "waterways",
         "layout": {"line-cap": "round", "line-join": "round"},
         "paint": {"line-color": c["river"],
                   "line-width": zoom(10, ["match", ["get", "kind"], "stream", 0.4, 1], 15, ["match", ["get", "kind"], "stream", 1.2, 3])}},
        {"id": "detail-rail", "metadata": fade(0.35), "type": "line", "source": "detail", "source-layer": "rail",
         "paint": {"line-color": c["rail"], "line-width": zoom(11, 0.5, 15, 1.2), "line-dasharray": [4, 2]}},
        {"id": "detail-roads", "metadata": fade(0.35), "type": "line", "source": "detail", "source-layer": "roads",
         "layout": {"line-cap": "round", "line-join": "round"},
         # main and secondary streets lead; motorways (modern) stay as quiet
         # as side streets, so the older street plan reads first
         "paint": {"line-color": ["match", ["get", "kind"], "major", c["road_major"],
                                  "secondary", c["road_secondary"], c["road_minor"]],
                   "line-width": zoom(10, ["match", ["get", "kind"], "major", 0.8, "secondary", 0.5, "motorway", 0.5, 0.3],
                                      13, ["match", ["get", "kind"], "major", 1.6, "secondary", 1.2, "motorway", 1.2, 0.8],
                                      15, ["match", ["get", "kind"], "major", 3, "secondary", 2.5, "motorway", 2, 2])}},
        # ── the city streets of 1880 (streets1880.pmtiles, Brown's grids), on
        # every map, with a year or without (the project's choice: the grid of
        # 1880 stands in for every year, and map-vis says so under the map).
        # No dated rule and no date filter; fainter than OpenHistoricalMap's
        # streets of the year, which lie over them on a dated map.
        {"id": "streets1880-roads", "type": "line", "source": "streets1880", "source-layer": "roads",
         "layout": {"line-cap": "round", "line-join": "round"},
         "paint": {"line-color": c["old_road"], "line-opacity": 0.5,
                   "line-width": zoom(10, 0.25, 13, ["match", ["get", "kind"], "alley", 0.4, 0.7],
                                      15, ["match", ["get", "kind"], "alley", 0.8, 1.5])}},
        # ── the streets and railways of one date (ohm.pmtiles), in ink over
        # today's, which fade; coverage is what OpenHistoricalMap has
        {"id": "ohm-rail", "metadata": SHOW, "type": "line", "source": "ohm", "source-layer": "rail",
         "layout": {"visibility": "none"}, "filter": NO_DATE,
         "paint": {"line-color": c["old_road"], "line-width": zoom(11, 0.6, 15, 1.4),
                   "line-dasharray": [4, 2]}},
        {"id": "ohm-roads", "metadata": SHOW, "type": "line", "source": "ohm", "source-layer": "roads",
         "layout": {"visibility": "none", "line-cap": "round", "line-join": "round"}, "filter": NO_DATE,
         "paint": {"line-color": c["old_road"],
                   "line-width": zoom(10, ["match", ["get", "kind"], "major", 0.8, "secondary", 0.6, 0.4],
                                      13, ["match", ["get", "kind"], "major", 1.6, "secondary", 1.2, "alley", 0.5, 0.9],
                                      15, ["match", ["get", "kind"], "major", 3, "secondary", 2.4, "alley", 1, 1.8])}},
        # ── the railroads, canals and steamboat rivers of one year
        # (transport.pmtiles; with no year, the latest almanac year's); to
        # zoom 12, where they would sit off the streets
        {"id": "transport-steamboat", "metadata": LATEST, "type": "line", "source": "transport", "source-layer": "transport",
         "maxzoom": 12, "layout": {"visibility": "none", "line-cap": "round", "line-join": "round"},
         "filter": [*NO_DATE, ["==", ["get", "kind"], "steamboat"]],
         "paint": {"line-color": c["water_label"], "line-width": zoom(3, 1, 8, 2.2), "line-dasharray": [0.2, 2]}},
        {"id": "transport-canals", "metadata": LATEST, "type": "line", "source": "transport", "source-layer": "transport",
         "maxzoom": 12, "layout": {"visibility": "none", "line-join": "round"},
         "filter": [*NO_DATE, ["==", ["get", "kind"], "canal"]],
         "paint": {"line-color": c["water_label"], "line-width": zoom(4, 0.8, 10, 2)}},
        {"id": "transport-rail", "metadata": LATEST, "type": "line", "source": "transport", "source-layer": "transport",
         "maxzoom": 12, "layout": {"visibility": "none", "line-join": "round"},
         "filter": [*NO_DATE, ["==", ["get", "kind"], "rail"]],
         "paint": {"line-color": c["ink2"], "line-width": zoom(3, 0.5, 6, 0.9, 10, 1.4)}},
        # the map railway: short ties across the line, a "|" set every few
        # pixels along it (placed along a line, each glyph turns to cross it)
        {"id": "transport-rail-ties", "metadata": LATEST, "type": "symbol", "source": "transport", "source-layer": "transport",
         "minzoom": 3.5, "maxzoom": 12,
         "layout": {"visibility": "none", "symbol-placement": "line",
                    # small and close at country zoom, so a line still reads as track
                    "symbol-spacing": zoom(3.5, 4, 7, 6, 11, 7),
                    "text-field": "|", "text-font": REGULAR, "text-size": zoom(3.5, 5, 6, 7, 9, 9, 11, 12),
                    "text-keep-upright": False, "text-rotation-alignment": "map", "text-pitch-alignment": "map",
                    "text-allow-overlap": True, "text-ignore-placement": True, "text-padding": 0},
         "filter": [*NO_DATE, ["==", ["get", "kind"], "rail"]],
         "paint": {"text-color": c["ink2"]}},
        # ── the post offices open in one year (postoffices.pmtiles), on maps
        # that ask for them: small quiet dots, the settled country of that day
        # at country and regional zoom, a wash of settlement rather than
        # thousands of dots; the dots take over from zoom 7
        {"id": "postoffices-wash", "metadata": POST_OFFICES, "type": "heatmap", "source": "postoffices", "source-layer": "wash",
         "minzoom": 3, "maxzoom": 8, "layout": {"visibility": "none"},
         "filter": NO_DATE,
         "paint": {"heatmap-weight": 1, "heatmap-intensity": zoom(3, 0.05, 7, 0.2),
                   "heatmap-radius": zoom(3, 4, 7, 12),
                   "heatmap-opacity": zoom(3, 0.7, 7, 0.55, 8, 0),
                   "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"],
                                     0, "rgba(0,0,0,0)", 0.15, c["wash_light"], 0.6, c["wash"], 1, c["wash_dark"]]}},
        {"id": "postoffices-dots", "metadata": POST_OFFICES, "type": "circle", "source": "postoffices", "source-layer": "postoffices",
         "minzoom": 6.5, "layout": {"visibility": "none"},
         "filter": NO_DATE,
         "paint": {"circle-color": c["ink3"], "circle-opacity": zoom(6.5, 0, 7.5, 0.5, 12, 0.6),
                   "circle-radius": zoom(6.5, 1.2, 9, 2.2, 12, 3.5)}},
        {"id": "postoffices-labels", "metadata": POST_OFFICES, "type": "symbol", "source": "postoffices", "source-layer": "postoffices",
         "minzoom": 9, "layout": {"visibility": "none", "text-field": ["get", "name"], "text-font": REGULAR,
                                  "text-size": zoom(9, 9, 12, 11), "text-offset": [0, 0.9], "text-anchor": "top", "text-padding": 6},
         "filter": NO_DATE,
         "paint": {"text-color": c["ink3"], "text-halo-color": halo, "text-halo-width": 1.2}},
        # ── the historic trails and roads of one year (trails.pmtiles): wagon
        # roads as long dashes, horse and mail routes and the removal routes
        # dotted; with no year, the latest almanac year's
        {"id": "trails-roads", "metadata": LATEST, "type": "line", "source": "trails", "source-layer": "trails",
         "maxzoom": 13, "layout": {"visibility": "none", "line-join": "round"},
         "filter": [*NO_DATE, ["==", ["get", "kind"], "road"]],
         "paint": {"line-color": c["trail"], "line-width": zoom(3, 0.9, 8, 1.8, 12, 2.6), "line-dasharray": [4, 2.5]}},
        {"id": "trails-routes", "metadata": LATEST, "type": "line", "source": "trails", "source-layer": "trails",
         "maxzoom": 13, "layout": {"visibility": "none", "line-cap": "round", "line-join": "round"},
         "filter": [*NO_DATE, ["!=", ["get", "kind"], "road"]],
         "paint": {"line-color": c["trail"], "line-width": zoom(3, 1, 8, 2, 12, 2.8), "line-dasharray": [0.1, 2.2]}},
        {"id": "trails-labels", "metadata": LATEST, "type": "symbol", "source": "trails", "source-layer": "trails",
         "minzoom": 4.5, "maxzoom": 13,
         "layout": {"visibility": "none", "symbol-placement": "line", "symbol-spacing": 400,
                    "text-field": ["get", "short"], "text-font": ITALIC, "text-size": zoom(4.5, 10, 9, 12),
                    "text-letter-spacing": 0.08, "text-max-angle": 25, "text-padding": 8},
         "filter": NO_DATE,
         "paint": {"text-color": c["trail"], "text-halo-color": halo, "text-halo-width": 1.4}},
        {"id": "state-boundaries", "metadata": HIDE, "type": "line", "source": "base", "source-layer": "state_boundaries",
         "paint": {"line-color": c["state"], "line-width": zoom(3, 0.4, 8, 1)}},
        # ── the counties of one date (counties.pmtiles), from zoom 6 ──
        # the county a map picks out (map-vis [countyFocus]), shaded
        {"id": "county-focus", "metadata": LATEST, "type": "fill", "source": "counties", "source-layer": "counties",
         "layout": {"visibility": "none"},
         "filter": [*NO_DATE, ["==", ["get", "id"], ""]],
         "paint": {"fill-color": c["recent"], "fill-opacity": 0.12}},
        {"id": "county-lines", "metadata": LATEST, "type": "line", "source": "counties", "source-layer": "counties",
         "minzoom": 6,
         "layout": {"visibility": "none", "line-join": "round"},
         "filter": NO_DATE,
         "paint": {"line-color": c["state"], "line-width": zoom(6, 0.4, 10, 0.9), "line-dasharray": [1, 1.5]}},
        # ── the states and territories of one date (history.pmtiles) ──
        # Hidden here: a map given a year shows these in place of today's state
        # lines, borders and names, filtered to that year (map-vis, HISTORY_LAYERS).
        {"id": "history-lines", "metadata": SHOW, "type": "line", "source": "history", "source-layer": "states",
         "layout": {"visibility": "none", "line-join": "round"},
         "filter": NO_DATE,
         "paint": {"line-color": c["border"], "line-width": zoom(3, 0.5, 8, 1.1)}},
        # ── Indian land cessions (cessions.pmtiles), when a map asks: land still
        #    held on the map's day, land ceded in the ten years before it, and
        #    every cession's outline ──
        {"id": "cession-held", "metadata": cessions("held"), "type": "fill", "source": "cessions", "source-layer": "cessions",
         "layout": {"visibility": "none"},
         "paint": {"fill-color": c["held"], "fill-opacity": 0.16}},
        {"id": "cession-recent", "metadata": cessions("recent"), "type": "fill", "source": "cessions", "source-layer": "cessions",
         "layout": {"visibility": "none"},
         "paint": {"fill-color": c["recent"], "fill-opacity": 0.12}},
        # invisible, over every cession: what the pointer hovers for its tooltip
        {"id": "cession-hit", "metadata": cessions("hit"), "type": "fill", "source": "cessions", "source-layer": "cessions",
         "layout": {"visibility": "none"},
         "paint": {"fill-color": c["held"], "fill-opacity": 0}},
        {"id": "cession-lines", "metadata": cessions("lines"), "type": "line", "source": "cessions", "source-layer": "cessions",
         "layout": {"visibility": "none", "line-join": "round"},
         "paint": {"line-color": c["cession_line"], "line-opacity": 0.6, "line-width": zoom(3, 0.4, 8, 1)}},
        # ── diocese territories of one date (dioceses.pmtiles), when a map asks ──
        {"id": "diocese-focus", "metadata": DIOCESES, "type": "fill", "source": "dioceses", "source-layer": "dioceses",
         "layout": {"visibility": "none"},
         "filter": [*NO_DATE, ["==", ["get", "id"], ""]],
         "paint": {"fill-color": c["diocese"], "fill-opacity": 0.1}},
        # invisible, over every territory: what the pointer hovers for its tooltip
        {"id": "diocese-hit", "metadata": DIOCESES, "type": "fill", "source": "dioceses", "source-layer": "dioceses",
         "layout": {"visibility": "none"},
         "filter": NO_DATE,
         "paint": {"fill-color": c["diocese"], "fill-opacity": 0}},
        {"id": "diocese-lines", "metadata": DIOCESES, "type": "line", "source": "dioceses", "source-layer": "dioceses",
         "layout": {"visibility": "none", "line-join": "round"},
         "filter": NO_DATE,
         "paint": {"line-color": c["diocese"], "line-opacity": 0.9,
                   "line-width": zoom(3, 1.2, 8, 2.6), "line-dasharray": [3, 1.2]}},
        {"id": "boundaries", "metadata": HIDE, "type": "line", "source": "base", "source-layer": "boundaries",
         "layout": {"line-join": "round"},
         "paint": {"line-color": c["border"], "line-width": zoom(2, 0.6, 8, 1.4),
                   "line-dasharray": [6, 2, 1, 2]}},
        {"id": "place-dots", "type": "circle", "source": "base", "source-layer": "places",
         "minzoom": 4,
         "paint": {"circle-color": c["dot"],
                   "circle-radius": zoom(4, ["case", ["==", ["get", "capital"], 1], 2, 1.3],
                                         10, ["case", ["==", ["get", "capital"], 1], 3, 2]),
                   "circle-stroke-color": halo, "circle-stroke-width": 0.8}},
        {"id": "marine-labels", "type": "symbol", "source": "base", "source-layer": "marine_labels",
         "layout": {"text-field": ["get", "name"], "text-font": ITALIC,
                    "text-size": zoom(2, 11, 6, 15), "text-letter-spacing": 0.12,
                    "text-max-width": 8, "symbol-sort-key": ["get", "rank"]},
         "paint": {"text-color": c["water_label"]}},
        {"id": "lake-labels", "type": "symbol", "source": "base", "source-layer": "lakes",
         "minzoom": 5,
         "layout": {"text-field": ["get", "name"], "text-font": ITALIC,
                    "text-size": zoom(5, 11, 9, 14), "text-max-width": 7},
         "paint": {"text-color": c["water_label"], "text-halo-color": c["water"], "text-halo-width": 1}},
        {"id": "river-labels", "type": "symbol", "source": "base", "source-layer": "rivers",
         "minzoom": 6, "maxzoom": 11,
         "layout": {"symbol-placement": "line", "text-field": ["get", "name"], "text-font": ITALIC,
                    "text-size": zoom(6, 11, 10, 13), "symbol-spacing": 400},
         "paint": {"text-color": c["water_label"], "text-halo-color": halo, "text-halo-width": 1.2}},
        {"id": "detail-road-labels", "metadata": HIDE, "type": "symbol", "source": "detail", "source-layer": "roads",
         "minzoom": 14,
         "layout": {"symbol-placement": "line", "text-field": ["get", "name"], "text-font": REGULAR,
                    "text-size": zoom(14, 10, 15, 12), "symbol-spacing": 300},
         "paint": {"text-color": c["ink3"], "text-halo-color": halo, "text-halo-width": 1.5}},
        {"id": "streets1880-road-labels", "type": "symbol", "source": "streets1880",
         "source-layer": "roads", "minzoom": 14,
         "layout": {"symbol-placement": "line", "text-field": ["get", "name"],
                    "text-font": REGULAR, "text-size": zoom(14, 10, 15, 12), "symbol-spacing": 300},
         "paint": {"text-color": c["ink3"], "text-halo-color": halo, "text-halo-width": 1.5}},
        {"id": "ohm-road-labels", "metadata": SHOW, "type": "symbol", "source": "ohm", "source-layer": "roads",
         "minzoom": 14, "filter": NO_DATE,
         "layout": {"visibility": "none", "symbol-placement": "line", "text-field": ["get", "name"],
                    "text-font": REGULAR, "text-size": zoom(14, 10, 15, 12), "symbol-spacing": 300},
         "paint": {"text-color": c["ink2"], "text-halo-color": halo, "text-halo-width": 1.5}},
        {"id": "detail-green-labels", "type": "symbol", "source": "detail", "source-layer": "green",
         "minzoom": 15,
         "layout": {"text-field": ["get", "name"], "text-font": ITALIC, "text-size": 11, "text-max-width": 7},
         "paint": {"text-color": c["ink3"], "text-halo-color": halo, "text-halo-width": 1.2}},
        # a year's states in italic capitals, as below; territories and other
        # areas (Texas Republic, Oregon Country) in italic lower case; the
        # neighbouring countries widely spaced
        {"id": "history-labels", "metadata": SHOW, "type": "symbol", "source": "history", "source-layer": "state_labels",
         "maxzoom": 8,
         "layout": {"visibility": "none",
                    "text-field": ["get", "name"], "text-font": ITALIC,
                    "text-size": zoom(3, 10, 7, 15),
                    "text-transform": ["match", ["get", "kind"], ["state", "nation"], "uppercase", "none"],
                    "text-letter-spacing": ["match", ["get", "kind"], "nation", 0.3, "state", 0.18, 0.04],
                    "text-max-width": 8,
                    # big areas claim their place first; small ones fit in where there is room
                    "symbol-sort-key": ["-", 0, ["get", "area"]]},
         "filter": NO_DATE,
         "paint": {"text-color": c["ink3"], "text-halo-color": halo, "text-halo-width": 1.5}},
        # diocese names in italic, in the diocese ink, the larger first
        {"id": "diocese-labels", "metadata": DIOCESES, "type": "symbol", "source": "dioceses", "source-layer": "diocese_labels",
         "layout": {"visibility": "none",
                    "text-field": ["get", "name"], "text-font": ITALIC,
                    "text-size": zoom(3, 10, 8, 14), "text-max-width": 7,
                    "symbol-sort-key": ["-", 0, ["get", "area"]]},
         "filter": NO_DATE,
         "paint": {"text-color": c["diocese"], "text-halo-color": halo, "text-halo-width": 1.5}},
        # county names: very light italic, with the lines from zoom 6, in the
        # lines' own pale ink so they stay in the background
        {"id": "county-labels", "metadata": LATEST, "type": "symbol", "source": "counties", "source-layer": "county_labels",
         "minzoom": 6,
         "layout": {"visibility": "none",
                    "text-field": ["get", "name"], "text-font": ITALIC,
                    "text-size": zoom(6, 9, 8, 10.5, 11, 12), "text-letter-spacing": 0.08, "text-max-width": 7,
                    "symbol-sort-key": ["-", 0, ["get", "area"]]},
         "filter": NO_DATE,
         "paint": {"text-color": c["state"], "text-halo-color": halo, "text-halo-width": 1}},
        # state names: italic capitals, spaced, as the almanacs set them
        {"id": "state-labels", "metadata": HIDE, "type": "symbol", "source": "base", "source-layer": "state_labels",
         "maxzoom": 8,
         "layout": {"text-field": ["step", ["zoom"], ["get", "abbr"], 4, ["get", "name"]],
                    "text-font": ITALIC, "text-size": zoom(3, 10, 7, 15),
                    "text-transform": "uppercase", "text-letter-spacing": 0.18, "text-max-width": 8},
         "paint": {"text-color": c["ink3"], "text-halo-color": halo, "text-halo-width": 1.5}},
        {"id": "place-labels", "type": "symbol", "source": "base", "source-layer": "places",
         "minzoom": 4,
         "layout": {"text-field": ["get", "name"],
                    "text-font": ["case", ["==", ["get", "capital"], 1], ["literal", BOLD], ["literal", REGULAR]],
                    "text-size": zoom(4, ["case", ["<=", ["get", "rank"], 4], 13, 11],
                                      10, ["case", ["<=", ["get", "rank"], 6], 17, 14]),
                    "text-anchor": "left", "text-offset": [0.5, 0], "text-max-width": 8,
                    "symbol-sort-key": ["get", "rank"]},
         "paint": {"text-color": c["ink"], "text-halo-color": halo, "text-halo-width": 1.5}},
    ]


def style(name, c):
    return {
        "version": 8,
        "name": f"Catholic Almanacs — {name}",
        "metadata": {"description": "North American base map for the Catholic Almanacs (Hawaii excluded). "
                                    "Generated by tiles/make-styles.py; ${TILES_PUBLIC_URL} is filled in "
                                    "when the tile server starts."},
        "sources": {
            "base": {"type": "vector", "url": "${TILES_PUBLIC_URL}/base", "attribution": ATTRIBUTION},
            # built by `tiles-build detail`; until then its layers simply draw nothing
            "detail": {"type": "vector", "url": "${TILES_PUBLIC_URL}/detail", "attribution": DETAIL_ATTRIBUTION},
            # built by `tiles-build history`
            "history": {"type": "vector", "url": "${TILES_PUBLIC_URL}/history",
                        "attribution": HISTORY_ATTRIBUTION},
            # built by `tiles-build transport`
            "transport": {"type": "vector", "url": "${TILES_PUBLIC_URL}/transport", "attribution": TRANSPORT_ATTRIBUTION},
            # built by `tiles-build cessions`
            "cessions": {"type": "vector", "url": "${TILES_PUBLIC_URL}/cessions", "attribution": CESSION_ATTRIBUTION},
            # built by `tiles-build counties`
            "counties": {"type": "vector", "url": "${TILES_PUBLIC_URL}/counties", "attribution": COUNTY_ATTRIBUTION},
            # built by `tiles-build dioceses`
            "dioceses": {"type": "vector", "url": "${TILES_PUBLIC_URL}/dioceses", "attribution": DIOCESE_ATTRIBUTION},
            # built by `tiles-build frontier`
            "postoffices": {"type": "vector", "url": "${TILES_PUBLIC_URL}/postoffices", "attribution": POST_OFFICE_ATTRIBUTION},
            # built by `tiles-build trails`
            "trails": {"type": "vector", "url": "${TILES_PUBLIC_URL}/trails", "attribution": TRAILS_ATTRIBUTION},
            # built by `tiles-build terrain`: elevation, which the hillshade layer shades
            "terrain": {"type": "raster-dem", "url": "${TILES_PUBLIC_URL}/terrain", "encoding": "terrarium",
                        "tileSize": 256, "attribution": TERRAIN_ATTRIBUTION},
            # built by `tiles-build streets1880`, where someone has supplied Brown's files
            "streets1880": {"type": "vector", "url": "${TILES_PUBLIC_URL}/streets1880",
                            "attribution": STREETS_1880_ATTRIBUTION},
            # built by `tiles-build ohm`
            "ohm": {"type": "vector", "url": "${TILES_PUBLIC_URL}/ohm", "attribution": OHM_ATTRIBUTION},
        },
        "glyphs": "${TILES_PUBLIC_URL}/font/{fontstack}/{range}",
        "layers": layers(c),
    }


if __name__ == "__main__":
    out = Path(__file__).parent / "styles"
    out.mkdir(exist_ok=True)
    for name, palette in PALETTES.items():
        path = out / f"almanac-{name}.json"
        path.write_text(json.dumps(style(name, palette), indent=2, ensure_ascii=False) + "\n")
        print("wrote", path)
