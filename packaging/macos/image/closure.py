import subprocess as s,re,shutil,hashlib
from pathlib import Path as P
base=P('depot/usr/lib/aarch64-linux-gnu')
lib=P('system/usr/lib/aarch64-linux-gnu')
lib.mkdir(parents=True,exist_ok=True)
def deps(p):
 return re.findall(r'Shared library: \[(.*?)\]',s.check_output(['readelf','-d',p],text=True))
seen=set()
todo=['ld-linux-aarch64.so.1','libssl.so.3','libcrypto.so.3']+deps('depot/usr/bin/ffmpeg')+deps('fixture/node')+deps('depot/usr/bin/socat')+deps('depot/usr/sbin/mke2fs')
while todo:
 n=todo.pop()
 if n in seen:continue
 seen.add(n)
 assert '/' not in n
 matches=[d/n for d in (base,base/'pulseaudio',base/'blas',base/'lapack') if (d/n).is_file()]
 if len(matches)!=1:raise Exception(n,matches)
 p=matches[0].resolve()
 assert p.is_relative_to(base.resolve())
 shutil.copyfile(p,lib/n)
 (lib/n).chmod(0o755)
 todo.extend(deps(p))
print(len(seen))
