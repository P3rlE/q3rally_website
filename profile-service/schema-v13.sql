ALTER TABLE profile_favorites ADD COLUMN paint_textures BLOB;

UPDATE profile_favorites AS f SET paint_textures = (
    SELECT a.textures FROM paintshop_active a
    WHERE a.profile_id = f.profile_id AND a.vehicle = f.vehicle AND a.paint = f.paint
) WHERE f.paint GLOB 'paintshop_*';
