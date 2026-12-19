"""Check the Mozilla release input against the approved extension and stage it."""
import argparse
import hashlib
import json
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

parser = argparse.ArgumentParser()
parser.add_argument("destination", type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
release = root / "config/distribution/search-addon.json"
if not release.exists():
    raise SystemExit("Missing signed HACCU Desktop Web Search release pin (config/distribution/search-addon.json).")
version = json.loads((root / "packaging/browser/manifest.json").read_bytes())["version"]
artifact = root / "build" / "browser" / f"mira-web-search-{version}.xpi"
pin = json.loads(release.read_bytes())
if not artifact.is_file() or artifact.stat().st_size > 2_000_000:
    raise SystemExit(f"Missing or invalid signed browser release input: {artifact}")
data = artifact.read_bytes()
if pin["version"] != version or hashlib.sha256(data).hexdigest() != pin["sha256"]:
    raise SystemExit("Signed browser package differs from its release pin.")
with ZipFile(BytesIO(data)) as archive:
    names = archive.namelist()
    sources = {"manifest.json", "search.js", "inspect-google.js", "connect.js"}
    if len(names) != len(set(names)) or {name for name in names if not name.startswith("META-INF/")} != sources:
        raise SystemExit("Unexpected browser package contents.")
    if not ({"META-INF/mozilla.rsa", "META-INF/mozilla.sf"} <= set(names) or {"META-INF/cose.sig", "META-INF/cose.manifest"} <= set(names)):
        raise SystemExit("Mozilla signing metadata is missing.")
    for name in sources:
        packaged = archive.read(name)
        source = (root / "packaging/browser" / name).read_bytes()
        if name == "manifest.json":
            packaged, source = json.loads(packaged), json.loads(source)
        if packaged != source:
            raise SystemExit(f"Signed browser file differs from the selected source: {name}")
args.destination.mkdir(parents=True, exist_ok=True)
(args.destination / "mira-web-search.xpi").write_bytes(data)
