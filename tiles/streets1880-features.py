#!/usr/bin/env python3
"""Turns the 1880 street grids into tile features (build-streets1880.sh).

Reads GeoJSON line features, one per line, already in longitude and
latitude, each with a top-level "file" (the shapefile it came from). Writes
one feature per run of street: the block-by-block segments of one name in
one city are joined end to end, so a street is a line a label can follow
rather than fifty pieces. Each carries only `name` (when the file names it)
and `kind` (street or alley): the census measures, segment ids and every
other field stay behind, since the tiles are public and the data is not
ours to hand on.

Brown's street file (street1880.shp) has `Street` (the whole name, in
capitals, type included: "HYDE PARK AVE"), `Type` ("AVE", "ALY"…) and `city`.
For other files the name is read from the first of these it has (any case):
a whole-name field (WHOLE) or TIGER's parts (PARTS). Which field each city's
names came from is printed, so a file that names its streets some other way
shows up as "(no name field)": add its field to WHOLE here and to WANTED in
build-streets1880.sh.

Usage: streets1880-features.py <files.tsv> < lines.geojsonl > features.geojsonl
  files.tsv: file, path and its field names (tab-separated), for the report.
"""
import json
import sys
from collections import defaultdict

from shapely.geometry import shape, mapping
from shapely.ops import linemerge, unary_union

WHOLE = ["fullname", "full_name", "street", "st_name", "stname", "streetname", "street_nam",
         "str_name", "strname", "name"]
PARTS = [["fedirp", "fename", "fetype", "fedirs"],
         ["predir", "pretype", "name", "type", "sufdir"],
         ["prefix", "name", "suftype", "suffix"]]
# the lower 48, generously: a grid outside it was read in the wrong coordinate system
BOX = (-125.5, 24.0, -66.0, 49.8)


COMPASS = {"N", "S", "E", "W", "NE", "NW", "SE", "SW"}
ALLEYS = {"aly", "al", "alley", "alleys"}


def tidy(value):
    text = " ".join(str(value or "").split())
    if text.lower() in ("", "none", "null", "unnamed", "no name", "0"):
        return ""
    if not text.isupper():
        return text
    # names typed in capitals read as shouting on a map: "HYDE PARK AVE" →
    # "Hyde Park Ave", "E 14TH ST NW" → "E 14th St NW"
    words = []
    for w in text.split(" "):
        words.append(w if w in COMPASS else w.lower() if w[0].isdigit() else w.capitalize())
    return " ".join(words)


def name_of(props):
    """(name, the field or fields it came from)"""
    low = {k.lower(): v for k, v in props.items()}
    for field in WHOLE:
        # "name" alone is the whole name only when the file has no TIGER parts
        if field == "name" and any(p in low for p in ("fename", "pretype", "suftype")):
            continue
        if field in low:
            return tidy(low[field]), field
    for parts in PARTS:
        if parts[1] in low:
            return tidy(" ".join(str(low.get(p) or "") for p in parts)), "+".join(p for p in parts if p in low)
    return "", ""


by_street = defaultdict(list)          # (city, name, kind) → [geometry]
used = defaultdict(lambda: defaultdict(int))   # city → field → segments
bounds = {}
read = bad = 0
for line in sys.stdin:
    f = json.loads(line)
    g = f.get("geometry")
    if not g or g["type"] not in ("LineString", "MultiLineString"):
        bad += 1
        continue
    geom = shape(g)
    if geom.is_empty:
        bad += 1
        continue
    props = f.get("properties") or {}
    low = {k.lower(): v for k, v in props.items()}
    city = str(low.get("city") or f.get("file") or "")
    name, field = name_of(props)
    kind = "alley" if str(low.get("type") or "").strip().lower() in ALLEYS else "street"
    used[city][field or "(no name field)"] += 1
    by_street[(city, name, kind)].append(geom)
    w, s, e, n = geom.bounds
    b = bounds.get(city)
    bounds[city] = (w, s, e, n) if b is None else (min(b[0], w), min(b[1], s), max(b[2], e), max(b[3], n))
    read += 1

fields = {}
try:
    for row in open(sys.argv[1], encoding="utf-8"):
        city, path, names = (row.rstrip("\n").split("\t") + ["", ""])[:3]
        fields.setdefault(city, []).append((path, names))
except (IndexError, OSError):
    pass

wrong = [c for c, (w, s, e, n) in bounds.items() if w < BOX[0] or s < BOX[1] or e > BOX[2] or n > BOX[3]]
if wrong:
    for c in wrong:
        print(f"[streets1880] {c}: lies outside the United States at {tuple(round(x, 3) for x in bounds[c])};"
              " its coordinate system was read wrongly (see STREETS1880_SRS)", file=sys.stderr)
    sys.exit(1)

written = 0
for (city, name, kind), geoms in sorted(by_street.items()):
    merged = linemerge(unary_union(geoms)) if len(geoms) > 1 else geoms[0]
    parts = list(merged.geoms) if hasattr(merged, "geoms") else [merged]
    props = {"kind": kind}
    if name:
        props["name"] = name
    tippecanoe = {"minzoom": 13 if kind == "alley" else 11}
    for part in parts:
        geometry = mapping(part)
        geometry["coordinates"] = [[round(x, 6), round(y, 6)] for x, y, *_ in geometry["coordinates"]]
        print(json.dumps({"type": "Feature", "properties": props, "geometry": geometry,
                          "tippecanoe": tippecanoe}, ensure_ascii=False))
        written += 1

for city in sorted(bounds):
    named = sum(n for f, n in used[city].items() if f != "(no name field)")
    total = sum(used[city].values())
    how = ", ".join(f"{f} ({n})" for f, n in sorted(used[city].items(), key=lambda x: -x[1]))
    print(f"[streets1880] {city}: {total} segments, names from {how}", file=sys.stderr)
    if named == 0:
        for paths in fields.values():
            for path, names in paths:
                print(f"[streets1880]   {path} has the fields: {names or '(none read)'}", file=sys.stderr)
print(f"[streets1880] {read} segments in {len(bounds)} cities joined into {written} street lines"
      + (f" ({bad} without line geometry left out)" if bad else ""), file=sys.stderr)
