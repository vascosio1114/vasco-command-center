import sharp from 'sharp';

/** Source artwork for every app icon: the Vasco OS icon at the repo root. */
const SOURCE_ICON_PATH = 'VascoOS.png';

/** Resizes the Vasco OS icon to a square PNG buffer of the given edge length, keeping its transparency. */
export async function renderPng(entrySize) {
  return sharp(SOURCE_ICON_PATH)
    .resize(entrySize, entrySize, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
}
