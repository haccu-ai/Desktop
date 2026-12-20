#!/bin/sh
# Developer-only packaging assets. One vector for desktop, web, splash and installer.
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -f "$scratch"/icon-*.png; rmdir "$scratch"' EXIT
# Draw the rounded tile once; preserve its transparent gutter on desktop surfaces.
convert -background none -density 1536 packaging/desktop-brand-tile.svg "$scratch/icon-source.png"
for size in 512 256 192 180 128 64 48 32 24 16; do
    convert "$scratch/icon-source.png" -resize "${size}x${size}" -strip "PNG32:$scratch/icon-$size.png"
done
convert "$scratch"/icon-256.png "$scratch"/icon-128.png "$scratch"/icon-64.png \
    "$scratch"/icon-48.png "$scratch"/icon-32.png "$scratch"/icon-24.png "$scratch"/icon-16.png packaging/windows/Mira.ico
cp "$scratch/icon-512.png" src/branding/desktop.png
cp "$scratch/icon-64.png" src/branding/title-bar.png

for size in 180 192 512; do
    cp "$scratch/icon-$size.png" "src/branding/app-$size.png"
done
# Maskable launchers supply the outer shape and require an opaque safe area.
convert "$scratch/icon-512.png" -background '#2A3441' -alpha remove -alpha off -strip src/branding/app-maskable.png
convert -size 493x58 xc:white "$scratch/icon-64.png" -geometry +427-3 -composite -type TrueColor BMP3:packaging/windows/MiraWizardBanner.bmp
convert -size 493x312 xc:white -fill '#19212C' -draw 'rectangle 0,0 163,311' \
    \( "$scratch/icon-source.png" -resize 80x80 \) -geometry +76+7 -composite -type TrueColor BMP3:packaging/windows/MiraWizardDialog.bmp
