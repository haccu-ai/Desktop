(() => {
  const browserPathEncodedId = (value) => typeof value === "string" ? `s:${value}` : Number.isSafeInteger(value) ? `n:${value}` : null;
  globalThis.__miraPersistedBrowserReceipt = async function(snapshot, coordinatorId, originalFetch) {
    if (!snapshot || typeof coordinatorId !== "string" || !coordinatorId) return;
    const deadline = Date.now() + 5_000;
    while (Date.now() <= deadline) {
      const anchored = await new Promise((resolve) => {
        const open = indexedDB.open("LlamaUi");
        open.onerror = () => resolve(false);
        open.onsuccess = () => {
          const database = open.result;
          let transaction;
          try { transaction = database.transaction(["conversations", "messages"], "readonly"); }
          catch { database.close(); resolve(false); return; }
          const conversation = transaction.objectStore("conversations").get(snapshot.conversationId);
          const messages = transaction.objectStore("messages").getAll();
          transaction.onerror = () => { database.close(); resolve(false); };
          transaction.oncomplete = () => {
            database.close();
            const output = messages.result.find((record) => browserPathEncodedId(record?.id) === snapshot.outputAssistantId);
            const parent = messages.result.find((record) => browserPathEncodedId(record?.id) === snapshot.receiptParentId);
            resolve(Boolean(conversation.result && output && parent && browserPathEncodedId(output.parent) === snapshot.receiptParentId && (!Object.hasOwn(parent, "children") || (Array.isArray(parent.children) ? parent.children : []).filter((child) => browserPathEncodedId(child) === snapshot.outputAssistantId).length === 1)));
          };
        };
      });
      if (anchored) {
        const response = await originalFetch("/_runtime/browser/pi-correlation/receipt", {
          method: "POST",
          headers: { "content-type": "application/json", accept:"application/vnd.haccu.checkpoint+json" },
          body: JSON.stringify({ version: 1, snapshotId: snapshot.snapshotId, coordinatorId, conversationId: snapshot.conversationId, triggerUserId: snapshot.triggerUserId, outputAssistantId: snapshot.outputAssistantId, receiptParentId: snapshot.receiptParentId })
        }).catch(() => null);
        if (response?.status === 200 && await saveCheckpoint(snapshot,response)) return;
        if (response?.status === 204 || response?.status === 409) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };


  // The stock JSONL exporter and HACCU backup both preserve message fields.
  // Recheck the exact anchor in the same transaction as the metadata write.
  async function saveCheckpoint(snapshot,response) {
    try {
      const {summary} = await response.json();
      if (typeof summary !== "string" || !summary.trim() || summary.length > 65536) return false;
      const encoded = snapshot.outputAssistantId;
      const id = encoded.startsWith("s:") ? encoded.slice(2) : Number(encoded.slice(2));
      await new Promise((resolve,reject) => {
        const open = indexedDB.open("LlamaUi");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          try {
            const tx = db.transaction("messages","readwrite");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            const store = tx.objectStore("messages");
            const request = store.get(id);
            request.onsuccess = () => {
              const row = request.result;
              if (row?.role === "assistant" && row.convId === snapshot.conversationId &&
                  browserPathEncodedId(row.parent) === snapshot.receiptParentId && !row.miraHandover)
                store.put({...row,miraHandover:summary});
            };
          } catch (err) { reject(err); } finally { db.close(); }
        };
      });
      return true;
    } catch { return false; /* Optional export metadata cannot invalidate a delivered reply. */ }
  }
  globalThis.__miraPersistedBrowserReceipt.saveCheckpoint = saveCheckpoint;
})();
