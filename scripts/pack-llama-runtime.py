#!/usr/bin/env python3
"""Pack a build from build-llama-runtime.sh. Outputs are local; never select or publish."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
COMPONENT = 'llama-runtime-linux-x86_64-cuda'
DONOR = '07a4d12eb37661f249547c8f64ff37876c8087100c219b8de00dfe466bb22de7'
PIN = '1579b02545274244eb159d204218d8dfab37baf0'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def identity(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def produce(build, donor, output):
    baseline = json.loads((ROOT / 'vendor/manifests' / COMPONENT / (DONOR + '.json')).read_bytes())
    recipe = baseline['recipeIdentity'].copy()
    runtime_libs = {row['path'] for row in recipe['runtimeLibraries']}
    recipe.update(llamaPin=PIN, canonicalBuilderSha256=digest(ROOT / 'scripts/build-llama-runtime.sh'),
                  packagerSha256=digest(Path(__file__)), stockUiInputDigest=digest(ROOT / 'config/frozen-ui-presentation.json'))
    for key, tool in [('cxxVersionDigest', 'g++'), ('cmakeVersionDigest', 'cmake'),
                      ('buildToolVersionDigest', 'ninja'), ('cudaVersionDigest', '/usr/local/cuda-12.9/bin/nvcc')]:
        version = subprocess.check_output([tool, '--version']).splitlines()[0]
        recipe[key] = hashlib.sha256(version).hexdigest()
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as scratch:
        stage = Path(scratch) / 'payload'
        files = []
        for old in baseline['files']:
            name = old['path']
            if name.startswith('bin/'):
                source = build / name
            elif name.startswith('lib/') and name not in runtime_libs:
                name = name.removesuffix('.so.0') + '.so.1' if name.endswith('.so.0') else name
                source = build / 'bin' / Path(name).name
            elif name == 'licenses/llama.cpp-LICENSE':
                source = ROOT / 'third_party/llama.cpp/LICENSE'
            else:
                source = donor / name
                if digest(source) != old['sha256']:
                    raise ValueError(f'Frozen input does not match its original manifest: {name}')
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
            target.chmod(old['mode'])
            files.append(dict(path=name, mode=old['mode'], bytes=target.stat().st_size, sha256=digest(target)))
        files.sort(key=lambda row: row['path'])
        archive = Path(scratch) / 'archive.tar.gz'
        subprocess.run(['tar', '--sort=name', '--mtime=@0', '--owner=0', '--group=0',
                        '-I', 'gzip -n -1', '-cf', archive, '-C', stage, 'bin', 'lib', 'licenses', 'share'], check=True)
        parts = dict(v=1, component=COMPONENT, recipeKey=identity(recipe),
                     inventoryDigest=identity(dict(v=1, files=files)), archiveSha256=digest(archive))
        key = identity(parts)
        filename = f'{COMPONENT}-{key}.tar.gz'
        info = dict(releaseTag=f'mira-vendor-v1-{COMPONENT}-{key}', assetName=filename,
                    sha256=parts['archiveSha256'], bytes=archive.stat().st_size)
        manifest = dict(schema=baseline['schema'], component=COMPONENT, artifactId=key, recipeIdentity=recipe,
                        recipeKey=parts['recipeKey'], identity=parts, archive=info, files=files)
        archive.replace(output / filename)
        path = Path(scratch) / 'manifest.json'
        path.write_bytes(encoded(manifest) + b'\n')
        path.replace(output / (key + '.json'))
        print(key)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('build', 'donor', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    produce(args.build, args.donor, args.output)
