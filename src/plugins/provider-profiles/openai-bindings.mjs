// MIRA's saved identities stay stable. Only the Pi registry/auth boundary
// distinguishes the API-key provider from canonical subscription Responses.
const prepaid = "openai-prepaid";
export const piProviderId = id => id === "openai-chatgpt" ? "openai" : id === "openai" ? prepaid : id;

export function registerOpenAIConnections(runtime) {
  const stock = runtime.getProvider("openai");
  const models = stock.getAllModels().map(model => ({ ...model, provider: prepaid }));
  const chat = models.filter(model => stock.getModels().some(row => row.id === model.id));
  runtime.registerNativeProvider({ ...stock, auth: { oauth: stock.auth.oauth } });
  runtime.registerNativeProvider({ ...stock, id: prepaid, name: "OpenAI Prepaid API",
    auth: { apiKey: stock.auth.apiKey }, getModels: () => chat, getAllModels: () => models });
}
