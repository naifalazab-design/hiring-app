#!/bin/sh
# Copies the app's site files to the neutral link (ramadan-hiring.github.io/hiring-app) as one fresh commit,
# with a neutral author, so that repository shows no personal name or history. Run after every release.
set -e
SRC=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d)
mkdir -p "$TMP/icons"
cp "$SRC/index.html" "$SRC/version.json" "$SRC/manifest.webmanifest" "$SRC/sw.js" "$TMP/"
cp "$SRC"/icons/*.png "$TMP/icons/"
touch "$TMP/.nojekyll"
cd "$TMP"
git init -q -b main
git add -A
V=$(sed 's/.*"v":"\([^"]*\)".*/\1/' version.json)
git -c user.name="Ramadan Hiring" -c user.email="ramadan-hiring@users.noreply.github.com" commit -q -m "v$V"
git push -q -f https://github.com/ramadan-hiring/hiring-app.git main
cd / && rm -rf "$TMP"
echo "mirror: v$V pushed"
