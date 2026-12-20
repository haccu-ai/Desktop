#!/bin/sh
# Developer-only packaging assets. Leave the maskable mark and web icons intact.
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -f "$scratch"/icon-*.png; rmdir "$scratch"' EXIT
# Shared corner radius ~21%; one pixel of white at 48px. Supersample for small shells.
for size in 512 256 128 64 48 32 24 16; do
    convert -background none -density 1536 packaging/desktop-brand-tile.svg -resize 2048x2048 \
        \( -size 2048x2048 xc:black -fill white -draw 'roundrectangle 2,2 2045,2045 432,432' \) \
        -alpha off -compose CopyOpacity -composite -compose Over \
        -fill none -stroke white -strokewidth 38 -draw 'roundrectangle 21,21 2026,2026 413,413' \
        -resize "${size}x${size}" -strip "PNG32:$scratch/icon-$size.png"
done
convert "$scratch"/icon-256.png "$scratch"/icon-128.png "$scratch"/icon-64.png \
    "$scratch"/icon-48.png "$scratch"/icon-32.png "$scratch"/icon-24.png "$scratch"/icon-16.png packaging/windows/Mira.ico
cp "$scratch/icon-512.png" src/branding/desktop.png
cp "$scratch/icon-64.png" src/branding/title-bar.png
