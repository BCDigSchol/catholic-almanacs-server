# Map tiles

Self-hosted base map for the site's maps, in place of OpenStreetMap / Carto.
Two containers share one volume of tiles:

- **`tiles-build`** is a one-off job. It writes eight files into the
  `tiles-data` volume: `base.pmtiles` (North America, zoom 0–10),
  `history.pmtiles` (US states and territories by date, zoom 0–10),
  `counties.pmtiles` (US counties by date, 1830–1875, zoom 2–10: shaded as a choropleth from zoom 2, lines drawn from zoom 6),
  `cessions.pmtiles` (Indian land cessions with their dates, zoom 2–10),
  `transport.pmtiles` (railroads, canals and steamboat rivers by year, zoom 3–12),
  `dioceses.pmtiles` (diocese territories by year, zoom 0–10),
  `ohm.pmtiles` (OpenHistoricalMap streets and railways by date, zoom 10–15),
  `streets1880.pmtiles` (city street plans of 1880 from Brown University, zoom 10–15; built only where someone has supplied Brown's file),
  `trails.pmtiles` (the historic trails and roads with their years in use, zoom 2–12),
  `postoffices.pmtiles` (the post offices with the years each was open, zoom 3–12),
  `terrain.pmtiles` (elevation over the lower 48, terrarium-encoded PNG, zoom 0–10,
  which the map shades itself as relief)
  and `detail.pmtiles` (today's streets around every recorded place, zoom 10–15).
  Five JSON files for the API go beside them: `transport-distances.json`,
  `diocese-territories.json`, `record-counties.json`, `record-cessions.json`
  and `mexican-lands.json` (written by the `history` build when the DB is up:
  which records stand on land taken from Mexico, and how), `trail-distances.json`
  (the `trails` build: each record's miles to the nearest trail in use),
  `frontier.json` (the `frontier` build: each record against the post offices
  open in its year, and the offices with no institution near), plus
  `link-candidates.json` (the `links` build: present-day OpenStreetMap places
  that may be each institution, for the Data Issues review).
- **`tiles`** is [Martin](https://github.com/maplibre/martin): it serves every
  `.pmtiles` file in that volume as vector tiles, the label fonts and the two
  map styles.

Keeping them apart means restarting or rebuilding the server never rebuilds the
tiles, and new layers are just more files in the same volume.

## Running

One command does it all: starts the database, rebuilds the build image,
downloads what's missing, builds, and restarts the tile server and the API so
they serve the new files.

```sh
tiles/rebuild.sh                    # everything
tiles/rebuild.sh data               # only the builds that read the database (after a reseed): history, counties, transport, dioceses, cessions, trails, frontier, links
tiles/rebuild.sh counties transport # any parts by name
```

To serve the tiles from another machine (built here, copied there; Docker or
Podman), see "Deploying the map tiles to a server" in the main README.

The parts can also be run one at a time in the build container (then restart
`tiles` and `nodejs-prod` yourself):

```sh
docker compose run --rm tiles-build          # build them all
docker compose run --rm tiles-build base     # base map only: a few minutes
docker compose run --rm tiles-build history  # boundaries by year only: a minute
docker compose run --rm tiles-build ohm      # streets by year only: a few minutes (fetches the newest planet)
docker compose run --rm tiles-build streets1880  # city streets of 1880: a minute (reads Brown's zip from STREETS1880_DIR, downloads nothing)
docker compose run --rm tiles-build transport  # railroads, canals, steamboat rivers by year: a few minutes (county railroad density too, after counties)
docker compose run --rm tiles-build dioceses   # diocese territories by year: a minute (places records if the DB is up)
docker compose run --rm tiles-build counties   # county lines by year: a minute and a half (places records if the DB is up)
docker compose run --rm tiles-build cessions   # Indian land cessions: seconds (places records if the DB is up)
docker compose run --rm tiles-build links      # present-day places to link institutions to: needs the DB; the first run downloads the states (as detail does)
docker compose run --rm tiles-build trails     # historic trails and roads with their years: a minute (measures records' distances if the DB is up)
docker compose run --rm tiles-build frontier   # the post offices by year, and each record against them: a few minutes (measures if the DB is up)
docker compose run --rm tiles-build terrain    # elevation for the relief: about 2.5 GB of tiles the first time (20–30 minutes), kept for reruns
docker compose run --rm tiles-build detail   # street detail only: reads the database
docker compose up -d --build tiles           # serve them on http://localhost:8092
```

Rebuild the detail after a reseed that adds places (e.g. Alaska's records):
only states not fetched before are downloaded.

Until the first build has run, the server waits and logs a reminder.

| URL | What |
|---|---|
| `/style/almanac-light`, `/style/almanac-dark` | the map styles the client loads (one per site theme) |
| `/base/{z}/{x}/{y}`, `/history/…`, `/counties/…`, `/cessions/…`, `/transport/…`, `/dioceses/…`, `/ohm/…`, `/streets1880/…`, `/detail/…` | vector tiles; each name alone is its TileJSON |
| `/font/Old Standard TT Regular/0-255` | label glyphs (`Regular`, `Italic`, `Bold`) |
| `/catalog`, `/health` | what the server has; liveness |

The client reads the server's address from `tilesUrl` in
`client/src/environments/` (`http://localhost:8092` locally). Environments
with no tile server (`null`) fall back to Carto's public base maps.

## What's in the base map

- **Area:** North America west to the antimeridian, with Hawaii cut out (the
  almanacs never cover it). Alaska is in. Canada, Mexico and the Caribbean
  show as context: their land, cities over 50,000 and borders, but not their
  provinces or states.
- **Zoom:** 0–10. MapLibre overzooms beyond that; the street detail takes over from zoom 10 around recorded places (the client allows zoom 15).
- **Layers:** `land`, `lakes`, `rivers`, `boundaries` (national),
  `state_boundaries` and `state_labels` (US only), `places`, `marine_labels`.
- **Sources:**
  - [Natural Earth](https://www.naturalearthdata.com/) 10m, public domain,
    with its North America supplements for rivers and lakes
  - from zoom 7: OpenStreetMap's
    [simplified land polygons](https://osmdata.openstreetmap.de/data/land-polygons.html)
    (ODbL, © OpenStreetMap contributors) for the coastline
  - from zoom 7: [GeoNames](https://www.geonames.org/) `cities1000`
    (CC BY 4.0) for towns. Modern suburbs are dropped: a plain town under
    100,000 within `SUBURB_KM` (30) of a city of 250,000+ is skipped, so a
    metro area shows its city and county seats, not twentieth-century
    municipalities.

## Street detail around recorded places

`build-detail.sh` reads every recorded coordinate from `mysqldb-prod` (inside
the US only: a few records carry mistyped coordinates), snaps them to a grid of
`CELL` = 0.05° cells (~5 km), grows each by `MARGIN` = 1 cell, and unions them
into one clip area (`make-area.py`). `pick-regions.py` picks the Geofabrik
state extracts that touch it. Each state is downloaded, filtered with osmium to
what the map draws, and deleted, so at most one raw state (~1.3 GB) is on disk;
the filtered states stay in the `tiles-work` volume for the next build
(`REFRESH_OSM=1` fetches fresh data).

What's drawn, from OpenStreetMap (ODbL, © OpenStreetMap contributors):

| Layer | Contents | From zoom |
|---|---|---|
| `roads` | `kind`: major (motorway, trunk, primary) / secondary (secondary, tertiary) / minor (residential and other streets), `name` | 10 / 11 / 12 |
| `rail` | railways (not in tunnels) | 11 |
| `waterways` | rivers and canals; streams | 10; 13 |
| `water` | water areas (river banks, ponds, reservoirs) | 10 |
| `green` | `kind`: park / cemetery, `name` | 12 |

No buildings or points of interest: they are modern and would compete with
the data.

## Boundaries by year

A map given a year (the dashboards' year controls, a record page's year)
draws the states and territories **in force on 1 January of that year**, since
each almanac was compiled at the turn of its year, instead of today's state
lines, borders and state names. All land is then tinted as foreign and the
United States of that day (its states, territories and the District) is laid
over it in paper, so the national border falls where it was: Mexico reaches
the 42nd parallel before 1848, Texas is a republic from 1836 to 1845, Oregon
Country is jointly held until 1846. States are named in italic capitals,
territories and other areas (Texas Republic, Oregon Country, Indian Territory,
unorganized federal territory) in italic lower case, the neighbouring
countries in spaced capitals under their names of the time. A map showing all
years keeps today's lines. The client side is map-vis' `[year]` input.

The neighbours' names and dates are ours, not the Newberry's (in
`history-features.py`): New Spain to 27 September 1821, then Mexico; British
North America to 14 July 1870 (Rupert's Land joined Canada on the 15th), the
Dominion of Canada from 1 July 1867; Russian America to 18 October 1867.
Their land is today's coastline (Natural Earth / OpenStreetMap), tinted; only
the US side of each border is dated.

| Layer | Contents |
|---|---|
| `states` | one outline per version of a state or territory: `name`, `kind` (state / territory / district / other), `from` and `to` (the days it was in force, `yyyymmdd` integers, both inclusive) |
| `state_labels` | one label point per version (the point deepest inside its largest piece), same properties plus `area` (square degrees, for label priority); plus the neighbouring countries (`kind` nation) |

### Provenance

- **Dataset:** *U.S. Historical States and Territories* (Generalized .0001
  deg), the national state-and-territory file of the **Atlas of Historical
  County Boundaries** (AHCB), a project of the Dr. William M. Scholl Center for
  American History and Culture at the Newberry Library, Chicago.
- **Preferred citation** (from the dataset's metadata, for the .0001° file we
  use): Siczewicz, Peter. *U.S. Historical States and Territories (Generalized
  .0001 deg).* Emily Kelley, digital comp. Dataset. *Atlas of Historical County
  Boundaries*, ed. by John H. Long. Chicago: The Newberry Library, 2011.
  Available online from <https://publications.newberry.org/ahcb/>.
- **What it records:** every change to a state's or territory's boundary from
  3 September 1783 to 31 December 2000, each with its start and end date, the
  legal source of the change and a note on it, compiled from the session laws,
  statutes and other primary sources. The build keeps only the name, type and
  dates; the notes and citations stay in the original.
- **File:** `US_AtlasHCB_StateTerr_Gen0001.zip` from the AHCB's
  [United States downloads](https://publications.newberry.org/ahcb/pages/United_States.html)
  (shapefile, WGS 84), generalized to a tolerance of 0.0001° (about 10 m),
  which is plenty at the zooms these lines are drawn. Downloaded by the build
  on first run (override with `AHCB_URL`) and cached in `tiles-work`; first
  fetched 29 October 2026.
- **Changes made here:** Hawaii is dropped; the fields are reduced and renamed
  as above; label points are computed; tippecanoe simplifies the outlines per
  zoom (shared borders identically).
- **Licence:** the download ships under
  [Creative Commons BY-NC-SA 2.5](https://creativecommons.org/licenses/by-nc-sa/2.5/)
  (attribution, non-commercial, share-alike), so `history.pmtiles` carries the
  same terms. The maps credit it in their (i) line whenever these layers show.
  (A 2019 donation of the AHCB shapefiles to the Library of Congress is reported
  to have released them as CC0; we have not found that release at a primary
  source, so we follow the licence in the file.)

## Streets by year

At street zoom, a map given a year also draws the streets and railways that
existed on 1 January of that year, in ink, wherever OpenHistoricalMap has
mapped them; today's streets fade to a ghost underneath and their names are
hidden (streets were renamed, so today's names would contradict the
historical ones). Where nobody has mapped a city's past yet, only the faded
modern plan shows: the map does not guess.

| Layer | Contents | From zoom |
|---|---|---|
| `roads` | `kind`: major (motorway, trunk, primary) / secondary (secondary, tertiary) / minor (residential and other streets) / alley (service), `name` as of that version, `from`, `to` | 10 / 11 / 12 / 14 |
| `rail` | `kind`: rail / tram (horsecars and streetcars included), `from`, `to` | 11 |

### Provenance

- **Dataset:** [OpenHistoricalMap](https://www.openhistoricalmap.org/) (OHM),
  a volunteer-built, OpenStreetMap-style database of places through time, in
  which each street (and each renaming or rebuilding of it) is a way carrying
  `start_date` and `end_date` tags.
- **File:** the newest daily planet snapshot,
  `planet/planet-YYMMDD_HHMM.osm.pbf` (~1.3 GB), listed in the
  [planet bucket](https://planet.openhistoricalmap.org/) and fetched through its
  CDN. The snapshot used is named in the tiles' TileJSON description (`/ohm`);
  the first build used `planet-261029_0000`, taken 29 October 2026. Each build
  takes the newest snapshot, so rebuild to pick up new mapping.
- **Changes made here:** cut to the US (`OHM_BBOX`, Hawaii below it), kept
  only `highway` and `railway` ways, reduced to a road or rail kind, the name
  and the dates. Dates are read leniently (`1850`, `1850-05`, `1850-05-12`,
  `~1850`, `1850s`): a start counts from the first day it can mean, an end to
  the last. **Undated ways are left out**, since they can't be placed in time.
- **Coverage** is uneven and is the volunteers', not ours: in October 2026,
  sampled tiles had hundreds of streets in use in 1880 in lower Manhattan and
  Cincinnati, and a few dozen in central Boston, Chicago, St. Louis and New
  Orleans. Errors and gaps should be fixed in OpenHistoricalMap itself, then
  rebuilt.
- **Licence:** OHM data is dedicated to the public domain under
  [CC0](https://www.openhistoricalmap.org/copyright), apart from the few
  features carrying their own `license=*` tag; OHM asks for credit as a
  courtesy, which the maps give in their (i) line whenever these layers show.

## City streets of 1880

On every map, with a year or without, 40 cities show their street plan as it
stood in 1880, drawn faintly (alleys thinner, from zoom 13), with street
names from zoom 14. On a dated map OpenHistoricalMap's streets of the year
lie over it in ink where they exist. The plan is **not dated**: it is the
city of 1880 standing in for every year, the project's choice, so a map of
1840 shows streets that were not yet laid out. A map that has drawn any of
it says so underneath ("City streets are drawn as they stood in 1880,
whatever year the map shows": `streetsOf1880` in map-vis), and the credits
say "Streets as of 1880". It is context for finding a church's block, not
evidence of what stood there in the almanac's year.

| Layer | Contents | From zoom |
|---|---|---|
| `roads` | `name` (as the file gives it, e.g. "Hyde Park Ave"), `kind`: street / alley | 10 / 13 |

### Provenance

- **Dataset:** the 1880 street segments of the
  [Urban Transition Historical GIS Project](https://s4.ad.brown.edu/Projects/UTP2/39cities.htm),
  Brown University: present-day Census TIGER street files edited by hand
  against ward maps, Sanborn maps and city directories to the streets of 1880.
- **File:** `street1880.zip` ("Street segments" on the 1880 downloads page;
  26 MB, dated November 2017): one shapefile, `street1880.shp`, of 163,005
  segments in Web Mercator, each with `Street` (the whole name in capitals),
  `Type` (ST, AVE, ALY…), `city`, segment ids and about 150 census measures of
  the people living on it. The cities, as the file names them: Albany,
  Allegheny, Atlanta, Baltimore, Boston, Brooklyn, Buffalo, Charleston,
  Chicago, Cincinnati, Cleveland, Columbus, Denver, Detroit, Hartford,
  Indianapolis, Jersey City, Kansas City, Louisville, Memphis, Milwaukee,
  Minneapolis, Mobile, NYC (Bronx), NYC (Manhattan), Nashville, New Haven,
  New Orleans, Newark, Oakland, Omaha, Philadelphia, Pittsburgh, Providence,
  Richmond, Rochester, San Francisco, St. Louis, St. Paul, Washington.
- **Cite:** John R. Logan, Jason Jindrich, Hyoungjin Shin and Weiwei Zhang,
  "Mapping America in 1880: The Urban Transition Historical GIS Project",
  *Historical Methods* 44(1): 49–60 (2011).
- **Terms:** not openly licensed. Brown's download pages require agreement
  that "Data must not be redistributed without authorization". The project
  asked for, and on 8 December 2026 received, Brown's written permission to
  serve the street grid as map tiles (the email is with the project's
  developers), having promised: non-commercial scholarly use only; credit on
  the site with a link back, and the citation above; and not to pass on the
  underlying data or offer it for download.
- **Changes made here:** only `Street`, `Type` and `city` are read. The lines
  are brought to longitude and latitude; each street's block-by-block
  segments in a city are joined into lines (163,005 segments → about 29,000
  lines); names in capitals are put in mixed case ("E 14TH ST NW" → "E 14th
  St NW"); `Type` becomes street or alley. The census measures, the segment
  ids and the city never reach the tiles (5.6 MB).

### Keeping the data out of the repository

This repository is public, so **neither Brown's file nor anything built from
it is ever committed**, and neither goes into a Docker image:

- The zip lives wherever the person who downloaded it keeps it, outside the
  checkout. `STREETS1880_DIR` (in the shell or in `.env`) names that folder;
  `docker-compose.yml` mounts it read-only into the build at
  `/src/streets1880`. Unset, the folder is `tiles/streets1880/`, which
  `.gitignore` and `tiles/.dockerignore` both exclude.
- The build reads the zip in place (GDAL's `/vsizip`), so nothing is
  unpacked; Brown's other downloads (buildings, districts, the census
  microdata) can sit in the same folder and are not opened. Its two working
  files go in the `tiles-work` volume and are deleted when it finishes.
- The result, `streets1880.pmtiles`, is written to the `tiles-data` volume
  like every other tile set, and reaches a server with the rest of that
  volume (the repository README, "Deploying the map tiles to a server"). The
  server never needs the zip.
- `.gitignore` also lists `streets1880.pmtiles` by name, in case a copy is
  ever left in the checkout.

### Building

```sh
STREETS1880_DIR=~/Downloads/brown-utp tiles/rebuild.sh streets1880
```

A minute. The log lists each city, its segments and the field its street
names came from. With no shapefile of lines in the folder the build says so
and leaves any existing `streets1880.pmtiles` alone, so a full
`tiles/rebuild.sh` on a machine without the zip is harmless. A file laid out
differently (another year's grid, say) is read too: names from the usual
TIGER fields, the city from the file's name; add an unfamiliar name field to
`WHOLE` in `streets1880-features.py` and `WANTED` in `build-streets1880.sh`.

## Railroads, canals and steamboat rivers by year

A map given a year also draws the transport network of that year: railroads
as an ink line (with paper ties from zoom 7, the engraved railway symbol),
canals in water blue, and rivers steamboats ran on as a dotted blue line. They
stop at zoom 12: the lines were digitised from small-scale maps and would sit
off the real streets closer in, where OpenHistoricalMap's rail takes over.

| Layer | Contents |
|---|---|
| `transport` | `kind` (rail / canal / steamboat), `name` (the railroad company, canal or river), `from`, `to` (`yyyymmdd`, as `history.pmtiles`) |

The same build also measures, for every almanac record with a location, the
straight-line miles to the nearest railroad in operation on 1 January of its
year and to the nearest canal or steamboat river in use
(`transport-distances.py`, in USA Contiguous Albers, Atack's own projection),
into `transport-distances.json` beside the tiles
(`{"records": {"<almanacRecordID>": [railMiles, waterMiles]}}`, `null` when
none lay within 500 miles). The API mounts the volume read-only and serves the
figures as `GET /api/stats/railroads` for the Rails and Rivers dashboard; it
answers 404 where the file hasn't been built. The distances need the database
(it reads `mysqldb-prod`, like the street detail), so rebuild `transport`
after a reseed.

### Provenance

- **Datasets:** Jeremy Atack's historical transportation GIS databases,
  Vanderbilt University
  ([downloads](https://my.vanderbilt.edu/jeremyatack/data-downloads/)):
  - *Historical Geographic Information Systems (GIS) database of U.S.
    Railroads, 1826–1911* (May 2016; revised 31 October 2023, re-dating and
    relocating the transcontinental railroads),
    `RR1826-1911Modified103123.zip`
  - *Historical GIS database of Nineteenth Century U.S. Canals* (March 2017),
    `19thC_Canals_March2017.zip`
  - *Historical GIS database of Steamboat-Navigated Rivers* (2015),
    `SteamboatNavigatedRiverContigUSAprojection.zip`
  - method: Atack, "Creating Historical Transportation Shapefiles of
    Navigable Rivers, Canals and Railroads for the United States Before World
    War I" (on the same page).
- **Dates:** a railroad segment carries the year it was in operation by
  (`InOpBy`), taken from dated railroad maps, so dates come in survey steps
  (1830, 1835, 1840, 1845, 1850, 1852 … 1861, 1863, 1868, 1872 …) and a line
  appears at the first survey that shows it, which can be a few years after it
  opened. Railroads never close in the data. Canals carry the years they
  opened and closed, rivers the years steamboats ran on them (2100 = still in
  use). A year counts from 1 January; a closing year to the end of the year
  before.
- **Changes made here:** reprojected from USA Contiguous Albers to WGS 84;
  reduced to kind, name and dates; simplified per zoom by tippecanoe.
- **Licence:** none is stated. The files are offered for free download with a
  suggested citation, which the maps' credit line and this README give. Atack
  asks to be told of corrections.

## Counties by year

A map given a year draws that day's county lines (thin dotted, under the
state lines) and very light county names, both from zoom 6. A map with no
year (a record's "All years") draws them as of 1870, the latest almanac year,
since the atlas has no counties for today.

| Layer | Contents |
|---|---|
| `counties` | one version of a county: `id` (the atlas's, e.g. `ars_desha`), `name` ("Desha"), `state`, `kind` (County, Parish …), `from`, `to` (`yyyymmdd`) |
| `county_labels` | one point inside each, with the same properties and `area` |

- **Source:** *U.S. Historical Counties* (Generalized .001 deg), Atlas of
  Historical County Boundaries, Dr. William M. Scholl Center for American
  History and Culture, The Newberry Library, ed. John H. Long (2011), from
  [publications.newberry.org/ahcb](https://publications.newberry.org/ahcb/).
  Licence: [CC BY-NC-SA 2.5](https://creativecommons.org/licenses/by-nc-sa/2.5/),
  as the states.
- **Changes made here:**
  - kept only the versions in force between 1830 and 1875
  - names set in title case
  - a few self-crossing outlines repaired
  - Hawaii dropped
- **The download:** the zip's directory points to the wrong offsets (by 12,104
  bytes), so unzip, Python's zipfile and GDAL all refuse it. `unzip-lenient.py`
  finds each file by its own header and checks every checksum.
- **Records:** with the database up, every record with a place is put in its
  county of that year (`record-counties.py` → `record-counties.json`:
  `{"records": {"<almanacRecordID>": ["<county id>", "<name>", "<state>"]}}`).
  The API compares it with the county the almanac gave (Data Issues, "In
  another county"). This is also the key for joining county statistics such
  as the census.

## Indian land cessions

A map that asks for them (map-vis `[cessions]`, the Missions and Ceded Lands
dashboard) draws Royce's cessions for its year: land still held by a nation on
1 January (a cession signed later) in ochre, land ceded in the ten years
before in sepia, and every cession's bounds as a faint line. Without a year,
only the bounds. An invisible `cession-hit` fill over every cession is
what the pointer hovers: map-vis shows the cessions under it (nations, treaty
date, and what that meant in the map's year), and a click pins them with links
to the treaty and Royce's schedule.

| Layer | Contents |
|---|---|
| `cessions` | one cession area: `cession` (Royce's number), `ceded` (the first treaty's signing date, `yyyymmdd`), `dates` (all), `tribes` (as Royce's schedule names them), `present` (present-day tribes), `treaty` (Kappler's text, or the act or order), `schedule` (Royce's entry) |

- **Source:** *Tribal Lands Ceded to the United States*, U.S. Forest Service,
  Office of Tribal Relations
  ([data.gov](https://catalog.data.gov/dataset/tribal-lands-ceded-to-the-united-states-feature-layer)),
  licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It is
  digitised from the 67 maps of Charles C. Royce, *Indian Land Cessions in
  the United States*, 18th Annual Report of the Bureau of American Ethnology
  (1899), which is public domain. Present-day tribal names come from the
  National NAGPRA Program.
- **Caveats, from the Forest Service:**
  - for information only: not to be used to decide title, ownership, legal
    descriptions or boundaries
  - the revisions have not been reviewed or approved by the National NAGPRA
    Program
  - seven cessions have no mapped area yet
  - errors should be reported to the Office of Tribal Relations

  The dashboard says so too.
- **Changes made here:** self-crossing outlines repaired; fields renamed; the
  first treaty date kept as `ceded`.
- **Records:** with the database up, every record with a place is put in the
  cession(s) it lies in (`record-cessions.py` → `record-cessions.json`:
  `{"cessions": {…}, "records": {"<almanacRecordID>": ["<number>", …]}}`).
  Royce's areas overlap where land was ceded more than once or by more than one
  nation, so a record can lie in several.

## Diocese territories by year

A map that asks for them (map-vis `[dioceses]`) draws the dioceses as they
stood on 1 January of its year: dashed lines and italic names in the diocese
ink, and a pale fill for a diocese it picks out (`[dioceseFocus]`). They are
hidden on every other map.

| Layer | Contents |
|---|---|
| `dioceses` | a diocese's territory for a stretch of years: `id` (the app's diocese id, e.g. `bal.md`), `name` (as the timeline gives it that year), `from`, `to` (`yyyymmdd`) |
| `diocese_labels` | one point inside each, with the same properties and `area` |

How they are made (`build-dioceses.sh`, `dioceses-features.py`):

- **Source:** `dioceses/DioceseEachYear.zip`, territories drawn at Boston
  College for the Catholic Almanacs project, one shape per diocese per year it
  changed. A work in progress: fuller in the east, and drawn for some years.
- **Ids:** `dioceses/names.csv` ties each shape (by its `GlobalID`) to a
  diocese id from the app's timeline (`server/data/dioceses-by-year.csv`), with
  the year it takes effect and how it was matched: the timeline's name, a close
  spelling, by hand (with the reason: review these), unmatched, or left out for
  a placeholder year (1800, 1900, 2000 …). Edit it by hand; after a new export,
  rerun `dioceses/match-names.py <shapes.geojson> server/data/dioceses-by-year.csv tiles/dioceses`
  and compare. It also writes `dioceses/labels.csv`, every diocese's name in
  every year, with the timeline's compact `VA…` vicariates spelt out.
- **Dates:** a shape holds from its year until the diocese's next shape; the
  last one while the diocese is in the timeline.
- **Overlaps:** the shapes were drawn as dioceses were founded, without always
  redrawing the dioceses they came from, so in any year a newer territory is
  cut out of the older ones it overlaps. That takes the overlap from up to 77%
  of the drawn area to under 0.1%. Where a parent was redrawn after a child
  was founded, the parent's newer shape wins, which is wrong; the record check
  below finds these.
- **Record check:** with the database up, every almanac record with a place is
  put in the territory of its year (`diocese-territories.py`), into
  `diocese-territories.json` (`{"records": {"<almanacRecordID>": "<diocese id>"}}`).
  The API compares it with the diocese each record was listed under
  (`GET /api/stats/diocese-check`, shown on the Diocese by Diocese dashboard).
  98–100% agree in most years; the disagreements point at territories to
  correct.

## The styles

`styles/almanac-light.json` and `almanac-dark.json` are generated by
`make-styles.py`: one layer list, two palettes, following the site's design
(white paper, ink linework, italic Old Standard TT names, no colour of its
own). Edit the script, not the JSON, then:

```sh
python3 tiles/make-styles.py && docker compose up -d --build tiles
```

What a layer does on a map set to a year is in its
`metadata["almanac:dated"]`: `"show"` (a dated layer: hidden until a year is
set, then filtered to that day; its filter must start
`["all", <from test>, <to test>, …]`), `"hide"` (today's borders, state names
and street names), an opacity to fade to (today's streets and rail), or
`"dioceses"` (dated like `"show"`, but drawn only when the map asks for them),
`"cessions"` (drawn only when the map asks; `metadata["almanac:cession"]` says
which part: `held`, `recent`, `lines` or `hit`),
`county-focus` (a `"latest"` layer shading the county a map picks, map-vis
`[countyFocus]`), `diocese-hit` (an invisible fill for diocese tooltips),
or `"latest"` (dated like `"show"`, but with no year drawn as of the latest
almanac year rather than hidden: the counties).
The client's map-vis applies whatever the style says, so new dated layers need
no client change.

Labels use Old Standard TT (OFL), the site's display face; Martin serves the
glyphs straight from the TTFs. Libre Franklin isn't used on the map because it
is only published as a variable font.

## Files

```
tiles/
  Dockerfile        builder target (tippecanoe + gdal + the script) and server target (Martin + fonts + styles)
  build.sh          the build job's entry point: base | detail | history | ohm | streets1880 | transport | dioceses | counties | cessions | all
  build-tiles.sh    Natural Earth / OSM / GeoNames → clip (ogr2ogr) → jq → tippecanoe → base.pmtiles
  build-detail.sh   recorded places → area → Geofabrik states → osmium → jq → tippecanoe → detail.pmtiles
  build-history.sh  Newberry AHCB states and territories → ogr2ogr → history-features.py → tippecanoe → history.pmtiles
  history-features.py  dated outlines + label points (and the neighbours' names), Hawaii dropped
  build-ohm.sh      newest OpenHistoricalMap planet → osmium (US, streets, rail) → ohm-features.py → tippecanoe → ohm.pmtiles
  ohm-features.py   OHM dates → from/to days; road and rail kinds; undated ways dropped
  build-streets1880.sh  Brown's street1880.zip (supplied by hand via STREETS1880_DIR, never committed) → ogr2ogr → streets1880-features.py → tippecanoe → streets1880.pmtiles
  streets1880-features.py  joins each street's segments; keeps only its name and street/alley
  build-transport.sh  Atack railroads, canals, steamboat rivers → ogr2ogr (dates as from/to) → tippecanoe → transport.pmtiles
  transport-distances.py  each record's miles to the railroads and waterways of its year → transport-distances.json
  build-counties.sh  Newberry AHCB counties → unzip-lenient.py → ogr2ogr (1830–75) → counties-features.py → tippecanoe → counties.pmtiles
  counties-features.py  dated county outlines + label points; record-counties.py places each record in its county of that year
  build-cessions.sh  Forest Service land cessions (GeoJSON) → cessions-features.py → tippecanoe → cessions.pmtiles; record-cessions.py places records
  unzip-lenient.py  extracts a zip whose directory offsets are wrong (the counties download), checking every CRC
  build-dioceses.sh  Boston College diocese shapes + dioceses/names.csv → dioceses-features.py → tippecanoe → dioceses.pmtiles
  dioceses-features.py  dated territories: shapes by diocese id, newer cut out of older, named per year
  diocese-territories.py  each record's diocese territory of its year → diocese-territories.json
  dioceses/         the shapes (DioceseEachYear.zip), names.csv and labels.csv, and match-names.py that writes them
  make-area.py      grid cells of recorded places → one clip polygon
  pick-regions.py   the Geofabrik state extracts that touch that polygon
  entrypoint.sh     fills TILES_PUBLIC_URL into the styles, waits for tiles, starts Martin on /data/*.pmtiles
  make-styles.py    writes styles/almanac-{light,dark}.json
  styles/
```

Server environment: `TILES_PUBLIC_URL` (where browsers reach it; written into
the styles), `ROUTE_PREFIX` (when a proxy passes a path prefix through),
`CACHE_SIZE_MB` (default 128).
