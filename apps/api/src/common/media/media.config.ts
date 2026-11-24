import { join } from 'node:path';

// P5-B05 / PR4-03: S3-free local media storage.
// Uploads land under <cwd>/uploads (typically apps/api/uploads) and are
// statically served by main.ts at /uploads/... outside the /api/v1 router.
export const UPLOADS_ROOT = join(process.cwd(), 'uploads');
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB
// Never trust the client-provided filename: the extension is derived solely
// from the declared mimetype. Anything else is rejected with 400.
export const MEDIA_MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};
