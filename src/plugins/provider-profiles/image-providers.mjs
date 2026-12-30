import { openAIClient } from "./account-models.mjs";
import { sdkImage, imageEndpoint } from "../../lib/image-routes.mjs";

// Keep Pi's model and generator together. Never accept a URL or a model
// supplied by the renderer. Pi constructs the request and parses the result.
export function imageProviders(providers) {
  const owners = new Map();
  for (const [id, provider] of Object.entries(providers)) {
    if (typeof provider?.generateImages !== "function") continue;
    for (const model of provider.getAllModels()) {
      if (model.type === "image" && model.provider === id && imageEndpoint(model)) owners.set(model, provider);
    }
  }
  return Object.freeze({
    getModels: () => [...owners.keys()],
    generateImages(model, context, options) {
      if (sdkImage(model)) return sdkGenerate(model, context, options);
      const owner = owners.get(model);
      if (!owner || !imageEndpoint(model)) throw new Error("MIRA_IMAGE_ROLE_STALE");
      return owner.generateImages(model, context, options);
    }
  });
}

// Translate the existing size presets to SDK pixel dimensions. Keep both
// axes divisible by 16 and within the documented 655360..8294400 area.
function dimensions({aspectRatio,size}) {
  if (!size && !aspectRatio) return {};
  const [w,h]={
    "1:1":[[1024,1024],[2048,2048],[2880,2880]],
    "4:3":[[1024,768],[2048,1536],[3264,2448]],
    "16:9":[[1280,720],[2048,1152],[3840,2160]],
    "9:16":[[720,1280],[1152,2048],[2160,3840]]
  }[aspectRatio ?? "1:1"][{"1K":0,"2K":1,"4K":2}[size ?? "1K"]];
  return {size:w+"x"+h};
}

// Pi 1.11 has no OpenAI Images transport. Keep the SDK behind the same
// one-effect fetch guard and return only inline bytes to the raster validator.
async function sdkGenerate(model,{input},options) {
  if (input.length !== 1 || input[0].type !== "text") throw new Error("MIRA_IMAGE_INPUT_INVALID");
  const client=openAIClient({maxRetries:0,fetch:options.fetch,logLevel:"off",fetchOptions:{redirect:"error"}},
    {baseURL:model.baseUrl,authMode:model.authMode}, {auth:{...options,baseUrl:model.baseUrl}});
  const reply=await client.images.generate({model:model.id,prompt:input[0].text,n:1,...dimensions(options),
    ...(model.provider==="openai-compatible"?{response_format:"b64_json"}:{output_format:"png"})},
    {signal:options.signal,timeout:options.timeoutMs});
  if (!Array.isArray(reply.data) || reply.data.length!==1 || !reply.data[0]?.b64_json) throw new Error("MIRA_IMAGE_RESULT_INVALID");
  const data=reply.data[0].b64_json;
  if(typeof data!=="string" || data.length>89478488) throw new Error("MIRA_IMAGE_RESULT_INVALID");
  const type=options.inspectRaster(Buffer.from(data,"base64"))?.type;
  if(!["png","jpg","webp"].includes(type)) throw new Error("MIRA_IMAGE_FORMAT_UNSUPPORTED");
  return {api:model.api,model:model.id,provider:model.provider,stopReason:"stop",
    output:[{type:"image",data,mimeType:type==="jpg"?"image/jpeg":"image/"+type}]};
}
