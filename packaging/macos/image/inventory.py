"""Supplement shared release notices with the actual private guest inputs."""
from stage import P, base, scripts, put, sha, write, json

legal = base / 'legal' / 'apple-silicon'
active = json.loads((base / 'vendor/active-artifacts.json').read_text())
entries = {}
for role in ('llama', 'pi', 'documents', 'downloader'):
    identity = active[role]
    manifest, = (base / 'vendor/manifests').glob('*/' + identity + '.json')
    meta = json.loads(manifest.read_text())
    if meta['artifactId'] != identity or meta['component'] != manifest.parent.name:
        raise ValueError(role)
    entries[role] = dict(component=meta['component'], artifact=identity, manifestSha256=sha(manifest))
for tree in ('root', 'depot'):
    for notice in P(tree, 'usr/share/doc').glob('*/copyright'):
        if notice.is_file() and not notice.is_symlink():
            put(notice, legal / tree / notice.parent.name / 'copyright')
for name in ('inputs.sha256', 'closure-lock.json'):
    put(scripts / name, legal / name)
write(legal / 'guest.json', entries)
