// Browser counterpart of api/_canvas.js (same exports).

export async function getCanvas() {
  return {
    create(w, h) {
      return Object.assign(document.createElement("canvas"), { width: w, height: h });
    },
    async encode(canvas, mime, quality) {
      const blob = await new Promise((done) => canvas.toBlob(done, mime, quality && quality / 100));
      if (!blob) throw new Error("Canvas could not be encoded");
      return new Uint8Array(await blob.arrayBuffer());
    },
    decode: (bytes) => createImageBitmap(new Blob([bytes]), { imageOrientation: "none" }),
    pdfjsOptions: {}
  };
}
