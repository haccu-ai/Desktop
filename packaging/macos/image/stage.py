import json,os,shutil,subprocess as sp,hashlib,stat
from pathlib import Path as P
scripts=P(__file__).resolve().parent
w=scripts.parents[2]
d=P(os.environ['PAYLOADS']).resolve()
base=P('system/opt/haccu')
base.mkdir(exist_ok=True,parents=True)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def key(obj):return hashlib.sha256(json.dumps(obj,separators=(',',':')).encode()).hexdigest()
def put(src,dest,mode=0o644):
 dest.parent.mkdir(parents=True,exist_ok=True)
 shutil.copyfile(src,dest)
 dest.chmod(mode)
def write(p,data):
 p.parent.mkdir(parents=True,exist_ok=True)
 p.write_text(json.dumps(data,separators=(',',':'))+'\n')
def vendor(id,component,payload,manifest):
 target=base/'vendor-cache'/component/id/'payload'
 target.parent.mkdir(parents=True,exist_ok=True)
 if not target.exists():shutil.copytree(payload,target,symlinks=True)
 put(manifest,base/'vendor/manifests'/component/(id+'.json'))
 return id
def collect(name,path,recipe):
 files=[]
 for p in sorted(path.rglob('*')):
  if p.is_file():
   files.append(dict(path=str(p.relative_to(path)),mode=stat.S_IMODE(p.stat().st_mode),bytes=p.stat().st_size,sha256=sha(p)))
 archive=P(name+'.tar.gz')
 sp.run(['tar','--sort=name','--mtime=@0','--format=gnu','--owner=0','--group=0','--hard-dereference','-I','gzip -n -1','-cf',archive,'-C',path,'bin','licenses'],check=True)
 component=recipe['component']
 identity=dict(v=1,component=component,recipeKey=key(recipe),inventoryDigest=key(dict(v=1,files=files)),archiveSha256=sha(archive))
 aid=key(identity); tag=component+'-'+aid
 manifest=dict(schema='mira-vendor-artifact-v1',component=component,artifactId=aid,recipeIdentity=recipe,recipeKey=key(recipe),identity=identity,archive=dict(releaseTag='mira-vendor-v1-'+tag,assetName=tag+'.tar.gz',sha256=sha(archive),bytes=archive.stat().st_size),files=files)
 p=P(name+'.json');write(p,manifest)
 return vendor(aid,component,path,p)
def prepare():
 for group in ['src','config','legal','vendor/ui-frozen','vendor/inputs','scripts']:
  shutil.copytree(w/group,base/group,dirs_exist_ok=False)
 for name in ['package.json','package-lock.json','LICENSE',*json.loads((w/'config/distribution-documents.json').read_text())['documents']]:put(w/name,base/name)
 put(d/'stage/config/distribution/documents.json',base/'config/distribution/documents.json')
 for name,src in [('bin/ffmpeg','depot/usr/bin/ffmpeg'),('node/bin/node','fixture/node'),('build/phase2-supervisor/bin/mira-process-supervisor','fixture/build/phase2-supervisor/bin/mira-process-supervisor')]:put(P(src),base/name,0o755)
def documents():
 c='documents-service-linux-aarch64';aid=json.loads((d/'docs.log').read_text())['artifactId']
 return vendor(aid,c,d/'cache/mira/vendor/v1'/c/aid/'payload',d/'stage/vendor/manifests'/c/(aid+'.json'))
def pi():
 path=next((d/'pi-out').glob('*.json'));aid=path.stem;c='pi-runtime-linux-aarch64'
 if not P('pi-payload').exists():
  P('pi-payload').mkdir()
  sp.run(['tar','-xpf',next((d/'pi-out').glob('*.tar.gz')),'-C','pi-payload'],check=True)
 return vendor(aid,c,P('pi-payload'),path)
def llama():
 path=P('runtime')
 for name in ['llama-server','llama-fit-params','mira-cycle-a-facts','libggml-cpu.so','libllama.so.1','libggml.so.1','libggml-base.so.1','libllama-common.so.1','libmtmd.so.1','libllama-fit-params-impl.so','libllama-server-impl.so']:
  put(P('arm-bin/bin')/name,path/'bin'/name,0o755)
 put(P('llama/LICENSE'),path/'licenses/llama.cpp-LICENSE')
 return collect('runtime',path,dict(v=1,component='llama-runtime-linux-aarch64',llamaPin='3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41',platform='linux',arch='aarch64',backend='cpu',publicModelFactsPatchSha256=sha(w/'scripts/phase3-cycle-a-llama-public-model-facts.patch'),factsHelperSourceSha256=sha(P('apple-inputs/native/phase3-cycle-a/mira-cycle-a-facts.cpp')),factsHelperCmakeSha256=sha(w/'native/phase3-cycle-a/CMakeLists.txt'),canonicalBuilderSha256=key([sha(scripts/'cross-build.sh'),sha(w/'packaging/macos/guest-router.cpp'),sha(w/'packaging/macos/build-guest-router.sh')]),packagerSha256=sha(P(__file__)),stockUiInputDigest=sha(w/'config/frozen-ui-presentation.json'),sysrootDigest=key({p.name:sha(p) for p in sorted(P('packages').glob('*.deb'))})))
if __name__=='__main__':
 prepare()
 write(base/'vendor/active-artifacts.json',dict(schema='mira-vendor-active-v2',llama=llama(),pi=pi(),documents=documents()))
