#!/bin/sh

if ! command -v node >/dev/null 2>&1; then
  NVM_DIR="${NVM_DIR:-${HOME}/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    . "$NVM_DIR/nvm.sh"
  fi
fi

set -e

for required_command in node python3; do
  if ! command -v "$required_command" >/dev/null 2>&1; then
    echo "Pre-Commit abgebrochen: $required_command wurde nicht gefunden." >&2
    exit 1
  fi
done

echo "Running Python regression tests..."
for python_test in tests/*.test.py; do
  python3 "$python_test"
done

echo "Checking vendored packages..."
python3 scripts/check-vendor-security.py
python3 scripts/check-vendor-updates.py

echo "Running Node.js regression tests..."
node --test tests/*.test.mjs

echo "Stamping the app version..."
node scripts/stamp-app-version.mjs
