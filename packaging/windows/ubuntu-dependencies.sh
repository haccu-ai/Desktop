# Sourced from the private, per-attempt stage. APT owns dependency selection
# and signature verification. No guest HTTP source or persistent APT changes.
set -eu
package_stage=${BASH_SOURCE[0]%/*}
package_path=$package_stage/package.deb
mirror=$package_stage/archive
local_only=(-o Dir::Etc::sourcelist=/dev/null -o Dir::Etc::sourceparts=-
  -o Dir::State::lists="$package_stage/lists" -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache=)
mirror_options=("${local_only[@]}" -o Dir::Etc::sourcelist="$package_stage/sources.list"
  -o Dir::Cache::archives="$package_stage/archives" -o Acquire::Languages=none
  -o Acquire::Retries=0 -o APT::Update::Error-Mode=any -o Acquire::ForceHash=SHA256)
install_options=(--no-remove --no-install-recommends --reinstall)

plan_dependencies() {
  local inbox=$1 suite index uri filename size hash path count=0
  rm -f -- "$package_stage/verified"
  rm -rf -- "$package_stage"/{lists,archives,archive}
  mkdir -p "$package_stage"/{lists,archives}/partial
  : > "$package_stage/sources.list"
  for suite in noble noble-updates noble-security; do
    for index in InRelease main/binary-amd64/Packages.xz universe/binary-amd64/Packages.xz; do
      path="dists/$suite/$index"
      mkdir -p "$mirror/${path%/*}"
      cp -- "$inbox/$count" "$mirror/$path"
      count=$((count+1))
    done
    echo "deb [arch=amd64 target=Packages signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] file:$mirror $suite main universe" >> "$package_stage/sources.list"
  done
  apt-get "${mirror_options[@]}" update >&2
  apt-get "${mirror_options[@]}" --print-uris -y install "${install_options[@]}" "$package_path" > "$package_stage/uris"
  : > "$package_stage/checks"
  while read -r uri filename size hash; do
    [[ $uri == "'file:$mirror/"*"'" ]] || continue
    path=${uri#"'file:$mirror/"}
    path=${path%"'"}
    path=${path//%2[bB]/+}
    path=${path//%7[eE]/\~}
    [[ $path =~ ^pool/(main|universe)/[a-z0-9+.-]+/[a-z0-9+.-]+/[a-zA-Z0-9.+_~-]+\.deb$ &&
       $path != */../* && $path != */./* && $hash =~ ^SHA256:[a-f0-9]{64}$ ]] || return 1
    printf '%s  %s\n' "${hash#SHA256:}" "$path" >> "$package_stage/checks"
    echo "ubuntu:$path"
  done < "$package_stage/uris"
  test -s "$package_stage/checks"
}

verify_dependencies() {
  local inbox=$1 count=0 hash path
  rm -f -- "$package_stage/verified"
  cd "$mirror"
  while read -r hash path; do
    mkdir -p "${path%/*}"
    cp -- "$inbox/$count" "$path"
    count=$((count+1))
  done < "$package_stage/checks"
  sha256sum --check --strict --quiet "$package_stage/checks"
  apt-get "${mirror_options[@]}" -s install "${install_options[@]}" "$package_path" >/dev/null
  touch "$package_stage/verified"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  if [[ $1 != check ]]; then
    exec 9>/root/.haccu-preparation-lock
    flock -w 60 9
    [[ $(cat /root/.haccu-preparing) == "$package_stage" && -f $package_stage/.preparing ]]
  fi
  case "$1" in
    admit) rm -- "$package_stage/.preparing" /root/.haccu-preparing ;;
    check)
      mkdir -p "$package_stage/lists/partial"
      if ! apt-get "${local_only[@]}" -s install "${install_options[@]}" "$package_path" >/dev/null 2>&1; then
        echo 'MIRA_DEPENDENCIES_REQUIRED'
      fi ;;
    plan) plan_dependencies "$2" ;;
    verify) verify_dependencies "$2" ;;
    *) exit 2 ;;
  esac
fi
