import { api, type ImageType, type PhotoAngle } from "@/api";
import { useMocks } from "@/config";

export const RENTAL_PHOTO_ANGLES = ["FRONT", "REAR", "LEFT", "RIGHT"] as const;
export type RentalPhotoAngle = (typeof RENTAL_PHOTO_ANGLES)[number];

export const RENTAL_IMAGE_TYPES: readonly ImageType[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

export function checkRentalPhoto(file: File): string | null {
  if (!(RENTAL_IMAGE_TYPES as readonly string[]).includes(file.type))
    return "Choose a JPEG, PNG or WebP photo.";
  if (file.size === 0) return "That file is empty. Choose another photo.";
  if (file.size > 10 * 1024 * 1024)
    return "That photo is over 10 MB. Choose a smaller one.";
  return null;
}

export class RentalPhotoUploadError extends Error {
  constructor() {
    super("The rental photo could not be uploaded");
    this.name = "RentalPhotoUploadError";
  }
}

/** Uploads to the rental-scoped presigned URL and returns its server-issued key. */
export async function uploadRentalPhoto(
  rentalId: string,
  file: File,
): Promise<string> {
  const presigned = await api.presignRentalPhoto(rentalId, {
    content_type: file.type as ImageType,
  });
  if (useMocks) return presigned.key;

  const form = new FormData();
  for (const [name, value] of Object.entries(presigned.fields))
    form.append(name, value);
  form.append("file", file);
  let response: Response;
  try {
    response = await fetch(presigned.url, {
      method: "POST",
      body: form,
      credentials: "omit",
    });
  } catch {
    throw new RentalPhotoUploadError();
  }
  if (!response.ok) throw new RentalPhotoUploadError();
  return presigned.key;
}

export type RentalPhotoFiles = Partial<Record<PhotoAngle, File>>;
