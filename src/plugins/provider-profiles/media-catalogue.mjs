import ui from "../../../config/ui-text.json" with {type:"json"};
import { hasAmbientOpenAIHeaders, piProviderId } from "./openai-bindings.mjs";
// The standard OpenAI list supplies IDs, not endpoints. Intersect its live
// paid account list with the pinned SDK's endpoint types. Never infer from a
// substring, forward OAuth, or apply these IDs to lookalike servers.
const images = new Set(["gpt-image-1","gpt-image-1-mini","gpt-image-1.5","gpt-image-2","gpt-image-2-2026-04-21",
  "gpt-image-2.5-sunburst","gpt-image-2.5-flare","gpt-image-2.5-sunburst-2026-09-08","gpt-image-2.5-flare-2026-09-08",
  "gpt-image-2.6-sunburst","gpt-image-2.6-flare"]);
export const paidTranscription = id => id === "gpt-transcribe";
export function apiMedia(ids) {
  return [...ids].filter(id=>images.has(id)||paidTranscription(id)).map(id=>Object.freeze({
    id, name:id, input:Object.freeze([]), ...(images.has(id)?{generation:true}:{transcription:true})
  }));
}

export async function paidImageCredential(runtime,fixed,{profileId,expectedRevision,signal}) {
  if (profileId!=="openai" || hasAmbientOpenAIHeaders()) throw new Error("PROVIDER_IMAGE_BINDING_UNAVAILABLE");
  const use=fixed.acquireUse(profileId,expectedRevision);
  try {
    const combined=signal ? AbortSignal.any([use.signal,signal]) : use.signal;
    const grant=await runtime.getAuth(piProviderId(profileId),{signal:combined});
    combined.throwIfAborted();use.assertCurrent();
    if (!grant?.auth.apiKey?.trim() || grant.source==="OAuth" ||
      grant.auth.baseUrl && grant.auth.baseUrl!=="https://api.openai.com/v1") throw new Error("PROVIDER_IMAGE_BINDING_UNAVAILABLE");
    return Object.freeze({...use,signal:combined,auth:{apiKey:grant.auth.apiKey},
      assertCurrent(){combined.throwIfAborted();use.assertCurrent();},release:()=>use.release()});
  } catch(error) { use.release();throw error; }
}

export const fixedMediaNames=Object.freeze({
  "openai-chatgpt":ui.modelProviders.chatGpt, "openai-codex":ui.modelProviders.codex,
  openai:ui.modelProviders.openAi, anthropic:ui.modelProviders.anthropic
});
