ALTER TABLE paintshop_designs ADD COLUMN gallery_version INTEGER;
CREATE UNIQUE INDEX paintshop_designs_gallery_version ON paintshop_designs (profile_id, gallery_version)
    WHERE gallery_version IS NOT NULL;

CREATE TABLE paintshop_gallery (
    version INTEGER PRIMARY KEY AUTOINCREMENT,
    design_id TEXT NOT NULL UNIQUE REFERENCES paintshop_designs(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    name TEXT NOT NULL,
    vehicle TEXT NOT NULL,
    base_color TEXT NOT NULL,
    stripe_color TEXT NOT NULL,
    stripes TEXT NOT NULL,
    stripe_pattern TEXT NOT NULL,
    race_number TEXT NOT NULL,
    number_position TEXT NOT NULL,
    paint TEXT NOT NULL,
    checksum TEXT NOT NULL,
    textures BLOB NOT NULL
);
CREATE INDEX paintshop_gallery_vehicle ON paintshop_gallery (vehicle, version DESC);
