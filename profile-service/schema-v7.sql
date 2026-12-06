CREATE TABLE profile_favorites (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    slot INTEGER NOT NULL CHECK (slot BETWEEN 0 AND 3),
    vehicle TEXT NOT NULL,
    paint TEXT NOT NULL,
    wheels TEXT NOT NULL,
    head TEXT NOT NULL,
    plate TEXT NOT NULL,
    paint_name TEXT,
    PRIMARY KEY (profile_id, slot)
);
