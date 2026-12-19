export const handleReportUsageHttp = async (req, res, url, { port, guard, send, generateReport, replyUsage }) => {
  if (url.pathname === "/_runtime/reports" && req.method === "POST") {
    guard(req);
    if (req.headers.origin !== "http://127.0.0.1:"+port) { send(res,403,"Forbidden"); return true; }
    const controller = new AbortController();
    res.once("close",() => controller.abort());
    const chunks = []; let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 65536) { send(res,413,"Select fewer passages."); return true; }
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const result = await generateReport(body,controller.signal);
    send(res,200,JSON.stringify(result),{"content-type":"application/json","cache-control":"no-store"});
    return true;
  }
  if (url.pathname === "/_runtime/reply-usage" && req.method === "GET") {
    guard(req);
    const chat = url.searchParams.get("chat"), row = url.searchParams.get("row");
    if (!chat || chat.length > 512 || !row || row.length > 512) { send(res,400,"Invalid reply"); return true; }
    send(res,200,JSON.stringify(replyUsage(chat,row)),{"content-type":"application/json","cache-control":"no-store"});
    return true;
  }
  return false;
};
