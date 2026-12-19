// Pinned stock transport formatting only. No effects, model calls or artifact grants.
const invalid = () => { throw new Error('MIRA_TOOL_RESPONSE_INVALID'); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bounded = text => {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 32 * 1024 * 1024) invalid();
  return text;
};
export function stockServerResult(response) {
  if (!object(response)) invalid();
  if (Object.hasOwn(response,'error')) return Object.freeze({rawResult:bounded(String(response.error)),isError:true});
  if (Object.hasOwn(response,'plain_text_response')) return Object.freeze({rawResult:bounded(String(response.plain_text_response)),isError:false});
  return Object.freeze({rawResult:bounded(JSON.stringify(response)),isError:false});
}
function formatPart(part) {
  if (!object(part)) invalid();
  if (part.type === 'text' && part.text) return part.text;
  if (part.type === 'image' && part.data) return `data:${part.mimeType ?? 'image/png'};base64,${part.data}`;
  if (part.type === 'resource' && part.resource) {
    if (part.resource.text) return part.resource.text;
    if (part.resource.blob) return part.resource.blob;
    return JSON.stringify(part.resource);
  }
  if (part.data && part.mimeType) return `data:${part.mimeType};base64,${part.data}`;
  return JSON.stringify(part);
}
export function stockMcpResult(response) {
  if (!object(response) || (response.isError !== undefined && typeof response.isError !== 'boolean')) invalid();
  let rawResult = '';
  if (Array.isArray(response.content)) {
    rawResult = response.content.map(formatPart).filter(Boolean).join('\n');
    if (!rawResult && response.structuredContent && typeof response.structuredContent === 'object') rawResult = JSON.stringify(response.structuredContent);
  }
  return Object.freeze({rawResult:bounded(rawResult),isError:response.isError ?? false});
}
