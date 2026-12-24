import { imageEndpoint } from "../../lib/image-routes.mjs";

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
      const owner = owners.get(model);
      if (!owner || !imageEndpoint(model)) throw new Error("MIRA_IMAGE_ROLE_STALE");
      return owner.generateImages(model, context, options);
    }
  });
}
