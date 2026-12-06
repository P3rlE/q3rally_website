<?php
declare(strict_types=1);

function profileFavorites(PDO $db, string $profile, int $schema): array
{
    $bayState = $schema >= 14 ? ', revision, EXISTS (
        SELECT 1 FROM garage_setups g WHERE g.profile_id = f.profile_id
        AND g.vehicle = f.vehicle AND g.favorite_slot = f.slot
    ) AS readyForGame' : '';
    return query($db, 'SELECT slot, vehicle, paint, wheels, head, plate, paint_name AS paintName' . $bayState . '
        FROM profile_favorites f WHERE profile_id = ? ORDER BY slot', [$profile])->fetchAll(PDO::FETCH_ASSOC);
}

function sendFavoritePaint(PDO $db, string $profile, array $input): never
{
    $slot = $input['slot'] ?? null;
    $paint = $input['paint'] ?? null;
    if (!is_int($slot) || $slot < 0 || $slot > 3
        || !is_string($paint) || !preg_match('/^paintshop_[a-f0-9]{16}$/D', $paint)) {
        reply(400, ['error' => 'Invalid favorite paint']);
    }
    $textures = query($db, 'SELECT paint_textures FROM profile_favorites WHERE profile_id = ? AND slot = ? AND paint = ?',
        [$profile, $slot, $paint])->fetchColumn();
    if (!is_string($textures)) {
        reply(404, ['error' => 'Favorite paint version unavailable']);
    }
    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . strlen($textures));
    echo $textures;
    exit;
}

function saveDeviceFavorite(PDO $db, string $profile, array $input, int $schema): never
{
    $slot = $input['slot'] ?? null;
    if (!is_int($slot) || $slot < 0 || $slot > 3) {
        reply(400, ['error' => 'Invalid favorite slot']);
    }

    $fields = [];
    foreach (['vehicle', 'paint', 'wheels', 'head', 'plate'] as $name) {
        $id = $input[$name] ?? null;
        if (!is_string($id) || !preg_match('/^[a-z0-9][a-z0-9_-]{0,47}$/D', $id)) {
            reply(400, ['error' => 'Invalid favorite setup']);
        }
        $fields[$name] = $id;
    }

    $paintName = null;
    if (str_starts_with($fields['paint'], 'paintshop_') && ($schema >= 8 || $fields['vehicle'] === 'alpine')) {
        $sql = 'SELECT d.name FROM paintshop_active a JOIN paintshop_designs d ON d.id = a.design_id
            WHERE a.profile_id = ? AND a.paint = ?';
        $params = [$profile, $fields['paint']];
        if ($schema >= 8) {
            $sql .= ' AND a.vehicle = ?';
            $params[] = $fields['vehicle'];
        }
        $paintName = query($db, $sql, $params)->fetchColumn() ?: null;
    }
    $snapshotColumn = $schema >= 13 ? ', paint_textures' : '';
    $snapshotValue = $schema >= 13 ? ', (SELECT textures FROM paintshop_active WHERE profile_id = ? AND vehicle = ? AND paint = ?)' : '';
    $snapshotUpdate = $schema >= 13 ? ', paint_textures = CASE
        WHEN profile_favorites.paint = excluded.paint AND profile_favorites.vehicle = excluded.vehicle
        THEN COALESCE(excluded.paint_textures, profile_favorites.paint_textures) ELSE excluded.paint_textures END' : '';
    $snapshotArgs = $schema >= 13 ? [$profile, $fields['vehicle'], $fields['paint']] : [];
    $designColumn = '';
    $designValue = '';
    $designUpdate = '';
    if ($schema >= 14) {
        require_once __DIR__ . '/favorite-bays.php';
        $archive = null;
        if (str_starts_with($fields['paint'], 'paintshop_')) {
            $archive = query($db, 'SELECT paint_name, paint_design FROM profile_favorites
                WHERE profile_id = ? AND vehicle = ? AND paint = ? AND paint_textures IS NOT NULL
                ORDER BY paint_design IS NULL, slot LIMIT 1', $snapshotArgs)->fetch(PDO::FETCH_ASSOC);
        }
        $recipe = $archive['paint_design'] ?? null;
        if (!$recipe) {
            $design = activeFavoriteDesign($db, $profile, $fields['vehicle'], $fields['paint'], $schema);
            $recipe = $design ? json_encode($design, JSON_THROW_ON_ERROR) : null;
        }
        $paintName = $archive['paint_name'] ?? $paintName;
        $snapshotValue = ', COALESCE(
            (SELECT textures FROM paintshop_active WHERE profile_id = ? AND vehicle = ? AND paint = ?),
            (SELECT paint_textures FROM profile_favorites WHERE profile_id = ? AND vehicle = ? AND paint = ?
                AND paint_textures IS NOT NULL ORDER BY slot LIMIT 1)
        )';
        $snapshotArgs = [...$snapshotArgs, ...$snapshotArgs, $recipe];
        $designColumn = ', paint_design';
        $designValue = ', ?';
        $designUpdate = ', revision = profile_favorites.revision + 1, paint_design = CASE
            WHEN profile_favorites.paint = excluded.paint AND profile_favorites.vehicle = excluded.vehicle
            THEN COALESCE(profile_favorites.paint_design, excluded.paint_design) ELSE excluded.paint_design END';
    }
    query($db, "INSERT INTO profile_favorites (profile_id, slot, vehicle, paint, wheels, head, plate, paint_name$snapshotColumn$designColumn)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?$snapshotValue$designValue)
        ON CONFLICT(profile_id, slot) DO UPDATE SET vehicle = excluded.vehicle,
        paint = excluded.paint, wheels = excluded.wheels, head = excluded.head, plate = excluded.plate,
        paint_name = CASE WHEN profile_favorites.paint = excluded.paint
            THEN COALESCE(excluded.paint_name, profile_favorites.paint_name) ELSE excluded.paint_name END$snapshotUpdate$designUpdate",
        [$profile, $slot, ...array_values($fields), $paintName, ...$snapshotArgs]);
    reply(200, ['saved' => true]);
}
