#!/bin/sh
# Developer command: makes plugin/vendor/mqtt.mjs and LICENSES.txt from MQTT.js, so that the plugin needs no installation.
# usage: tools/pack-mqtt.sh <empty folder> <esbuild program>      (made with MQTT.js 5.16.1 and esbuild 0.24.2)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd); esbuild=$(realpath "$2"); cd "$1"
npm install mqtt@5.16.1 --before=2026-11-25 --ignore-scripts --omit=dev --no-fund
npm audit signatures
echo "import c from 'mqtt/lib/client'; export const MqttClient = c.default ?? c" > entry.mjs
"$esbuild" entry.mjs --bundle --platform=node --format=esm --target=node20 --legal-comments=inline --metafile=meta.json --outfile=mqtt.mjs \
  --banner:js="// MQTT.js 5.16.1 with the packages it needs, packed into one file by tools/pack-mqtt.sh. Licences: LICENSES.txt
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
node "$here/tools/licences.mjs" meta.json > LICENSES.txt
mkdir -p "$here/plugin/vendor"; cp mqtt.mjs LICENSES.txt "$here/plugin/vendor/"
