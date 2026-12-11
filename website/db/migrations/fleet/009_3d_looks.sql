-- 3D sample cars: how a car looks in the showcase. Display only: never read by pricing or availability rules.
-- NULL for cars staff create later (they have no 3D model). Set by migration only: the
-- fleet.vehicle.upserted event does not carry these columns, so nothing overwrites them.
ALTER TABLE fleet.vehicles
  ADD COLUMN look_code   text,
  ADD COLUMN paint_color text,
  ADD COLUMN condition   text;
ALTER TABLE fleet.vehicles
  ADD CONSTRAINT vehicles_look_code_check
    CHECK (look_code IS NULL OR look_code IN ('sedan-black-like_new','sedan-blue-rough','sedan-red-some_wear','sedan-silver-like_new','sedan-silver-some_wear','sedan-white-like_new','sedan-white-some_wear','suv-black-some_wear','suv-blue-like_new','suv-grey-like_new','suv-red-some_wear','suv-silver-some_wear','suv-white-like_new','suv-white-rough','van-black-like_new','van-blue-some_wear','van-grey-some_wear','van-silver-like_new','van-white-like_new','van-white-rough','van-white-some_wear')),
  ADD CONSTRAINT vehicles_paint_color_check
    CHECK (paint_color IS NULL OR paint_color IN ('white','silver','black','grey','red','blue')),
  ADD CONSTRAINT vehicles_condition_check
    CHECK (condition IS NULL OR condition IN ('like_new','some_wear','rough'));
