export function localMediaOperations(router, withTargetUse) {
  return {
    async describeConnectedMedia(items, signal) {
      if (!items.some(row => row.target.provider === "local-runtime")) return items;
      // Inventory is read-only. Exclude sleeping or missing targets rather than
      // waking a model or hiding healthy hosted choices when llama is restarting.
      let records;
      try { records = await router.models({signal}); }
      catch (error) {
        signal?.throwIfAborted();
        if (error?.name === "AbortError") throw error;
        records = [];
      }
      signal?.throwIfAborted();
      return items.flatMap(row => {
        if (row.target.provider !== "local-runtime") return [row];
        const record = records.find(item => item.id === row.target.model);
        if (record?.status?.value !== "loaded") return [];
        const modes = record.architecture?.input_modalities;
        return [{...row, audio:Array.isArray(modes) && modes.includes("audio")}];
      });
    },
    completeImage(identity, context, options, streamImage) {
      return withTargetUse({identity}, options.signal, facts => {
        if (!facts.model.input.includes("image")) throw new Error("MIRA_ROLE_UNAVAILABLE");
        return streamImage({model:facts.model, context, options:{...options, signal:facts.signal, apiKey:router.bearer}});
      });
    },
    transcribe(identity, form, signal, read) {
      return withTargetUse({identity}, signal, async facts => {
        form.set("model", facts.model.id);
        const response = await router.publicRequest("/v1/audio/transcriptions", {method:"POST", body:form,
          headers:{authorization:"Bearer " + router.bearer}, redirect:"error", timeout:false, signal:facts.signal || signal});
        if (!response.ok) { await response.body?.cancel(); throw new Error("MIRA_MEDIA_ASR_RESPONSE_INVALID"); }
        return read(response);
      });
    }
  };
}
