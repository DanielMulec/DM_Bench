/** A file a journey hands the page, as the system's picker, clipboard or a drag from the Finder does. */
export interface FileHanded {
  readonly name: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** The type the system names the file with; none, as for a file it cannot tell. */
  readonly type?: string;
}

/** What a paste or a drop carries: these files, and this text. */
export const dataCarrying = (files: ReadonlyArray<FileHanded>, plain?: string) => {
  const data = new DataTransfer();
  for (const { bytes, name, type } of files) {
    data.items.add(new File([bytes], name, type === undefined ? undefined : { type }));
  }
  if (plain !== undefined) {
    data.setData("text/plain", plain);
  }
  return data;
};

/** Bytes of that size that begin as a PNG's do, followed by zeros, which a browser draws as the PNG alone. */
export const pngOfSize = (
  size: number,
  png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
) => {
  const bytes = new Uint8Array(size);
  bytes.set(png);
  return bytes;
};
