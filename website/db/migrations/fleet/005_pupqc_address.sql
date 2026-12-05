-- The QC branch is PUPQC Campus Hub. The B2 seed used a sample address and pin (Timog Avenue). Correct values:
-- Don Fabian Street, Barangay Commonwealth, Quezon City 1121 (PUP Quezon City, OpenStreetMap relation 12367247,
-- pin 14.6998, 121.0820). Only the untouched sample row is changed, so a value set later by staff is never overwritten.
UPDATE fleet.branches
   SET address = 'Don Fabian Street, Barangay Commonwealth, 1121', lat = 14.6998, lng = 121.0820
 WHERE code = 'QC' AND address = 'G/F Sample Plaza, Timog Avenue, Diliman';
