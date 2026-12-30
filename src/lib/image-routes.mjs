// Closed credential boundary shared by the profile and media plugins. A Pi
// adapter alone (e.g. pi-image) is not authority to forward a credential.
const routes = [
  {provider:"openrouter", authMode:"api-key", baseUrl:"https://openrouter.ai/api/v1",
    paths:{"openrouter-images":"images", "openrouter-chat-images":"chat/completions"}}
];

export const knownImageProvider = id => ["openai","openai-compatible"].includes(id) || routes.some(route => route.provider === id);

export function imageAccount(profile) {
  if (!profile || profile.disconnected) return;
  if (profile.id==="openai" && (!profile.authMode || profile.authMode==="api-key") && !profile.baseUrl && profile.models?.some(m=>m.generation)) return "openai";
  if (profile.id?.startsWith("mira-compatible-") && ["api-key","none"].includes(profile.authMode) &&
      profile.baseUrl && profile.models?.some(m=>m.generation) && profile.baseUrl!==routes[0].baseUrl) return "openai-compatible";
  return routes.find(route => route.authMode === profile?.authMode &&
    route.baseUrl === profile.baseUrl && !profile.disconnected)?.provider;
}

export function imageEndpoint(model) {
  if (sdkImage(model)) return model.baseUrl.replace(/\/$/,"") + "/images/generations";
  const route = routes.find(item => item.provider === model?.provider && item.baseUrl === model.baseUrl);
  if (!route || !Object.hasOwn(route.paths,model.api)) return null;
  return route.baseUrl + "/" + route.paths[model.api];
}

export function allowedImageEndpoint(url) {
  return routes.some(route => Object.values(route.paths).some(path => url === route.baseUrl + "/" + path));
}

// Only mint SDK routes from a provider-owned inventory, never renderer input.
const sdkModels = new WeakSet();
export const sdkImage = model => sdkModels.has(model);
export function accountImages(profile, catalogue) {
  const provider = imageAccount(profile);
  if (!provider) return [];
  if (provider === "openrouter") return catalogue.filter(m=>m.provider===provider && imageEndpoint(m));
  const baseUrl = provider==="openai" ? "https://api.openai.com/v1" : profile.baseUrl;
  return profile.models.filter(row=>row.generation===true).map(({id,name})=>{
    const model=Object.freeze({id,name,provider,baseUrl,authMode:profile.authMode,api:"openai-images"});
    sdkModels.add(model);
    return model;
  });
}
