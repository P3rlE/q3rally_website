CREATE TABLE paintshop_designs (
    id TEXT PRIMARY KEY NOT NULL,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    base_color TEXT NOT NULL,
    stripe_color TEXT NOT NULL,
    stripes TEXT NOT NULL,
    race_number TEXT NOT NULL
);

CREATE INDEX paintshop_designs_profile ON paintshop_designs (profile_id);
