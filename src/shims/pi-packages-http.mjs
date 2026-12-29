import {handleCatalog} from "./catalog-http.mjs";

// A user can choose a folder, not submit a path or a command. Approval is
// single-use and bound to the package inspected via the native picker.
const actions=new Map([["pick",[]],["approve",["token"]],["load",["id"]],["stop",["id"]],["remove",["id"]]]);
export function handlePackages(req,res,context){
  return handleCatalog(req,res,context,actions,context.catalog,(value,signal)=>{
    if(req.headers["x-ui-action"]!==value.kind ||
       actions.get(value.kind).some(key=>typeof value[key]!=="string" || !value[key]))throw Error("MIRA_CATALOG_INVALID");
    return context.catalog.update(value,signal);
  });
}
