import { api, type ImageType } from "@/api";
import { useMocks } from "@/config";

// Licence photo upload (D-22). Spec limits: JPEG, PNG or WebP, 1 byte to 5 MB. The
// checks here are a convenience; the storage policy and POST /licences enforce them.
export const LICENCE_TYPES: readonly ImageType[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];
export const LICENCE_MAX_BYTES = 5 * 1024 * 1024;

export function checkLicenceFile(file: File): string | null {
  if (!(LICENCE_TYPES as readonly string[]).includes(file.type))
    return "Choose a JPEG, PNG or WebP photo.";
  if (file.size === 0) return "That file is empty. Choose another photo.";
  if (file.size > LICENCE_MAX_BYTES)
    return "That photo is over 5 MB. Choose a smaller one.";
  return null;
}

export class UploadError extends Error {
  constructor() {
    super("The photo could not be uploaded");
    this.name = "UploadError";
  }
}

/**
 * POST /uploads/presigned-url, then the multipart POST straight to the storage URL
 * (every returned field first, the file last as `file`). Returns the key for
 * POST /licences. The storage answer is never read: a 2xx means stored. Under the mock
 * there is no storage, so the second step is skipped. Nothing here logs or keeps the file.
 */
export async function uploadLicenceImage(file: File): Promise<string> {
  const presigned = await api.presignUpload({
    kind: "licence",
    content_type: file.type as ImageType,
  });
  if (useMocks) return presigned.key;
  const form = new FormData();
  for (const [name, value] of Object.entries(presigned.fields))
    form.append(name, value);
  form.append("file", file);
  let res: Response;
  try {
    res = await fetch(presigned.url, {
      method: "POST",
      body: form,
      credentials: "omit",
    });
  } catch {
    throw new UploadError();
  }
  if (!res.ok) throw new UploadError();
  return presigned.key;
}
