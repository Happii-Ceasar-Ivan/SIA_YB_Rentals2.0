"use client";

import { Field } from "@/components/you/Field";
import {
  RENTAL_IMAGE_TYPES,
  RENTAL_PHOTO_ANGLES,
  type RentalPhotoAngle,
  type RentalPhotoFiles,
} from "./rental-photo-upload";

export function RentalPhotoFields({
  files,
  errors,
  onChange,
  heading = "Vehicle photos",
}: {
  files: RentalPhotoFiles;
  errors: Record<string, string>;
  onChange: (angle: RentalPhotoAngle, file: File | undefined) => void;
  heading?: string;
}) {
  return (
    <section className="desk-section" aria-labelledby="desk-rental-photos">
      <h2 id="desk-rental-photos">{heading}</h2>
      <p>Take one clear photo of each side of the car.</p>
      <div className="desk-photo-grid">
        {RENTAL_PHOTO_ANGLES.map((angle) => (
          <Field
            key={angle}
            label={`${angle[0]}${angle.slice(1).toLowerCase()} photo`}
            name={`photo_${angle.toLowerCase()}`}
            type="file"
            accept={RENTAL_IMAGE_TYPES.join(",")}
            required
            hint={files[angle] ? "Photo selected" : undefined}
            error={errors[`photo_${angle}`]}
            onChange={(event) => onChange(angle, event.target.files?.[0])}
          />
        ))}
      </div>
    </section>
  );
}
