// Dedicated, short-lived process for one explicitly approved community
// package. Never import this entry point into the app. Full trust, not a VM.
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {verifyPackageHostPi} from "../shims/dist-artifacts.mjs";
import {installCanonicalPiResolution} from "../shims/pi-payload-loader.mjs";

async function execute(root){
  if(process.cwd()!==root)throw Error("MIRA_PI_PACKAGE_ROOT");
  const repoRoot=fileURLToPath(new URL("../../",import.meta.url));
  const verifiedPi=await verifyPackageHostPi(repoRoot,process.argv[3]);
  installCanonicalPiResolution({repoRoot,verifiedPi});
  const {createAgentSessionServices,createAgentSession,ModelRuntime,SessionManager,SettingsManager}=await import("@earendil-works/pi-coding-agent");
  const {runToolCall}=await import("@earendil-works/pi-agent-core");
  const {controlledLoaderOptions}=await import("./product-session.mjs");
  const {extensions,skills,prompts,request}=JSON.parse(await readFile(join(root,"input.json"),"utf8"));
  const paths=files=>files.map(name=>join(root,"package",name));
  const modelRuntime=await ModelRuntime.create({authPath:join(root,"auth.json"),modelsPath:null,
    allowModelNetwork:false,refreshOnCreate:false});
  const providers=[];
  const register=modelRuntime.registerProvider.bind(modelRuntime);
  modelRuntime.registerProvider=(name,config)=>{register(name,config);providers.push(name)};
  const options={cwd:root,agentDir:join(root,"agent"),modelRuntime,settingsManager:SettingsManager.inMemory()};
  const services=await createAgentSessionServices({...options,resourceLoaderOptions:{
    ...controlledLoaderOptions(),additionalExtensionPaths:paths(extensions),
    additionalSkillPaths:paths(skills),additionalPromptTemplatePaths:paths(prompts)
  }});
  const loader=services.resourceLoader;
  const loaded=loader.getExtensions();
  if(loaded.errors.length || services.diagnostics.some(item=>item.type==="error") ||
     loaded.extensions.length!==extensions.length || loaded.extensions.some(ext=>!paths(extensions).includes(ext.path)))
    throw Error("MIRA_PI_PACKAGE_LOAD");
  const {session}=await createAgentSession({...options,sessionManager:SessionManager.inMemory(root),
    resourceLoader:loader,noTools:"builtin"});
  try{
    const diagnostics=[];
    await session.bindExtensions({onError:()=>diagnostics.push("extension")});
    const runner=session.extensionRunner;
    const names=key=>loaded.extensions.flatMap(ext=>[...ext[key].keys()]);
    if(diagnostics.length)throw Error("MIRA_PI_PACKAGE_START");
    if(request.kind==="load"){
      return names("tools").map(name=>{
        const {description,parameters}=runner.getToolDefinition(name);
        return {name,description,parameters};
      });
    }
    if(request.kind==="inspect"){
      return {providers,tools:names("tools"),commands:names("commands"),hooks:names("handlers"),
        skills:loader.getSkills().skills.map(row=>row.name),prompts:loader.getPrompts().prompts.map(row=>row.name)};
    }
    if(request.kind==="tool" && names("tools").includes(request.name)){
      // Top-level call, not ctx.executeTool (which requires a parent
      // invocation). Use Pi's normal validation, session hooks and result.
      const {assistantMessage,callId}=request;
      const toolCall=assistantMessage.content.find(call=>call.type==="toolCall" &&
        call.id===callId && call.name===request.name);
      if(assistantMessage.role!=="assistant" || !toolCall)throw Error("MIRA_PI_PACKAGE_CALL");
      const {agent}=session;
      agent.state.messages=[assistantMessage];
      const {isError,result}=await runToolCall(toolCall,{tools:agent.state.tools,assistantMessage,
        context:agent.state,beforeToolCall:agent.beforeToolCall,afterToolCall:agent.afterToolCall});
      return {isError,content:result.content};
    }
    if(request.kind==="command" && names("commands").includes(request.name)){
      const command=runner.getCommand(request.name);
      await command.handler(request.args,runner.createCommandContext());
      return {completed:true};
    }
    throw Error("MIRA_PI_PACKAGE_REQUEST");
  }finally{session.dispose()}
}

try{
  const root=process.argv[2];
  const output=JSON.stringify(await execute(root));
  if(Buffer.byteLength(output)>1048576)throw Error("MIRA_PI_PACKAGE_LIMIT");
  await writeFile(join(root,"reply.json"),output,{mode:0o600,flag:"wx"});
  process.exit(0);
}catch{process.exit(1)}
