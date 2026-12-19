"""Build both browser manifest variants locally from the same search integration."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

parser = argparse.ArgumentParser()
parser.add_argument("destination", type=Path)
args = parser.parse_args()
source = Path(__file__).resolve().parents[1] / "packaging" / "browser"
args.destination.mkdir(parents=True, exist_ok=True)
for family in ("firefox", "chromium"):
    manifest = json.loads((source / "manifest.json").read_text())
    if family == "chromium":
        del manifest["browser_specific_settings"]
        manifest["background"] = {"service_worker": "search.js"}
    with ZipFile(args.destination / f"mira-web-search-{family}.zip", "w", ZIP_DEFLATED) as package:
        package.writestr("manifest.json", json.dumps(manifest, indent=2))
        for name in ("connect.js", "search.js", "inspect-google.js"):
            package.write(source / name, name)
