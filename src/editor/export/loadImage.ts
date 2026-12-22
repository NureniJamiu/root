/** Fetch an image and redraw it as a PNG Word can show, scaled to the page. */

import type { LoadedImage } from './docx';

/** Widest an image is placed in a Word page, in pixels (about the text width). */
const DOCX_IMAGE_MAX_WIDTH = 600;

export async function loadExportImage(src: string): Promise<LoadedImage | null> {
  const response = await fetch(src, { credentials: 'include' });
  if (!response.ok) return null;
  const bitmap = await createImageBitmap(await response.blob());
  const scale = Math.min(1, DOCX_IMAGE_MAX_WIDTH / bitmap.width);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return png ? { data: await png.arrayBuffer(), type: 'png', width, height } : null;
}
