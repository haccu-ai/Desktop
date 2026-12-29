// A failed browser connection isn't evidence of an OAuth requirement.
// Only retry initialization, never a tool call. No stored credentials,
// registration, OAuth callback or native browser during this check.
import {McpClient,StreamableHttpTransport} from "@earendil-works/pi-mcp";
import {discoverOAuthServerInfo,parseWwwAuthenticate} from "@earendil-works/pi-mcp/oauth";
import {endpoint} from "./connection.mjs";
import {secureAddress} from "./oauth.mjs";

export async function checkChallenge(url,signal){
  const serverUrl=endpoint({id:"discovery",url});
  const client=new McpClient({name:"HACCU",version:"1.0.0",connectTimeoutMs:8000});
  let challenge;
  const request=(target,init)=>fetch(secureAddress(target),{...init,redirect:"error",
    signal:AbortSignal.any([signal,init?.signal].filter(Boolean))});
  try{
    await client.connect(new StreamableHttpTransport({url:serverUrl,openGetStream:false,
      maxMessageBytes:1048576,fetch:request,authProvider:{
        async token(){},
        async onUnauthorized({response}){
          const header=response.headers.get("www-authenticate");
          if(response.status===401 && /^Bearer(?:\s|$)/i.test(header??""))
            challenge=parseWwwAuthenticate(header);
          throw Error("MIRA_MCP_CHALLENGE");
        }
      }}));
  }catch{signal.throwIfAborted()}
  finally{await client.close().catch(()=>{})}
  if(!challenge)return {signIn:false};
  try{
    const {authorizationServerMetadata:issuer}=await discoverOAuthServerInfo(serverUrl,{
      resourceMetadataUrl:challenge.resourceMetadataUrl,fetch:request,signal
    });
    if(!issuer?.authorization_endpoint || !issuer.token_endpoint)return {signIn:false};
    secureAddress(issuer.authorization_endpoint);
    secureAddress(issuer.token_endpoint);
    if(issuer.registration_endpoint)secureAddress(issuer.registration_endpoint);
    return {signIn:true,needsClientId:!issuer.registration_endpoint};
  }catch{signal.throwIfAborted();return {signIn:false}}
}
