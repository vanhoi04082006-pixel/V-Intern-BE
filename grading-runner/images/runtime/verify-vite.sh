#!/bin/sh
set -eu
cd /work
node /runner/prepare-vite.mjs "$1"
# No submitted Node code runs until the trusted-config build has finished.
timeout --signal=KILL 20s /opt/runtime/node_modules/.bin/vite build --config /opt/runtime/vite.config.mjs --configLoader runner
# Submitted tests are only an untrusted prerequisite, never acceptance checks.
timeout --signal=KILL 20s node --test "$1"
