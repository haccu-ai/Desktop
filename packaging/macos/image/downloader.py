from stage import *
path=P('download-runtime')
put(P('down-bin/bin/llama'),path/'bin/llama',0o755)
put(P('downloader/LICENSE'),path/'licenses/llama.cpp-LICENSE')
lib=[dict(soname=n,package=p,version=v) for n,p,v in [('libc.so.6','libc6','2.39-0ubuntu8.14'),('libgcc_s.so.1','libgcc-s1','14.2.0-4ubuntu2~24.04.2'),('libm.so.6','libc6','2.39-0ubuntu8.14'),('libstdc++.so.6','libstdc++6','14.2.0-4ubuntu2~24.04.2')]]
aid=collect('download-runtime',path,dict(v=1,component='llama-downloader-linux-aarch64',llamaPin='cd959bae99ff4bed22bef2604f45241c09bbb8c8',platform='linux',arch='aarch64',buildRecipeSha256=sha(scripts/'cross-build.sh'),buildDriverSha256=sha(P('downloader/app/CMakeLists.txt')),packagerSha256=key([sha(scripts/'stage.py'),sha(P(__file__))]),uiInputDigest=sha(P('downloader/tools/server/CMakeLists.txt')),opensslArchiveSha256=sha(P('packages/libssl-dev.deb')),licenseInputDigest=sha(P('downloader/LICENSE')),systemLibraries=lib))
p=base/'vendor/active-artifacts.json'
write(p,dict(json.loads(p.read_text()),schema='mira-vendor-active-v3',downloader=aid))
put(P('depot/usr/bin/socat'),P('system/usr/bin/socat'),0o755)
