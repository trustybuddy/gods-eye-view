#!/bin/sh
# Rebuild the packs behind the Transit layer's estimated BART trains and line
# map (bart-estimated): scripts/build-rail-paths.mjs, from BART's static GTFS.
#
# A schedule pack holds at most 14 days, so this is meant to run every day.
# BART publishes its NEXT timetable at its permanent link before it takes
# effect, so the download is used only once its first service date has come;
# until then the build goes on reading the timetable already in use.
set -eu
cd "$(dirname "$0")/.."
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
mkdir -p .cache
next=.cache/bart-gtfs-next.zip
current=.cache/bart-gtfs-current.zip
if curl -fsSL -o "$next.part" https://www.bart.gov/dev/schedules/google_transit.zip; then
  mv "$next.part" "$next"
  start=$(unzip -p "$next" calendar.txt | tr -d '\r' | awk -F, '
    NR == 1 { for (i = 1; i <= NF; i++) if ($i == "start_date") col = i; next }
    col && length($col) == 8 && $col + 0 > 0 { if (!min || $col < min) min = $col }
    END { print min }')
  today=$(date +%Y%m%d)
  if [ -n "$start" ] && [ "$start" -le "$today" ]; then
    cp "$next" "$current"
    echo "[bart] timetable from $start is in effect"
  else
    echo "[bart] next timetable starts ${start:-unknown}; keeping the one in use"
  fi
else
  echo "[bart] download failed; building from the timetable already here"
fi
[ -f "$current" ] || cp "$next" "$current"
node scripts/build-rail-paths.mjs --feed bart-estimated --days 14 --force \
  --local-gtfs "bart-estimated=$current"

# Santa Cruz METRO's street paths: a small keyless download, rebuilt nightly.
node scripts/build-rail-paths.mjs --feed scmetro-santa-cruz --no-schedule \
  --force || echo "[scmetro] street paths not rebuilt"

# The street paths of the 511 feed are kept fresh by the same nightly run.
sh scripts/refresh-bay511-paths.sh || echo "[bay511] street paths not rebuilt"
