import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";

// Ask Pi whether even a two-token reply could fit in a blank conversation.
// This is an explanation, not another admission rule or a copied safety margin.
export function singleTokenContext(contextWindow) {
  return contextWindow > 0 && clampMaxTokensToContext({contextWindow}, {messages:[]}, 2) === 1;
}
