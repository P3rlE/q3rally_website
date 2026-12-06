CREATE TABLE paintshop_active (
    profile_id TEXT PRIMARY KEY NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    design_id TEXT NOT NULL REFERENCES paintshop_designs(id) ON DELETE CASCADE,
    paint TEXT NOT NULL,
    checksum TEXT NOT NULL,
    textures BLOB NOT NULL
);
