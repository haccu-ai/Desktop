// Closed credential boundary shared by the profile and media plugins. A Pi
// adapter alone (e.g. pi-image) is not authority to forward a credential.
const routes = [
  {provider:"openrouter", authMode:"api-key", baseUrl:"https://openrouter.ai/api/v1",
    paths:{"openrouter-images":"images", "openrouter-chat-images":"chat/completions"}}
];

export const knownImageProvider = id => routes.some(route => route.provider === id);

export function imageAccount(profile) {
  return routes.find(route => route.authMode === profile?.authMode &&
    route.baseUrl === profile.baseUrl && !profile.disconnected)?.provider;
}

export function imageEndpoint(model) {
  const route = routes.find(item => item.provider === model?.provider && item.baseUrl === model.baseUrl);
  if (!route || !Object.hasOwn(route.paths,model.api)) return null;
  return route.baseUrl + "/" + route.paths[model.api];
}

export function allowedImageEndpoint(url) {
  return routes.some(route => Object.values(route.paths).some(path => url === route.baseUrl + "/" + path));
}
