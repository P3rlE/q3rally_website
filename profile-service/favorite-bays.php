<?php
declare(strict_types=1);
require_once __DIR__ . '/favorites.php';
require_once __DIR__ . '/paintshop.php';

function favoriteBayReference(array $input): array
{
    $slot = $input['slot'] ?? null;
    $revision = $input['revision'] ?? null;
    if (!is_string($slot) || !preg_match('/^[0-3]$/D', $slot)
        || !is_string($revision) || !preg_match('/^(empty|[0-9]{1,14})$/D', $revision)) {
        reply(400, ['error' => 'Choose a valid bay']);
    }
    return [(int) $slot, $revision === 'empty' ? null : (int) $revision];
}

function favoriteBay(PDO $db, string $profile, int $slot, ?int $revision): ?array
{
    $favorite = query($db, 'SELECT * FROM profile_favorites WHERE profile_id = ? AND slot = ?',
        [$profile, $slot])->fetch(PDO::FETCH_ASSOC) ?: null;
    if (($favorite['revision'] ?? null) !== $revision) {
        reply(409, ['error' => 'This bay changed. Refresh your favorites and try again.']);
    }
    return $favorite;
}

function activeFavoriteDesign(PDO $db, string $profile, string $vehicle, string $paint, int $schema): ?array
{
    if (!str_starts_with($paint, 'paintshop_')) {
        return null;
    }
    $id = query($db, 'SELECT design_id FROM paintshop_active WHERE profile_id = ? AND vehicle = ? AND paint = ?',
        [$profile, $vehicle, $paint])->fetchColumn();
    return $id === false ? null : savedPaintshopDesign($db, $profile, $id, $schema);
}

function queueFavoriteSetup(PDO $db, string $profile, int $slot, string $vehicle, string $paint, string $wheels, int $now): void
{
    $fallback = str_starts_with($paint, 'paintshop_') ? (paintshopTemplates()[$vehicle]['basePaint'] ?? 'blue') : $paint;
    query($db, 'INSERT INTO garage_setups (profile_id, vehicle, paint, wheels, updated_at, favorite_slot)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_id, vehicle) DO UPDATE SET paint = excluded.paint, wheels = excluded.wheels,
        updated_at = excluded.updated_at, favorite_slot = excluded.favorite_slot',
        [$profile, $vehicle, $fallback, $wheels, $now, $slot]);
}

function writeFavoriteBay(
    PDO $db, string $profile, int $slot, ?array $current, string $vehicle, string $paint, string $wheels,
    ?string $textures, ?array $design, int $now, ?string $head = null, ?string $plate = null
): void {
    $sameVehicle = ($current['vehicle'] ?? null) === $vehicle;
    $head ??= $sameVehicle ? $current['head'] : 'classic';
    $plate ??= $sameVehicle ? $current['plate'] : 'usa_california';
    $samePaint = $sameVehicle && $current['paint'] === $paint;
    $name = $design['name'] ?? ($samePaint ? $current['paint_name'] : null);
    $snapshot = $design ? json_encode($design, JSON_THROW_ON_ERROR) : ($samePaint ? $current['paint_design'] : null);
    $statement = $db->prepare('INSERT INTO profile_favorites
        (profile_id, slot, vehicle, paint, wheels, head, plate, paint_name, paint_textures, paint_design)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_id, slot) DO UPDATE SET vehicle = excluded.vehicle, paint = excluded.paint,
        wheels = excluded.wheels, head = excluded.head, plate = excluded.plate, paint_name = excluded.paint_name,
        paint_textures = excluded.paint_textures, paint_design = excluded.paint_design, revision = profile_favorites.revision + 1');
    $arguments = [$profile, $slot, $vehicle, $paint, $wheels, $head, $plate, $name];
    foreach ($arguments as $index => $value) {
        $statement->bindValue($index + 1, $value);
    }
    $statement->bindValue(9, $textures ?? ($samePaint ? $current['paint_textures'] : null), PDO::PARAM_LOB);
    $statement->bindValue(10, $snapshot);
    $statement->execute();
    queueFavoriteSetup($db, $profile, $slot, $vehicle, $paint, $wheels, $now);
}

function favoriteBayForDevice(PDO $db, string $profile, string $vehicle, array $setup, bool $supportsPaintshop): array
{
    $slot = $setup['favorite_slot'];
    unset($setup['favorite_slot']);
    $favorite = query($db, 'SELECT paint, wheels, head, plate, paint_textures
        FROM profile_favorites WHERE profile_id = ? AND slot = ? AND vehicle = ?',
        [$profile, $slot, $vehicle])->fetch(PDO::FETCH_ASSOC);
    if (!$favorite) {
        return $setup;
    }
    $textures = $favorite['paint_textures'];
    unset($favorite['paint_textures']);
    if (!str_starts_with($favorite['paint'], 'paintshop_')) {
        return $favorite;
    }
    if ($supportsPaintshop && is_string($textures)) {
        return [...$favorite, 'paintshopChecksum' => hash('crc32b', $textures)];
    }
    $favorite['paint'] = $setup['paint'];
    return $favorite;
}

function favoriteBayRequest(PDO $db, string $profile, string $action, array $input, int $now, int $schema): never
{
    [$slot, $revision] = favoriteBayReference($input);
    if ($action === 'favorite_design') {
        $current = favoriteBay($db, $profile, $slot, $revision);
        $design = $current && $current['paint_design'] ? json_decode($current['paint_design'], true, 512, JSON_THROW_ON_ERROR)
            : ($current ? activeFavoriteDesign($db, $profile, $current['vehicle'], $current['paint'], $schema) : null);
        reply(200, ['design' => $design]);
    }
    $db->exec('BEGIN IMMEDIATE');
    try {
        $current = favoriteBay($db, $profile, $slot, $revision);
        if ($action === 'favorite_apply') {
            if (!$current) {
                reply(404, ['error' => 'Add a vehicle to this bay first']);
            }
            queueFavoriteSetup($db, $profile, $slot, $current['vehicle'], $current['paint'], $current['wheels'], $now);
        } else {
            $catalog = json_decode(file_get_contents(__DIR__ . '/../src/data/garageCatalog.json'), true, 512, JSON_THROW_ON_ERROR);
            $vehicle = $input['vehicle'] ?? null;
            $paint = $input['paint'] ?? null;
            $wheels = $input['wheels'] ?? null;
            $keepPaint = $current && $current['vehicle'] === $vehicle && $current['paint'] === $paint;
            $keepWheels = $current && $current['vehicle'] === $vehicle && $current['wheels'] === $wheels;
            if (!is_string($vehicle) || !isset($catalog['vehicles'][$vehicle]) || !is_string($paint)
                || (!$keepPaint && !isset($catalog['vehicles'][$vehicle]['paints'][$paint]))
                || !is_string($wheels) || (!$keepWheels && !isset($catalog['wheels'][$wheels]))) {
                reply(400, ['error' => 'Choose a valid vehicle, paint and wheel set']);
            }
            $extras = json_decode(file_get_contents(__DIR__ . '/../src/data/garageExtras.json'), true, 512, JSON_THROW_ON_ERROR);
            $head = $input['head'] ?? null;
            $plate = $input['plate'] ?? null;
            if (($head !== null && (!is_string($head) || (!isset($extras['heads'][$head]) && $head !== ($current['head'] ?? null))))
                || ($plate !== null && (!is_string($plate) || (!isset($extras['plates'][$plate]) && $plate !== ($current['plate'] ?? null))))) {
                reply(400, ['error' => 'Choose a valid driver and license plate']);
            }
            writeFavoriteBay($db, $profile, $slot, $current, $vehicle, $paint, $wheels, null, null, $now, $head, $plate);
        }
        $db->exec('COMMIT');
    } catch (Throwable $error) {
        $db->exec('ROLLBACK');
        throw $error;
    }
    reply(200, ['favorites' => profileFavorites($db, $profile, $schema)]);
}
