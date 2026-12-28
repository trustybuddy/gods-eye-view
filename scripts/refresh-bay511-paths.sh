#!/bin/sh
# Rebuild the street paths behind the Transit layer's 511 SF Bay feed
# (bay511-sf-bay-area), so its vehicles follow their routes between reports:
# scripts/build-rail-paths.mjs, from 511's regional static GTFS.
#
# The download needs the 511 token (BAY511_API_KEY in .env, never printed),
# uses one of its hourly requests and is about 65 MB, so it is fetched again
# only when the copy here is more than 7 days old.
set -eu
cd "$(dirname "$0")/.."
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
mkdir -p .cache
zip=.cache/bay511-gtfs.zip
if [ -f "$zip" ] && [ -z "$(find "$zip" -mtime +7)" ] && [ "${1:-}" != "--fetch" ]; then
  echo "[bay511] regional GTFS is under 7 days old; not downloading"
else
  key=$(grep '^BAY511_API_KEY=' .env 2>/dev/null | cut -d= -f2- | tr -d '"'"'"' \r')
  if [ -z "$key" ]; then
    echo "[bay511] BAY511_API_KEY is not set in .env; nothing to do"
    exit 0
  fi
  if curl -fsSL -o "$zip.part" \
    "https://api.511.org/transit/datafeeds?api_key=$key&operator_id=RG" &&
    unzip -tq "$zip.part" >/dev/null 2>&1; then
    mv "$zip.part" "$zip"
    echo "[bay511] regional GTFS downloaded"
  else
    echo "[bay511] download failed; building from the copy already here"
  fi
fi
[ -f "$zip" ] || exit 0
node scripts/build-rail-paths.mjs --feed bay511-sf-bay-area --no-schedule \
  --force --local-gtfs "bay511-sf-bay-area=$zip"
