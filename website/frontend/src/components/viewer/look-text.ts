import type { ShowcaseCar } from "@/api";
import { CLASS_NAME } from "@/components/home/classes";

export type CarLook = Pick<
  ShowcaseCar,
  "look_code" | "paint_color" | "condition"
>;

const PAINT: Record<ShowcaseCar["paint_color"], string> = {
  white: "White",
  silver: "Silver",
  black: "Black",
  grey: "Grey",
  red: "Red",
  blue: "Blue",
};

const CONDITION: Record<ShowcaseCar["condition"], string> = {
  like_new: "Like new",
  some_wear: "Some wear",
  rough: "Rough",
};

export const paintText = (c: CarLook) => PAINT[c.paint_color];
export const conditionText = (c: CarLook) => CONDITION[c.condition];

/** Text for a chip: colour and condition in words, never colour alone. */
export const chipText = (c: CarLook & { plate: string }) =>
  `${c.plate} · ${paintText(c)} · ${conditionText(c)}`;

/** Alt text for the 3D model. */
export function modelAlt(c: CarLook & Pick<ShowcaseCar, "vehicle_class">) {
  return `3D model of a ${paintText(c).toLowerCase()} ${CLASS_NAME[c.vehicle_class]}, ${conditionText(c).toLowerCase()}`;
}
