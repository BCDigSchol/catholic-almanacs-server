#!/usr/bin/env bash
# Entry point of the tile build job: builds the base map, the street detail,
# the historical boundaries and counties, streets (dated, and of 1880), transport, diocese
# territories, Indian land cessions, present-day places to link to, the terrain
# and the historic trails, or all of them (the default), into /data.
# Downloads are kept in /work.
#
#   docker compose run --rm tiles-build            # all of them
#   docker compose run --rm tiles-build base       # North American base map (minutes)
#   docker compose run --rm tiles-build detail     # streets around recorded places (longer: downloads the states with records once)
#   docker compose run --rm tiles-build history    # state and territory lines by date (a minute)
#   docker compose run --rm tiles-build ohm        # OpenHistoricalMap streets by date (a few minutes)
#   docker compose run --rm tiles-build transport  # railroads, canals, steamboat rivers by year (a few minutes)
#   docker compose run --rm tiles-build dioceses   # diocese territories by year (a minute; checks records if the DB is up)
#   docker compose run --rm tiles-build counties   # county lines by year (a few minutes; places records if the DB is up)
#   docker compose run --rm tiles-build cessions   # Indian land cessions with their dates (a minute; places records if the DB is up)
#   docker compose run --rm tiles-build links      # present-day places to link records to, from OpenStreetMap (needs the DB; ~10 minutes the first time)
#   docker compose run --rm tiles-build terrain    # elevation for hillshading (about 1 GB of tiles the first time; 10-20 minutes)
#   docker compose run --rm tiles-build trails     # the historic trails and roads with their years in use (a minute)
#   docker compose run --rm tiles-build frontier   # the post offices by year, and each record against them (a few minutes; needs the DB for the measures)
#   docker compose run --rm tiles-build streets1880 # city streets of 1880 from Brown's street1880.zip, where STREETS1880_DIR (or tiles/streets1880/) has it (a minute)
#   docker compose run --rm tiles-build data       # every build that reads the database, in order: after a reseed
#
# tiles/rebuild.sh (on the host) wraps this: starts the database, rebuilds this
# image, runs the builds, and restarts the tile server and the API.
set -euo pipefail

what=${1:-all}
case "$what" in
  base)   bash /tiles/build-tiles.sh /data/base.pmtiles /work ;;
  detail) bash /tiles/build-detail.sh /data/detail.pmtiles /work ;;
  history) bash /tiles/build-history.sh /data/history.pmtiles /work ;;
  ohm)    bash /tiles/build-ohm.sh /data/ohm.pmtiles /work ;;
  transport) bash /tiles/build-transport.sh /data/transport.pmtiles /work ;;
  dioceses) bash /tiles/build-dioceses.sh /data/dioceses.pmtiles /work ;;
  counties) bash /tiles/build-counties.sh /data/counties.pmtiles /work ;;
  cessions) bash /tiles/build-cessions.sh /data/cessions.pmtiles /work ;;
  links)  bash /tiles/build-links.sh /data/link-candidates.json /work ;;
  terrain) bash /tiles/build-terrain.sh /data/terrain.pmtiles /work ;;
  trails) bash /tiles/build-trails.sh /data/trails.pmtiles /work ;;
  frontier) bash /tiles/build-frontier.sh /data/postoffices.pmtiles /work ;;
  streets1880) bash /tiles/build-streets1880.sh /data/streets1880.pmtiles /work ;;
  # the builds that read the database, in order (counties before transport
  # and frontier, which use its outlines): rerun these after a reseed
  data)   bash /tiles/build-history.sh /data/history.pmtiles /work
          bash /tiles/build-counties.sh /data/counties.pmtiles /work
          bash /tiles/build-transport.sh /data/transport.pmtiles /work
          bash /tiles/build-dioceses.sh /data/dioceses.pmtiles /work
          bash /tiles/build-cessions.sh /data/cessions.pmtiles /work
          bash /tiles/build-trails.sh /data/trails.pmtiles /work
          bash /tiles/build-frontier.sh /data/postoffices.pmtiles /work
          bash /tiles/build-links.sh /data/link-candidates.json /work ;;
  all)    bash /tiles/build-tiles.sh /data/base.pmtiles /work
          bash /tiles/build-history.sh /data/history.pmtiles /work
          bash /tiles/build-ohm.sh /data/ohm.pmtiles /work
          bash /tiles/build-streets1880.sh /data/streets1880.pmtiles /work
          bash /tiles/build-counties.sh /data/counties.pmtiles /work
          bash /tiles/build-transport.sh /data/transport.pmtiles /work
          bash /tiles/build-dioceses.sh /data/dioceses.pmtiles /work
          bash /tiles/build-cessions.sh /data/cessions.pmtiles /work
          bash /tiles/build-trails.sh /data/trails.pmtiles /work
          bash /tiles/build-frontier.sh /data/postoffices.pmtiles /work
          bash /tiles/build-terrain.sh /data/terrain.pmtiles /work
          bash /tiles/build-detail.sh /data/detail.pmtiles /work
          if [ -n "${DB_HOST:-}" ]; then bash /tiles/build-links.sh /data/link-candidates.json /work; fi ;;
  *)      echo "usage: build.sh [base|detail|history|ohm|transport|dioceses|counties|cessions|links|terrain|trails|frontier|streets1880|data|all]" >&2; exit 2 ;;
esac
