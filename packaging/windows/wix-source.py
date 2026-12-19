"""Prepare the WiX 3.14.1 source subset for the Windows MSI, without upstream binary fixtures."""
import gzip
import hashlib
import io
from pathlib import Path
import tarfile

# https://codeload.github.com/wixtoolset/wix3/tar.gz/b40e9a32c24033e11b77baf2c91a704382f898ed
root = Path(__file__).resolve().parents[2] / 'build/windows-source'
upstream = root / 'wix3-wix3141rtm.tar.gz'
if hashlib.sha256(upstream.read_bytes()).hexdigest() != 'd8f11d479cfacbeaf3bda133c2b00a200457fbc239d1e3b0edd6463fbb9853d9':
    raise SystemExit('WiX source archive mismatch')

# WixCA, WixUIWixca, their supporting libraries, installer UI and shared build files.
paths = ('src/ext/UIExtension/', 'src/ext/UtilExtension/', 'src/ext/ca/wixca/',
         'src/ext/ca/inc/', 'src/libs/dutil/', 'src/libs/wcautil/', 'src/common/')
output = io.BytesIO()
with tarfile.open(upstream) as source, gzip.GzipFile(fileobj=output, mode='wb', mtime=0, compresslevel=6) as stream:
    with tarfile.open(fileobj=stream, mode='w', format=tarfile.GNU_FORMAT) as archive:
        for entry in sorted(source, key=lambda item: item.name):
            if not entry.isfile():
                continue
            name = entry.name.split('/', 1)[1]
            if (name.startswith(paths) or name in ('LICENSE.TXT', 'wix.proj', 'nuget.config')
                    or (name.startswith('tools/') and name.endswith(('.targets', '.props', '.proj')))):
                info = tarfile.TarInfo(name)
                info.size = entry.size
                archive.addfile(info, source.extractfile(entry))
data = output.getvalue()
target = root / 'wix3-3.14.1-wrapper-source.tar.gz'
if hashlib.sha256(data).hexdigest() != '9bcf8972dbab519e59892375b99c542d38abecaad00084fcc8618bd64ef25809':
    raise SystemExit('WiX source subset mismatch')
target.write_bytes(data)
print(hashlib.sha256(data).hexdigest(), target.name)
