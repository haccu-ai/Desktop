#!/usr/bin/env python3
"""Stage reviewed native notices and MPL source beside release media.

Usage: native-source-kit.py REPO_ROOT NEW_DIRECTORY [--cache CRATE_DIRECTORY]
With --cache, never use the network or modify the cache.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import tarfile
import urllib.request

# Changing either vendor payload requires another binary and source review.
VENDORS = {
    "documents": ("documents-service-linux-x86_64",
                  "b905bd021058dfcb0b0337974f49e7cec08f42ad62602de5031d9abe2e25c84b",
                  "608e29c0aa761a92efe90c6286a41455a66da9f1c6c3de7c10ac679dc9190c65"),
    "pi": ("pi-runtime-linux-x86_64",
           "dff60c58639ecca9b8edf02e1066b412ccdee4eb3f7690fac0bc5a63a6503af1",
           "4010ffcde3e6c35f8a44b7fa3abe13ca2f627991841bedf96724d16fba9a4279"),
}
NOTICES = {
    "Native": ("cbcbd5f929af476c8a10a36d0169c589df23027a902f9448091524d4ab71cc97",
               ("documents:node_modules/tesseract.js-core", "pi:node_modules/@earendil-works/pi-tui",
                "pi:node_modules/@silvia-odwyer/photon-node", "pi:node_modules/quickjs-wasi")),
    "Skia": ("dfe206e988bd661d82200683bf1894b4df6b20259efbdd890bf36ee9c17f13fb",
             tuple("documents:node_modules/@napi-rs/canvas" + suffix
                   for suffix in ("", "-linux-x64-gnu", "-linux-x64-musl"))),
}
# Pinned against the crates.io index. canvas 0.1.80 directly uses both
# cssparser and cssparser-color. Include the parser's procedural macro too.
CRATES = {
    "cssparser": ("0.35.0", 54145, "4e901edd733a1472f944a45116df3f846f54d37e67e68640ac8bb69689aca2aa"),
    "cssparser-color": ("0.3.0", 10792, "6eeef9ae8c0e112edd89eb6406b3156ffa99c7e037b3baef1dbdf4158d35c324"),
    "cssparser-macros": ("0.6.1", 7914, "13b588ba4ac1a99f7f2964d24b3d896ddc6bf847ee3855dbd4366f058cfcd331"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_file(root, relative, limit):
    path = root / relative
    if path.resolve(strict=True) != path or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f"not a regular input: {path}")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"oversize input: {relative}")
    return data


def reviewed_inputs(root):
    active = json.loads(read_file(root, "vendor/active-artifacts.json", 65536))
    for family, (component, artifact, checksum) in VENDORS.items():
        if active[family] != artifact:
            raise ValueError(f"unreviewed {family} selection")
        path = f"vendor/manifests/{component}/{artifact}.json"
        if digest(read_file(root, path, 4 << 20)) != checksum:
            raise ValueError(f"unreviewed manifest: {path}")

    inventory = json.loads(read_file(root, "legal/third-party-inventory.json", 2 << 20))
    files = {}
    for name, (checksum, members) in NOTICES.items():
        filename = f"{name}-NOTICES.txt"
        path = "legal/upstream/" + filename
        binding = "supplement-" + name.lower()
        data = read_file(root, path, 1 << 20)
        expected = {"id": binding, "path": path, "sha256": checksum}
        if digest(data) != checksum or [r for r in inventory["bindings"] if r["id"] == binding] != [expected]:
            raise ValueError(f"unreviewed notice: {path}")
        for member in members:
            rows = [r for r in inventory["components"] if r["id"] == member]
            notice = {"binding": binding, "path": path, "sha256": checksum}
            if len(rows) != 1 or notice not in rows[0]["notices"]:
                raise ValueError(f"missing notice binding: {member}")
        files[filename] = data
    return files


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("unexpected source redirect")


def prepare(root, cache):
    files = reviewed_inputs(root)
    text = [
        "Native component sources and notices",
        "",
        "The MPL-2.0 sources for the CSS parser used by @napi-rs/canvas 0.1.80",
        "(Linux x64 GNU and musl) are included here as unmodified Cargo archives.",
        "The .crate files are gzip-compressed tar archives. For example:",
        "  tar -xzf cssparser-0.35.0.crate",
        "See MPL-2.0.txt for your rights. The macro crate is included for building.",
        "The following original source URLs are alternatives to these local copies:",
        "",
    ]
    for name, (version, size, checksum) in CRATES.items():
        filename = f"{name}-{version}.crate"
        url = f"https://static.crates.io/crates/{name}/{filename}"
        if cache is not None:
            data = read_file(cache, filename, size)
        else:
            with urllib.request.build_opener(NoRedirect).open(url, timeout=30) as response:
                data = response.read(size + 1)
        if len(data) != size or digest(data) != checksum:
            raise ValueError(f"source integrity failure: {filename}")
        files[filename] = data
        text.append(url)

    # cssparser-color's published crate references MPL 2.0 but omits LICENSE.
    # Supply an accessible copy alongside all three, without repacking them.
    with tarfile.open(fileobj=io.BytesIO(files["cssparser-0.35.0.crate"]), mode="r:gz") as archive:
        files["MPL-2.0.txt"] = archive.extractfile("cssparser-0.35.0/LICENSE").read()
    text.extend(["", "Selected payloads:"] + [f"{c}: {a}" for c, a, _ in VENDORS.values()])
    files["README.txt"] = ("\n".join(text) + "\n").encode()
    files["SHA256SUMS"] = "".join(f"{digest(data)}  {name}\n" for name, data in sorted(files.items())).encode()
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cache", type=Path, help="read pinned .crate files here, offline")
    args = parser.parse_args()
    try:
        if os.path.lexists(args.output):
            raise ValueError("output already exists")
        for folder in (args.repo, args.output.parent, args.cache):
            if folder is not None and (folder.is_symlink() or not folder.is_dir()):
                raise ValueError(f"not an input or parent directory: {folder}")
        files = prepare(args.repo.resolve(), args.cache.resolve() if args.cache is not None else None)
        # All inputs verified in memory before the exclusive directory claim.
        # Write the receipt last; never reuse or recursively delete an existing tree.
        args.output.mkdir()
        owned = []
        try:
            for name, data in files.items():
                path = args.output / name
                with path.open("xb") as stream:
                    owned.append(path)
                    stream.write(data)
        except BaseException:
            for path in owned:
                path.unlink(missing_ok=True)
            args.output.rmdir()
            raise
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
