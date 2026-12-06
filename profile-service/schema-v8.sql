ALTER TABLE paintshop_designs ADD COLUMN vehicle TEXT NOT NULL DEFAULT 'alpine';
ALTER TABLE paintshop_designs ADD COLUMN number_position TEXT NOT NULL DEFAULT 'roof';

ALTER TABLE paintshop_active RENAME TO paintshop_active_alpine;
CREATE TABLE paintshop_active (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    vehicle TEXT NOT NULL,
    design_id TEXT NOT NULL REFERENCES paintshop_designs(id) ON DELETE CASCADE,
    paint TEXT NOT NULL,
    checksum TEXT NOT NULL,
    textures BLOB NOT NULL,
    PRIMARY KEY (profile_id, vehicle)
);

INSERT INTO paintshop_active (profile_id, vehicle, design_id, paint, checksum, textures)
    SELECT profile_id, 'alpine', design_id, paint, checksum, textures FROM paintshop_active_alpine;
DROP TABLE paintshop_active_alpine;
