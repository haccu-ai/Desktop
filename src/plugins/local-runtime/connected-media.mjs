export function localMediaOperations(router, withTargetUse) {
  return {
    async describeConnectedMedia(items, signal) {
      if (!items.some(row => row.target.provider === "local-runtime")) return items;
      const records = await router.models({signal});
      return items.map(row => row.target.provider === "local-runtime"
        ? {...row, audio:records.find(record => record.id === row.target.model)?.architecture?.input_modalities?.includes("audio") === true}
        : row);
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
