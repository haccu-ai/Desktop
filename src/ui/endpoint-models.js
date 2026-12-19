// Use one discovery and selection path wherever the user chooses an endpoint model.
const order = new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});
export const byModelName = (left,right) => order.compare(left.name || left.id,right.name || right.id);
export async function endpointModels(api,id) {
  const models = await api("/_runtime/models/providers/"+encodeURIComponent(id)+"/choices");
  return models.sort(byModelName);
}
export function admitModel(api,id,model,context = "auto") {
  return api("/_runtime/models/providers/"+encodeURIComponent(id)+"/choose-model",
    {method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({model,context})});
}
