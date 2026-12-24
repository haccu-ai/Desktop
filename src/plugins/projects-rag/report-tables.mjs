// A column sum is a derived arithmetic check, not a claim about what
// belongs in a total. Keep the full passage and its original source ID.
// Accept only small, unambiguous two-column counts, never guessed units,
// subtotals, missing values, percentages or cross-source combinations.
export function tableChecks(evidence,aim) {
  if (!/\b(?:combined|sum|total|altogether|how many)\b/i.test(aim)) return [];
  const words=new Set(aim.toLowerCase().match(/\p{L}+/gu)??[]);
  const checks=[];
  let remaining=2000;
  for (const {source,text} of evidence) {
    if (!text.includes("\t") || text.length>remaining) continue;
    const lines=text.trimEnd().split(/\r?\n/);
    const start=lines.findIndex(line=>line.includes("\t"));
    if (start<0 || lines.length-start<3) continue;
    const [columns,...rows]=lines.slice(start).map(line=>line.split("\t").map(cell=>cell.trim()));
    if (columns.length!==2 || !columns.every(Boolean) || !/^\p{L}[\p{L} ]*$/u.test(columns[1])) continue;
    const header=columns[1].toLowerCase();
    if (/\b(?:average|mean|median|percent|percentage|rate|ratio|year|id|score|price|rank)s?\b/.test(header)) continue;
    if (![header,header.replace(/s$/,""),header.replace(/es$/,"")].some(word=>words.has(word))) continue;
    if (rows.some(row=>row.length!==2 || !row[0] || /\b(?:totals?|subtotals?|sum|average|overall|all|combined)\b/i.test(row[0]) ||
        !/^(?:0|[1-9]\d{0,11})$/.test(row[1]))) continue;
    if (new Set(rows.map(row=>row[0].toLowerCase())).size!==rows.length) continue;
    const counts=rows.map(row=>Number(row[1]));
    const calculation=counts.join(" + ")+" = "+counts.reduce((sum,n)=>sum+n,0);
    const check={source,calculation:columns[1]+": "+calculation+" ["+source+"]"};
    const size=JSON.stringify(check).length;
    if (size<=remaining) { checks.push(check); remaining-=size; }
  }
  return checks;
}
