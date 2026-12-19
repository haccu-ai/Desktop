// Keep archive save and optional launch under the same retained file action.
export async function handoffArchive({selection, artifact, fileName, owner, action, nativeFiles, artifacts, live}) {
  if (selection.destination === "system") {
    await artifacts.extendHandoff(artifact.id);
    return {export:{downloadUrl:artifact.downloadUrl,fileName}};
  }
  let savedAs = false;
  if (selection.saveAs) {
    savedAs = (await nativeFiles.saveArtifact({ action, artifactId: artifact.id, fileName, signal: action.signal }))?.savedAs !== false;
    if (savedAs) await artifacts.extendHandoff(artifact.id);
  }
  if (selection.destination) {
    if (selection.saveAs && !savedAs) return {export:{fileName,savedAs}};
    try {
      const result = await nativeFiles.shareFile({action,artifactId:artifact.id,fileName,destination:selection.destination,subject:owner.name,signal:action.signal});
      return {export:{fileName,shared:result.handedOff,savedAs}};
    } catch (error) {
      const uncertain = Boolean(error?.dispatched || error?.physicalSettlement || error?.code === "MIRA_DESKTOP_HANDOFF_UNCERTAIN");
      if (!savedAs && !(selection.destination === "sheet" && uncertain)) throw error;
      action.assertCurrent();
      live();
      return {export:{fileName,shared:false,savedAs,uncertain}};
    }
  }
  return Object.freeze({ export: Object.freeze({ downloadUrl: artifact.downloadUrl, fileName, savedAs }) });
}
