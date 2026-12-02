import { api } from './api';

// Pasted images (contact notes and the Workshop board). Each is shrunk and re-drawn here before it
// leaves the browser, which also drops hidden photo data such as where it was taken, then stored
// encrypted with the person. Notes refer to it by id; the page loads it from S1 itself.
export const imgSrc = (id: string) => `/api/contacts/images/${id}`;
export const imgTag = (id: string) => `<img data-s1-img="${id}" src="${imgSrc(id)}" alt="Pasted image">`;
const MAX_SIDE = 1600;

// The image on the clipboard, if what's being pasted is one (a screenshot, a copied picture).
export function clipboardImage(data: DataTransfer | null): File | null {
  for (const item of [...(data?.items ?? [])]) if (item.kind === 'file' && /^image\/(png|jpeg|webp|gif|heic|heif)$/i.test(item.type)) return item.getAsFile();
  return null;
}

const toBase64 = (b: Blob) => new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => fail(r.error); r.readAsDataURL(b); });
const draw = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, q));

// Shrinks (longest side 1,600px) and re-draws it, then stores it with the person. Screenshots stay
// sharp (PNG) unless they're big; photos become JPEG.
export async function uploadImage(contactId: string, file: File): Promise<{ id: string; w: number; h: number }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('no canvas');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);   // see-through parts show white (JPEG has no see-through)
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  let blob = file.type === 'image/png' ? await draw(c, 'image/png') : null;
  let mime = 'image/png';
  if (!blob || blob.size > 1_500_000) { blob = await draw(c, 'image/jpeg', 0.85); mime = 'image/jpeg'; }
  if (!blob) throw new Error('could not draw the image');
  if (blob.size > 3 * 1024 * 1024) throw new Error('too big');
  const r = await api<{ id: string }>(`/api/contacts/${contactId}/images`, { method: 'POST', json: { mime, data: await toBase64(blob) } });
  return { id: r.id, w, h };
}
