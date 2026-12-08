#!/usr/bin/env bash
# Builds the city streets of 1880 (one PMTiles file, zooms 10–15): the street
# grids of the Urban Transition Historical GIS Project at Brown University
# ("Mapping America in 1880", 39 cities), drawn faintly on every map, with a
# year or without, under OpenHistoricalMap's dated streets where it has them.
# The grids are the streets of 1880, later than any almanac in the database,
# standing in for every year: a map of 1840 shows streets not yet laid out,
# which a line under the map and its credits say.
#
# THE SOURCE FILES ARE NOT DOWNLOADED HERE AND MUST NEVER BE COMMITTED, and
# neither may the tiles built from them (the repository is public). Brown's
# download pages ask for an email address and agreement to their terms ("Data
# must not be redistributed without authorization"); the project has their
# written permission (8 December 2026) to serve the grids as map tiles, for
# non-commercial scholarly use, with the citation below, and without offering
# the data itself for download. So a person downloads `street1880.zip` (the
# "Street segments" shapefile: all the cities in one file) and either puts it
# in tiles/streets1880/ on the host, which git and the Docker images ignore,
# or sets STREETS1880_DIR to the folder it is in; docker-compose mounts that
# folder read-only at /src/streets1880. The zip is read in place. Only the
# street lines, their names and whether each is an alley go into the tiles:
# no census measures, no segment ids, no people.
#
# Cite: John R. Logan, Jason Jindrich, Hyoungjin Shin and Weiwei Zhang,
# "Mapping America in 1880: The Urban Transition Historical GIS Project",
# Historical Methods 44(1): 49–60 (2011).
#
# With no files there the build says so and leaves the tiles as they are.
#
# Usage: build-streets1880.sh <out.pmtiles> [work-dir]
# Needs: unzip, gdal (ogrinfo, ogr2ogr), python3 + shapely, tippecanoe.
# STREETS1880_SRC  the folder with the files inside the container (default /src/streets1880)
# STREETS1880_SRS  a coordinate system for shapefiles that come without one
#                  (e.g. EPSG:4269); by default such a file stops the build
set -euo pipefail

OUT=${1:?usage: build-streets1880.sh <out.pmtiles> [work-dir]}
WORK=${2:-$(mktemp -d)}
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${STREETS1880_SRC:-/src/streets1880}

D="$WORK/streets1880"
mkdir -p "$D"

# every shapefile there, loose or inside a zip. Zips are read in place
# (GDAL's /vsizip), so nothing is unpacked: Brown's other downloads (buildings,
# districts, the census microdata) can sit in the same folder untouched.
list_shapefiles() {
  find "$SRC" -type f -iname '*.shp' 2>/dev/null || true
  { find "$SRC" -type f -iname '*.zip' 2>/dev/null || true; } | while read -r z; do
    { unzip -Z1 "$z" 2>/dev/null || true; } | { grep -i '\.shp$' || true; } | while read -r inner; do
      echo "/vsizip/$z/$inner"
    done
  done
}
list_shapefiles | sort > "$D/shapefiles.txt"
if [ ! -s "$D/shapefiles.txt" ]; then
  echo "[streets1880] no shapefiles in $SRC: nothing built." >&2
  echo "[streets1880] Put Brown's street1880.zip in tiles/streets1880/ (or point STREETS1880_DIR at its folder): see tiles/README.md, \"City streets of 1880\"." >&2
  exit 0
fi

# the fields a street's name, kind and city can be in: only these are read
# (the street file carries 150 census measures a segment, none of them wanted)
WANTED=" fullname full_name street st_name stname streetname street_nam str_name strname name fedirp fename fetype fedirs predir pretype type sufdir prefix suftype suffix city "

: > "$D/lines.geojsonl"
: > "$D/files.tsv"
while read -r shp; do
  info=$(ogrinfo -ro -so -al "$shp" 2>/dev/null || true)
  geom=$(printf '%s\n' "$info" | sed -n 's/^Geometry: //p' | head -1)
  shown=${shp#/vsizip/}; shown=${shown#"$SRC"/}
  case "$geom" in
    *Line*) ;;
    *) echo "[streets1880] skipped (${geom:-unreadable}, not lines): $shown" >&2; continue ;;
  esac
  srs=()
  if ! printf '%s\n' "$info" | grep -q -E 'PROJCRS|GEOGCRS|PROJCS|GEOGCS'; then
    if [ -z "${STREETS1880_SRS:-}" ]; then
      echo "[streets1880] $shown has no coordinate system (.prj). Set STREETS1880_SRS (e.g. EPSG:4269) and run again." >&2
      exit 1
    fi
    srs=(-s_srs "$STREETS1880_SRS")
  fi
  fields=$(printf '%s\n' "$info" | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\): \(String\|Integer\|Integer64\|Real\|Date\).*/\1/p')
  select=""
  for f in $fields; do
    low=$(printf '%s' "$f" | tr 'A-Z' 'a-z')
    if [[ "$WANTED" == *" $low "* ]]; then select="${select:+$select,}$f"; fi
  done
  # the city, for a file that has no city field: the file's own name
  city=$(basename "$shp" | sed 's/\.[Ss][Hh][Pp]$//')
  printf '%s\t%s\t%s\n' "$city" "$shown" "$(printf '%s\n' $fields | paste -sd, -)" >> "$D/files.tsv"
  echo "[streets1880] reading $shown (${select:-no name fields})" >&2
  ogr2ogr -f GeoJSONSeq /vsistdout/ -t_srs EPSG:4326 "${srs[@]}" -select "$select" -lco RS=NO "$shp" 2>/dev/null \
    | python3 -c "
import json, sys
city = sys.argv[1]
for line in sys.stdin:
    line = line.strip()
    if line:
        f = json.loads(line); f['file'] = city; print(json.dumps(f))
" "$city" >> "$D/lines.geojsonl"
done < "$D/shapefiles.txt"
rm "$D/shapefiles.txt"

if [ ! -s "$D/lines.geojsonl" ]; then
  echo "[streets1880] the files in $SRC hold no street lines: nothing built." >&2
  exit 0
fi

python3 "$HERE/streets1880-features.py" "$D/files.tsv" < "$D/lines.geojsonl" > "$D/features.geojsonl"
rm "$D/lines.geojsonl" "$D/files.tsv"

echo "[streets1880] $(wc -l < "$D/features.geojsonl") street lines → $OUT (z10–15)"
mkdir -p "$(dirname "$OUT")"
tippecanoe \
  --force --output="$OUT.tmp.pmtiles" \
  --name="Catholic Almanacs city streets of 1880" \
  --description="Street grids of 1880, Urban Transition Historical GIS Project, Brown University (Logan, Jindrich, Shin and Zhang 2011); used with permission; zoom 10-15" \
  --attribution="Urban Transition Historical GIS Project, Brown University" \
  --layer=roads \
  --minimum-zoom=10 --maximum-zoom=15 \
  --read-parallel \
  --drop-densest-as-needed \
  --quiet \
  "$D/features.geojsonl"
mv "$OUT.tmp.pmtiles" "$OUT"
rm "$D/features.geojsonl"
echo "[streets1880] wrote $OUT ($(du -h "$OUT" | cut -f1))"
