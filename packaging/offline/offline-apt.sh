#!/usr/bin/env bash
# Install from a subset of the vendor's signed archive. Never add a persistent
# system source, trust a key from the kit, or fall back to an Internet mirror.
set -euo pipefail
kit=$(realpath -- "$1")
package=$(realpath -- "$2")
shift 2
. /etc/os-release
case "$ID:$VERSION_ID" in ubuntu:24.04|linuxmint:22*) ;; *) echo "Unsupported offline distribution: $PRETTY_NAME" >&2; exit 1;; esac
[[ $(dpkg --print-architecture) == amd64 && -f "$package" ]]
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
chmod 755 "$work"
# URI-encode removable media names, including spaces.
base=$(python3 -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).as_uri())' "$kit")
for suite in noble noble-updates noble-security; do
    printf 'deb [arch=amd64 target=Packages signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg check-valid-until=no] %s/ubuntu %s main universe\n' "$base" "$suite"
done > "$work/sources.list"
if [[ $ID == linuxmint ]]; then
    printf 'deb [arch=amd64 target=Packages signed-by=/etc/apt/trusted.gpg.d/linuxmint-keyring.gpg] %s/mint %s main upstream\n' "$base" "$VERSION_CODENAME" >> "$work/sources.list"
fi
mkdir -p "$work/lists/partial" "$work/archives/partial"
opts=(-o "Dir::Etc::sourcelist=$work/sources.list" -o Dir::Etc::sourceparts=-
      -o "Dir::State::lists=$work/lists" -o "Dir::Cache::archives=$work/archives"
      -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= -o Acquire::Languages=none
      -o Acquire::Retries=0 -o APT::Update::Error-Mode=any -o Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false)
apt-get "${opts[@]}" update
apt-get "${opts[@]}" --no-remove --no-install-recommends --reinstall -y install "$package" "$@"
