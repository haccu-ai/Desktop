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
DONOR = '8c473a19df46eb4dcaae46ec973539014f30683db7318a6254e9c94e24d9b6ae'
PIN = '3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def identity(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def payload_inputs(baseline):
    # ggml discovers modules next to the executable. Never collect stray build outputs.
    variants = ('x64 sse42 sandybridge ivybridge piledriver haswell skylakex cannonlake '
                'cascadelake icelake cooperlake zen4 alderlake sapphirerapids').split()
    for row in baseline['files']:
        if row['path'] == 'lib/libggml-cpu.so.1':
            for variant in variants:
                yield dict(path=f'bin/libggml-cpu-{variant}.so', mode=row['mode'])
        elif row['path'] == 'lib/libggml-cuda.so.1':
            yield dict(path='bin/libggml-cuda.so', mode=row['mode'])
            yield dict(path='bin/libggml-vulkan.so', mode=row['mode'])
        else:
            yield row


SHADERS = ROOT / 'third_party/llama.cpp/ggml/src/ggml-vulkan/cmake/shaderc/sources.json'


def graphics_assets(build):
    bridge = build / "wsl-vulkan"
    for name in ["lib/libvulkan_dzn.so", "lib/dzn.json", "licenses/mesa-NOTICES.txt"]:
        yield name, (bridge / Path(name).name).read_bytes()

    # The upstream Vulkan module links Shaderc and its pinned dependencies.
    for name, pin in json.loads(SHADERS.read_bytes()).items():
        source = build / 'vk-shaderc/_deps' / (name + '-src')
        licenses = [source / ('LICENSE.txt' if name == 'glslang' else 'LICENSE')]
        licenses.extend(sorted((source / 'LICENSES').glob('*.txt')))
        text = [name + ' ' + pin['url'], 'Source SHA-256: ' + pin['sha256']]
        for path in licenses:
            text.extend([str(path.relative_to(source)), path.read_text(encoding='utf-8')])
        yield 'licenses/' + name + '-NOTICES.txt', '\n'.join(text).encode()


def produce(build, donor, output):
    baseline = json.loads((ROOT / 'vendor/manifests' / COMPONENT / (DONOR + '.json')).read_bytes())
    recipe = baseline['recipeIdentity'].copy()
    runtime_libs = {row['path'] for row in recipe['runtimeLibraries']}
    recipe.update(backend="cuda+vulkan", shaderSourcesSha256=digest(SHADERS),
                  wslVulkanBuilderSha256=digest(ROOT / 'scripts/build-wsl-vulkan.sh'), llamaPin=PIN, canonicalBuilderSha256=digest(ROOT / 'scripts/build-llama-runtime.sh'),
                  publicModelFactsPatchSha256=digest(ROOT / 'scripts/phase3-cycle-a-llama-public-model-facts.patch'),
                  factsHelperSourceSha256=digest(ROOT / 'native/phase3-cycle-a/mira-cycle-a-facts.cpp'),
                  factsHelperCmakeSha256=digest(ROOT / 'native/phase3-cycle-a/CMakeLists.txt'),
                  projectorHelperSha256=digest(ROOT / 'native/phase3-cycle-a/projector.hpp'),
                  packagerSha256=digest(Path(__file__)), stockUiInputDigest=digest(ROOT / 'config/frozen-ui-presentation.json'))
    for key, tool in [('cxxVersionDigest', 'g++'), ('cmakeVersionDigest', 'cmake'),
                      ('buildToolVersionDigest', 'ninja'), ('cudaVersionDigest', '/usr/local/cuda-12.9/bin/nvcc')]:
        version = subprocess.check_output([tool, '--version']).splitlines()[0]
        recipe[key] = hashlib.sha256(version).hexdigest()
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as scratch:
        stage = Path(scratch) / 'payload'
        files = []
        for old in payload_inputs(baseline):
            name = old['path']
            if name.startswith('bin/'):
                source = build / name
            elif name.startswith('lib/') and name not in runtime_libs:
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
        for name, notice in graphics_assets(build):
            if name.startswith('licenses/'):
                notice = b'\n'.join(line.rstrip() for line in notice.split(b'\n'))
            target = stage / name
            target.write_bytes(notice)
            target.chmod(0o644)
            files.append(dict(path=name, mode=0o644, bytes=len(notice), sha256=digest(target)))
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
