import {createHash} from 'node:crypto';
const fail=()=>{throw Object.assign(Error('MIRA_RUN_ARTIFACT_STALE'),{code:'MIRA_RUN_ARTIFACT_STALE',status:409});};
// A current browser attachment has an operation-scoped ID, not a published
// output-artifact record. Return its actual admitted bytes through its owner.
export function readAdmittedMedia(aggregate,id,assertCurrent) {
 assertCurrent();
 const index=aggregate.admittedMediaFacts?.findIndex(fact=>fact.id===id)??-1;
 if(index<0)return null;
 const fact=aggregate.admittedMediaFacts[index];
 const part=(aggregate.admittedMediaParts??aggregate.intake.media.filter(part=>part.type!=='text'))[index];
 if(!part)fail();
 const bytes=Buffer.from(part.type==='image'?part.data:part.input_audio.data,'base64');
 if(bytes.length!==fact.bytes||createHash('sha256').update(bytes).digest('hex')!==fact.sha256)fail();
 assertCurrent();
 return Object.freeze({bytes,mediaType:fact.mediaType});
}
