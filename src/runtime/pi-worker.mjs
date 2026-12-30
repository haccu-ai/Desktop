// One inference in a fresh, no-tools Pi session owned by PiRuntimeOwner.
// The caller holds a local target lease; no provider selection here.
export async function runWorkerSession(session, {text, maxTokens, signal, assertCurrent}) {
  const check=()=>{
    signal.throwIfAborted();
    assertCurrent();
    if(session.model.provider!=="llama.cpp" || session.getActiveToolNames().length)
      throw Error("MIRA_WORKER_TARGET");
  };
  check();
  if(!Number.isSafeInteger(maxTokens) || maxTokens<1 || maxTokens>8192 ||
     typeof text!=="string" || !text.trim() || Buffer.byteLength(text)>65536) throw Error("MIRA_WORKER_INPUT");
  const agent=session.agent, stream=agent.streamFunction;
  let started=false, aborted;
  const stop=()=>{ aborted=Promise.resolve().then(()=>session.abort());aborted.catch(()=>{}); };
  agent.streamFunction=(model,context,options)=>{
    check();
    if(started || model.id!==session.model.id || model.provider!=="llama.cpp" || context.tools?.length)
      throw Error("MIRA_WORKER_TARGET");
    started=true;
    return stream(model,context,{...options,signal:options.signal?AbortSignal.any([signal,options.signal]):signal,
      maxTokens:Math.min(maxTokens,model.maxTokens,options.maxTokens??Infinity)});
  };
  signal.addEventListener("abort",stop,{once:true});
  try {
    await session.prompt(text,{expandPromptTemplates:false,signal});
    check();
    const message=session.messages.at(-1);
    if(!started || message?.role!=="assistant") throw Error("MIRA_WORKER_INCOMPLETE");
    const incomplete=()=>Object.assign(Error("MIRA_WORKER_INCOMPLETE"),{
      stopReason:message.stopReason,outputTokens:message.usage?.output
    });
    if(message.stopReason!=="stop")throw incomplete();
    const answer=message.content.filter(c=>c.type==="text").map(c=>c.text).join("\n");
    if(!answer.trim() || Buffer.byteLength(answer)>65536)throw incomplete();
    return {answer,usage:structuredClone(message.usage)};
  } finally {
    signal.removeEventListener("abort",stop);
    agent.streamFunction=stream;
    await aborted;
  }
}
