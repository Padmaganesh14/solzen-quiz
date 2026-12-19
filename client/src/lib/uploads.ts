import { MAX_PDF_MB, MAX_PHOTOS } from '@portal/shared';
import { ApiError } from './api';

/** For file inputs that take one PDF or Word file, or photos of textbook pages. */
export const UPLOAD_ACCEPT = 'application/pdf,.pdf,.docx,image/jpeg,image/png';
const MAX_BYTES = MAX_PDF_MB * 1024 * 1024;
/** The longest side the server keeps; sending more only costs mobile data. */
const MAX_SIDE = 2400;

export const isPhoto = (f: File) => /^image\/(jpeg|png)$/.test(f.type) || /\.(jpe?g|png)$/i.test(f.name);
const isDocument = (f: File) => /\.(pdf|docx)$/i.test(f.name) || f.type === 'application/pdf';

/** Why these files can't be uploaded together, or null when they can. */
export function uploadProblem(files: File[]): string | null {
  if (files.length && files.every(isPhoto)) return files.length > MAX_PHOTOS ? `Choose up to ${MAX_PHOTOS} photos` : null;
  if (files.length !== 1 || !isDocument(files[0])) return 'Choose one PDF or Word (.docx) file, or JPG or PNG photos';
  return files[0].size > MAX_BYTES ? `Files can be up to ${MAX_PDF_MB} MB` : null;
}

/** Shrinks a phone photo, keeping it upright. Falls back to the original where the browser can't. */
async function shrink(photo: File): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return photo;
  try {
    const image = await createImageBitmap(photo);
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    return small && small.size < photo.size ? small : photo;
  } catch {
    return photo;
  }
}

/** The request body for `POST /teacher/materials`. */
export async function uploadBody(files: File[], fields: { title?: string; subjectName?: string }): Promise<FormData> {
  const problem = uploadProblem(files);
  if (problem) throw new ApiError(400, 'INVALID_UPLOAD', problem);
  const body = new FormData();
  if (isPhoto(files[0])) {
    // One at a time: several full-size photos open at once can exhaust a phone's memory.
    for (const f of files) body.append('photos', await shrink(f), f.name);
  } else body.append('file', files[0]);
  for (const [name, value] of Object.entries(fields)) if (value) body.append(name, value);
  return body;
}
