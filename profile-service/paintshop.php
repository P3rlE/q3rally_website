<?php
declare(strict_types=1);

const PAINTSHOP_BODY_BYTES = 18 + 512 * 512 * 3;
const PAINTSHOP_ICON_BYTES = 18 + 128 * 128 * 3;
const PAINTSHOP_MAX_BODY_TEXTURES = 4;

function paintshopTemplates(): array
{
    return json_decode(file_get_contents(__DIR__ . '/../src/data/paintshopVehicles.json'), true, 512, JSON_THROW_ON_ERROR);
}

function sendPaintshopTextures(PDO $db, string $profile, array $input, int $schema): never
{
    $paint = $input['paint'] ?? null;
    $checksum = $input['checksum'] ?? null;
    $vehicle = $input['vehicle'] ?? 'alpine';
    if (!is_string($paint) || !preg_match('/^paintshop_[a-f0-9]{16}$/D', $paint)
        || !is_string($checksum) || !preg_match('/^[a-f0-9]{8}$/D', $checksum)
        || !is_string($vehicle) || !preg_match('/^[a-z0-9_-]{1,48}$/D', $vehicle)) {
        reply(400, ['error' => 'Invalid Paintshop version']);
    }
    $textures = query($db, 'SELECT textures FROM paintshop_active WHERE profile_id = ? AND vehicle = ? AND paint = ? AND checksum = ?',
        [$profile, $vehicle, $paint, $checksum])->fetchColumn();
    if ($textures === false && $schema >= 13) {
        $candidate = query($db, 'SELECT paint_textures FROM profile_favorites WHERE profile_id = ? AND vehicle = ?
            AND paint = ? AND paint_textures IS NOT NULL LIMIT 1', [$profile, $vehicle, $paint])->fetchColumn();
        if (is_string($candidate) && hash_equals($checksum, hash('crc32b', $candidate))) {
            $textures = $candidate;
        }
    }
    if ($textures === false) {
        reply(404, ['error' => 'Paintshop version unavailable. Sync your setup again.']);
    }
    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . strlen($textures));
    echo $textures;
    exit;
}

function readPaintshopTextures(string $vehicle): string
{
    $template = paintshopTemplates()[$vehicle] ?? null;
    if (!$template) {
        reply(400, ['error' => 'Unsupported Paintshop vehicle']);
    }
    $layers = 1 + count($template['extraTextures'] ?? []);
    if ($layers > PAINTSHOP_MAX_BODY_TEXTURES) {
        reply(503, ['error' => 'Paintshop vehicle is unavailable']);
    }
    $iconOffset = $layers * PAINTSHOP_BODY_BYTES;
    $size = $iconOffset + PAINTSHOP_ICON_BYTES;
    $textures = file_get_contents('php://input', false, null, 0, $size + 1);
    if ($textures === false || strlen($textures) > $size) {
        reply(413, ['error' => 'Paintshop texture data too large']);
    }
    // Every layer is plain, bottom-up, 24-bit TGA with fixed dimensions and no image metadata.
    if (strlen($textures) !== $size
        || substr($textures, $iconOffset, 18) !== hex2bin('000002000000000000000000800080001800')) {
        reply(400, ['error' => 'Invalid Paintshop textures']);
    }
    $header = hex2bin('000002000000000000000000000200021800');
    for ($layer = 0; $layer < $layers; ++$layer) {
        if (substr($textures, $layer * PAINTSHOP_BODY_BYTES, 18) !== $header) {
            reply(400, ['error' => 'Invalid Paintshop textures']);
        }
    }
    return $textures;
}

function saveActivePaintshop(PDO $db, string $profile, string $id, string $paint, string $checksum, string $textures): int
{
    $save = $db->prepare('INSERT INTO paintshop_active (profile_id, vehicle, design_id, paint, checksum, textures)
        SELECT profile_id, vehicle, id, ?, ?, ? FROM paintshop_designs WHERE id = ? AND profile_id = ?
        ON CONFLICT(profile_id, vehicle) DO UPDATE SET design_id = excluded.design_id, paint = excluded.paint,
        checksum = excluded.checksum, textures = excluded.textures');
    $save->bindValue(1, $paint);
    $save->bindValue(2, $checksum);
    $save->bindValue(3, $textures, PDO::PARAM_LOB);
    $save->bindValue(4, $id);
    $save->bindValue(5, $profile);
    $save->execute();
    return $save->rowCount();
}

function activatePaintshop(PDO $db, string $profile, string $id, array $input, int $schema): never
{
    if (isset($input['slot'])) {
        if ($schema < 14) {
            reply(503, ['error' => 'Garage bays are unavailable']);
        }
        require_once __DIR__ . '/favorite-bays.php';
        [$slot, $revision] = favoriteBayReference($input);
    }
    $design = savedPaintshopDesign($db, $profile, $id, $schema);
    if (!$design) {
        reply(404, ['error' => 'Paint design not found']);
    }
    $vehicle = $design['vehicle'];
    $textures = readPaintshopTextures($vehicle);
    $paint = 'paintshop_' . substr(hash('sha256', $vehicle . "\0" . $textures), 0, 16);
    $db->exec('BEGIN IMMEDIATE');
    try {
        if (isset($slot)) {
            $expected = json_decode(rawurldecode($_SERVER['HTTP_X_PAINTSHOP_DESIGN'] ?? ''), true);
            $design = savedPaintshopDesign($db, $profile, $id, $schema);
            if (!$design || $design['vehicle'] !== $vehicle || !is_array($expected)
                || array_filter($design, static fn($value, $key) => ($expected[$key] ?? null) !== $value, ARRAY_FILTER_USE_BOTH)) {
                reply(409, ['error' => 'This private design changed. Reopen it before saving to this bay.']);
            }
            $current = favoriteBay($db, $profile, $slot, $revision);
            if (($current['vehicle'] ?? null) !== $vehicle) {
                reply(409, ['error' => 'This bay has a different vehicle. Reopen it from the garage.']);
            }
            writeFavoriteBay($db, $profile, $slot, $current, $vehicle, $paint, $current['wheels'], $textures, $design, time());
        } else {
            if (saveActivePaintshop($db, $profile, $id, $paint, hash('crc32b', $textures), $textures) !== 1) {
                reply(404, ['error' => 'Paint design not found']);
            }
            if ($schema >= 14) {
                query($db, 'UPDATE garage_setups SET favorite_slot = NULL WHERE profile_id = ? AND vehicle = ?', [$profile, $vehicle]);
            }
        }
        $db->exec('COMMIT');
    } catch (Throwable $error) {
        $db->exec('ROLLBACK');
        throw $error;
    }
    if (isset($slot)) {
        reply(200, ['paint' => $paint, 'favorites' => profileFavorites($db, $profile, $schema)]);
    }
    reply(200, ['paint' => $paint]);
}

function paintshopStickerRecipe(mixed $input, array $positions, int $textureCount): string
{
    $stickers = is_string($input) && strlen($input) <= 2048 ? json_decode($input, true) : null;
    if (!is_array($stickers) || !array_is_list($stickers) || count($stickers) > 8 || !str_starts_with(ltrim($input), '[')) {
        reply(400, ['error' => 'Choose up to eight valid stickers']);
    }
    if (!$stickers) {
        return '[]';
    }
    $manifest = json_decode(file_get_contents(__DIR__ . '/../src/data/paintshopStickers.json'), true, 512, JSON_THROW_ON_ERROR);
    $motifs = array_column($manifest['stickers'], 'tint', 'id');
    $recipe = [];
    foreach ($stickers as $sticker) {
        $id = $sticker['id'] ?? null;
        $surface = $sticker['surface'] ?? null;
        $x = $sticker['x'] ?? null;
        $y = $sticker['y'] ?? null;
        $scale = $sticker['scale'] ?? null;
        $rotation = $sticker['rotation'] ?? null;
        $color = $sticker['color'] ?? null;
        if (!is_string($id) || !isset($motifs[$id]) || !is_string($surface) || !isset($positions[$surface])
            || !is_int($x) || abs($x) > 100 || !is_int($y) || abs($y) > 100
            || !is_int($scale) || $scale < 10 || $scale > 100 || !is_int($rotation) || abs($rotation) > 180
            || !is_string($color) || !preg_match('/^#[a-fA-F0-9]{6}$/D', $color)
            || (isset($sticker['flipX']) && !is_bool($sticker['flipX']))) {
            reply(400, ['error' => 'Choose a valid sticker, surface, size and color']);
        }
        $color = $motifs[$id] ? strtolower($color) : '#ffffff';
        $layer = compact('id', 'surface', 'x', 'y', 'scale', 'rotation', 'color');
        if (array_key_exists('placement', (array) $sticker)) {
            $placement = $sticker['placement'];
            $texture = $placement['texture'] ?? null;
            $mesh = $placement['mesh'] ?? null;
            $face = $placement['face'] ?? null;
            $u = $placement['u'] ?? null;
            $v = $placement['v'] ?? null;
            if (!is_int($texture) || $texture < 0 || $texture >= $textureCount
                || !is_string($mesh) || !preg_match('/^[a-zA-Z0-9_-]{1,48}$/D', $mesh)
                || !is_int($face) || $face < 0 || $face > 65535
                || !is_int($u) || $u < 0 || $u > 511 || !is_int($v) || $v < 0 || $v > 511) {
                reply(400, ['error' => 'Choose a position on the vehicle bodywork']);
            }
            $layer['placement'] = compact('texture', 'mesh', 'face', 'u', 'v');
            if ($sticker['flipX'] ?? false) {
                $layer['flipX'] = true;
            }
        }
        $recipe[] = $layer;
    }
    return json_encode($recipe, JSON_THROW_ON_ERROR);
}

function paintshopDesignColumns(int $schema): array
{
    $columns = [
        'name' => 'name', 'base_color' => 'baseColor', 'stripe_color' => 'stripeColor',
        'stripes' => 'stripes', 'stripe_pattern' => 'stripePattern',
        'race_number' => 'raceNumber', 'number_position' => 'numberPosition',
    ];
    if ($schema >= 11) {
        $columns['stickers'] = 'stickers';
    }
    if ($schema >= 12) {
        $columns['roof_color'] = 'roofColor';
    }
    return $columns;
}

function paintshopDesignSelect(array $columns): string
{
    return implode(', ', array_map(
        static fn(string $column, string $field): string => "$column AS $field",
        array_keys($columns),
        array_values($columns)
    ));
}

function savedPaintshopDesign(PDO $db, string $profile, string $id, int $schema): ?array
{
    return query($db, 'SELECT id, vehicle, ' . paintshopDesignSelect(paintshopDesignColumns($schema)) . '
        FROM paintshop_designs WHERE profile_id = ? AND id = ?', [$profile, $id])->fetch(PDO::FETCH_ASSOC) ?: null;
}

function paintshopRequest(PDO $db, string $profile, string $action, array $input, int $schema): never
{
    $columns = paintshopDesignColumns($schema);
    if ($action === 'paintshop_list') {
        $select = paintshopDesignSelect($columns);
        $defaultStickers = $schema < 11 ? ", '[]' AS stickers" : '';
        $designs = query($db, 'SELECT id, vehicle, ' . $select . $defaultStickers . '
            FROM paintshop_designs WHERE profile_id = ?
            ORDER BY name COLLATE NOCASE, id', [$profile])->fetchAll(PDO::FETCH_ASSOC);
        reply(200, ['designs' => $designs]);
    }

    $id = $input['id'] ?? '';
    if (!is_string($id) || ($id !== '' && !preg_match('/^[a-f0-9]{32}$/D', $id))) {
        reply(400, ['error' => 'Invalid paint design ID']);
    }
    if ($action === 'paintshop_activate') {
        activatePaintshop($db, $profile, $id, $input, $schema);
    }
    if ($action === 'paintshop_delete') {
        if (query($db, 'DELETE FROM paintshop_designs WHERE profile_id = ? AND id = ?', [$profile, $id])->rowCount() !== 1) {
            reply(404, ['error' => 'Paint design not found']);
        }
        reply(200, ['deleted' => true]);
    }

    $name = $input['name'] ?? null;
    $baseColor = $input['baseColor'] ?? null;
    $roofColor = $input['roofColor'] ?? '';
    $stripeColor = $input['stripeColor'] ?? null;
    $stripes = $input['stripes'] ?? null;
    $stripePattern = $input['stripePattern'] ?? ($stripes === 'none' ? 'twin' : $stripes);
    $raceNumber = $input['raceNumber'] ?? null;
    $vehicle = $input['vehicle'] ?? 'alpine';
    $templates = paintshopTemplates();
    if (!is_string($vehicle) || !isset($templates[$vehicle])) {
        reply(400, ['error' => 'Unsupported Paintshop vehicle']);
    }
    $positions = $templates[$vehicle]['numbers'];
    $numberPosition = $input['numberPosition'] ?? array_key_first($positions);
    if (!is_string($name) || !preg_match('/^[^\p{C}]{1,48}$/uD', $name) || trim($name) === ''
        || !is_string($baseColor) || !preg_match('/^#[a-fA-F0-9]{6}$/D', $baseColor)
        || !is_string($roofColor) || ($roofColor !== '' &&
            (!isset($templates[$vehicle]['roofZone']) || !preg_match('/^#[a-fA-F0-9]{6}$/D', $roofColor)))
        || !is_string($stripeColor) || !preg_match('/^#[a-fA-F0-9]{6}$/D', $stripeColor)
        || !in_array($stripes, ['none', 'single', 'twin'], true)
        || !in_array($stripePattern, ['single', 'twin'], true) || ($stripes !== 'none' && $stripes !== $stripePattern)
        || !is_string($raceNumber) || !preg_match('/^[0-9]{0,3}$/D', $raceNumber)
        || !is_string($numberPosition) || !isset($positions[$numberPosition])) {
        reply(400, ['error' => 'Enter a name, valid colors, and a valid number and position']);
    }

    $name = trim($name);
    $baseColor = strtolower($baseColor);
    $roofColor = strtolower($roofColor);
    $stripeColor = strtolower($stripeColor);
    $stickers = paintshopStickerRecipe($input['stickers'] ?? '[]', $positions, 1 + count($templates[$vehicle]['extraTextures'] ?? []));
    if ($schema < 11 && $stickers !== '[]') {
        reply(503, ['error' => 'Sticker storage is unavailable']);
    }
    if ($schema < 12 && $roofColor !== '') {
        reply(503, ['error' => 'Roof color storage is unavailable']);
    }
    $design = compact('name', 'baseColor', 'stripeColor', 'stripes', 'stripePattern', 'raceNumber', 'numberPosition', 'stickers', 'roofColor');
    $values = array_map(static fn(string $field): string => $design[$field], array_values($columns));
    $names = array_keys($columns);
    $new = $id === '';
    if ($new) {
        $id = bin2hex(random_bytes(16));
        $fields = implode(', ', $names);
        $parameters = implode(', ', array_fill(0, count($names), '?'));
        $added = query($db, "INSERT INTO paintshop_designs (id, profile_id, vehicle, $fields)
            SELECT ?, ?, ?, $parameters
            WHERE (SELECT COUNT(*) FROM paintshop_designs WHERE profile_id = ?) < 50",
            [$id, $profile, $vehicle, ...$values, $profile])->rowCount();
        if ($added !== 1) {
            reply(409, ['error' => 'You can save up to 50 paint designs']);
        }
    } else {
        $assignments = array_map(static fn(string $column): string => "$column = ?", $names);
        $updates = implode(', ', $assignments);
        $keepGalleryVersion = $schema >= 10 ? ', gallery_version = CASE WHEN '
            . implode(' AND ', $assignments) . ' THEN gallery_version END' : '';
        $args = $schema >= 10 ? [...$values, ...$values] : $values;
        $updated = query($db, 'UPDATE paintshop_designs SET ' . $updates . $keepGalleryVersion . '
            WHERE profile_id = ? AND id = ? AND vehicle = ?',
            [...$args, $profile, $id, $vehicle])->rowCount();
        if ($updated !== 1) {
            reply(404, ['error' => 'Paint design not found']);
        }
    }
    reply($new ? 201 : 200, ['design' => ['id' => $id, 'vehicle' => $vehicle, ...$design]]);
}
