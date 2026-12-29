import {constants} from "node:fs";
import {join} from "node:path";
import {chmod,open,opendir,realpath} from "node:fs/promises";

export const restoreTraversal = process.platform === "linux" ? restore : null;

// After the supervised group exits, directories inside /work can be mode 000.
// Linux O_PATH pins even those directories. Never follow links or chmod files.
async function restore(root){
  const pathOnly=0x200000;
  const fd=await open(root,pathOnly|constants.O_NOFOLLOW|constants.O_DIRECTORY);
  try{
    const info=await fd.stat();
    const pinned="/proc/self/fd/"+fd.fd;
    if(info.uid!==process.getuid() || await realpath(pinned)!==root)throw Error("MIRA_STAGE_CHANGED");
    if((info.mode&0o700)!==0o700)await chmod(pinned,0o700);
  }finally{await fd.close()}
  for await(const entry of await opendir(root)){
    if(entry.isDirectory())await restore(join(root,entry.name));
  }
}
