"""Materialize the selected public npm payload; never edit or publish vendor code."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
COMPONENT = "pi-runtime-linux-x86_64"


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def key(value):
    return hashlib.sha256(json.dumps(value, separators=(",", ":")).encode()).hexdigest()


def produce(output):
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as work:
        project = Path(work)
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(ROOT / name, project / name)
        subprocess.run(["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=project, check=True)
        stage = project / "payload"
        shutil.copytree(project / "node_modules", stage / "node_modules", symlinks=False)
        # #457: this optional SDK demo ships a separate precompiled game.
        # It is not a HACCU extension. Leave all runtime and library bytes intact.
        demo = stage / "node_modules/@earendil-works/pi-coding-agent/examples/extensions/doom-overlay"
        if demo.is_dir():
            shutil.rmtree(demo)
        files = []
        for path in sorted(stage.rglob("*"), key=lambda p: p.as_posix()):
            if path.is_dir():
                path.chmod(0o755)
                continue
            mode = 0o755 if path.stat().st_mode & 0o111 else 0o644
            path.chmod(mode)
            files.append(dict(path=path.relative_to(stage).as_posix(), mode=mode, bytes=path.stat().st_size, sha256=sha(path)))
        archive = project / "archive.tar.gz"
        subprocess.run(["tar", "--sort=name", "--mtime=@0", "--format=gnu", "--owner=0", "--group=0", "--hard-dereference",
                        "-I", "gzip -n -1", "-cf", archive, "-C", stage, "node_modules"], check=True)
        version = json.loads((ROOT / "package.json").read_text())["dependencies"]["@earendil-works/pi-ai"]
        recipe = dict(v=1, component=COMPONENT, packageJsonSha256=sha(project / "package.json"), packageLockSha256=sha(project / "package-lock.json"),
                      piVersion=version, canonicalMaterializerSha256=sha(Path(__file__)), platform="linux", arch="x86_64",
                      nodeVersion=subprocess.check_output(["node", "-v"], text=True).strip(), npmVersion=subprocess.check_output(["npm", "-v"], text=True).strip())
        ident = dict(v=1, component=COMPONENT, recipeKey=key(recipe), inventoryDigest=key(dict(v=1, files=files)), archiveSha256=sha(archive))
        aid = key(ident)
        name = f"{COMPONENT}-{aid}.tar.gz"
        manifest = dict(schema="mira-vendor-artifact-v1", component=COMPONENT, artifactId=aid, recipeIdentity=recipe, recipeKey=key(recipe),
                        identity=ident, archive=dict(releaseTag="mira-vendor-v1-"+name[:-7], assetName=name, sha256=sha(archive), bytes=archive.stat().st_size), files=files)
        os.replace(archive, output / name)
        (output / (aid + ".json")).write_text(json.dumps(manifest, separators=(",", ":")) + "\n")
        print(aid)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    produce(parser.parse_args().output.resolve())
