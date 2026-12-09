import type { Volume } from "../intake/volume.js";
import { passportForRead, origins } from "./archive.js";

export function citedRecords(input: unknown, item: string, volumes: Volume[]) {
  const { body } = passportForRead(input);
  return origins(input,item).map(origin=>{
    const expected = body.evidence.find(row=>row.file===origin.file);
    const volume = volumes.find(row=>row.file===origin.file);
    if (!expected || !volume?.complete || expected.sha256!==volume.sha256) {
      throw new Error("different or missing original: "+origin.file);
    }
    const proof = volume.items.find(row=>row.origin.offset===origin.offset && row.origin.end===origin.end);
    if (!proof || proof.origin.digest!==origin.digest || proof.origin.supplier!==origin.supplier ||
      proof.origin.editorialVolume!==origin.editorialVolume) {
      throw new Error("record range differs from signed evidence");
    }
    return {
      kind:proof.kind,
      record:proof.value,
      origin,
      source:volume.sha256,
    };
  });
}
