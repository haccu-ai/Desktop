"""Hash the actual distribution inputs, including symlink names and targets."""
from hashlib import sha256
from pathlib import Path
import json

def inventory(paths):
    result = []
    for path in sorted(paths):
        if path.is_symlink():
            result.append([str(path), 'link', str(path.readlink())])
        elif path.is_file():
            result.append([str(path), 'file', sha256(path.read_bytes()).hexdigest()])
        elif not path.is_dir():
            raise ValueError(path)
    return sha256(json.dumps(result, separators=(',', ':')).encode()).hexdigest()

def facts():
    return {
        'runtimeLibraries': inventory(Path('system/usr').rglob('*')),
        'initialLibraries': inventory(Path('initial/usr').rglob('*')),
        'configuration': inventory(Path('initial/etc').rglob('*')),
        'modules': inventory(Path('initial/modules').rglob('*')),
    }

if __name__ == '__main__':
    if facts() != json.loads(Path(__file__).with_name('closure-lock.json').read_text()):
        raise SystemExit('Guest library, certificate or boot dependency inventory changed')
