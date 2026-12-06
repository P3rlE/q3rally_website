ALTER TABLE profile_favorites ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profile_favorites ADD COLUMN paint_design TEXT;
ALTER TABLE garage_setups ADD COLUMN favorite_slot INTEGER CHECK (favorite_slot BETWEEN 0 AND 3);
