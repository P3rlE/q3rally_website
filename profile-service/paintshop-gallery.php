<?php
declare(strict_types=1);
require_once __DIR__ . '/paintshop.php';

const GALLERY_PAGE_SIZE = 12;

function galleryVersion(mixed $value): int
{
    if (!is_string($value) || !preg_match('/^[1-9][0-9]{0,14}$/D', $value)) {
        reply(400, ['error' => 'Invalid gallery version']);
    }
    return (int) $value;
}

function listGallery(PDO $db, array $input): never
{
    $args = [];
    $vehicle = $input['vehicle'] ?? '';
    $before = $input['before'] ?? '';
    if ($vehicle !== '') {
        if (!is_string($vehicle) || !isset(paintshopTemplates()[$vehicle])) {
            reply(400, ['error' => 'Unsupported Paintshop vehicle']);
        }
        $args[] = $vehicle;
    }
    if ($before !== '') {
        $args[] = galleryVersion($before);
    }
    $rows = query($db, 'SELECT version, author, name, vehicle, paint FROM paintshop_gallery WHERE 1'
        . ($vehicle === '' ? '' : ' AND vehicle = ?') . ($before === '' ? '' : ' AND version < ?')
        . ' ORDER BY version DESC LIMIT ' . (GALLERY_PAGE_SIZE + 1), $args)->fetchAll(PDO::FETCH_ASSOC);
    $more = count($rows) > GALLERY_PAGE_SIZE;
    if ($more) {
        array_pop($rows);
    }
    reply(200, ['entries' => $rows, 'next' => $more ? (string) end($rows)['version'] : null]);
}

function sendGalleryAsset(array $params, PDO $db): never
{
    $preview = isset($params['gallery_preview']);
    $version = galleryVersion($preview ? $params['gallery_preview'] : $params['gallery_textures']);
    $pixels = 128 * 128 * 3;
    $column = $preview ? "substr(textures, -$pixels)" : 'textures';
    $data = query($db, "SELECT $column FROM paintshop_gallery WHERE version = ?", [$version])->fetchColumn();
    if ($data === false) {
        reply(404, ['error' => 'This gallery version is no longer available']);
    }
    if ($preview) {
        // The game thumbnail and a 24-bit BMP use the same bottom-up BGR layout.
        $data = 'BM' . pack('VvvVVVVvvVVVVVV', 54 + $pixels, 0, 0, 54, 40, 128, 128, 1, 24, 0, $pixels, 0, 0, 0, 0) . $data;
    }
    header('Content-Type: ' . ($preview ? 'image/bmp' : 'application/octet-stream'));
    if (!$preview) {
        header('Content-Disposition: attachment');
    }
    header('Content-Length: ' . strlen($data));
    echo $data;
    exit;
}

function publishGalleryDesign(PDO $db, string $profile, string $id, int $now, int $schema): never
{
    $metadata = json_decode(rawurldecode($_SERVER['HTTP_X_PAINTSHOP_PUBLICATION'] ?? ''), true);
    $author = is_string($metadata['author'] ?? null) ? trim($metadata['author']) : '';
    if (!preg_match('/^[^\p{C}]{1,32}$/uD', $author)) {
        reply(400, ['error' => 'Enter a public creator name of up to 32 characters']);
    }
    $columns = paintshopDesignColumns($schema);
    $design = query($db, 'SELECT vehicle, ' . paintshopDesignSelect($columns) . '
        FROM paintshop_designs WHERE id = ? AND profile_id = ?', [$id, $profile])->fetch(PDO::FETCH_ASSOC);
    if (!$design) {
        reply(404, ['error' => 'Paint design not found']);
    }
    $defaults = ['stickers' => '[]', 'roofColor' => ''];
    foreach ($design as $field => $value) {
        if (($metadata['design'][$field] ?? $defaults[$field] ?? null) !== $value) {
            reply(409, ['error' => 'This saved design changed. Reload the page before publishing.']);
        }
    }
    throttle($db, 'paintshop:publish:' . $profile, 30, $now);
    $textures = readPaintshopTextures($design['vehicle']);
    $paint = 'paintshop_' . substr(hash('sha256', $design['vehicle'] . "\0" . $textures), 0, 16);
    $values = [$author, ...array_values($design), $paint, hash('crc32b', $textures)];
    $names = array_keys($columns);
    $fields = implode(', ', $names);
    $parameters = implode(', ', array_fill(0, count($values) + 1, '?'));
    $updates = implode(', ', array_map(static fn(string $column): string => "$column = excluded.$column", $names));
    $save = $db->prepare("INSERT INTO paintshop_gallery (design_id, author, vehicle, $fields, paint, checksum, textures)
        SELECT id, $parameters FROM paintshop_designs WHERE id = ? AND profile_id = ?
        ON CONFLICT(design_id) DO UPDATE SET version = excluded.version, author = excluded.author,
        vehicle = excluded.vehicle, $updates, paint = excluded.paint,
        checksum = excluded.checksum, textures = excluded.textures
        RETURNING version");
    foreach ($values as $index => $value) {
        $save->bindValue($index + 1, $value);
    }
    $position = count($values);
    $save->bindValue(++$position, $textures, PDO::PARAM_LOB);
    $save->bindValue(++$position, $id);
    $save->bindValue(++$position, $profile);
    $save->execute();
    $version = $save->fetchColumn();
    if ($version === false) {
        reply(404, ['error' => 'Paint design not found']);
    }
    reply(201, ['publication' => ['id' => $id, 'author' => $author, 'version' => $version]]);
}

function installGalleryDesign(PDO $db, string $profile, int $version, int $schema, array $input, int $now): never
{
    if (isset($input['slot'])) {
        if ($schema < 14) {
            reply(503, ['error' => 'Garage bays are unavailable']);
        }
        require_once __DIR__ . '/favorite-bays.php';
        [$slot, $revision] = favoriteBayReference($input);
    }
    $columns = paintshopDesignColumns($schema);
    $db->exec('BEGIN IMMEDIATE');
    try {
        $current = isset($slot) ? favoriteBay($db, $profile, $slot, $revision) : null;
        $snapshot = query($db, 'SELECT vehicle, ' . paintshopDesignSelect($columns) . ',
            paint, checksum, textures FROM paintshop_gallery WHERE version = ?', [$version])->fetch(PDO::FETCH_ASSOC);
        if (!$snapshot) {
            $db->exec('ROLLBACK');
            reply(404, ['error' => 'This gallery version is no longer available']);
        }
        $id = query($db, 'SELECT id FROM paintshop_designs WHERE profile_id = ? AND gallery_version = ?',
            [$profile, $version])->fetchColumn();
        if ($id === false) {
            if ((int) query($db, 'SELECT COUNT(*) FROM paintshop_designs WHERE profile_id = ?', [$profile])->fetchColumn() >= 50) {
                $db->exec('ROLLBACK');
                reply(409, ['error' => 'You can save up to 50 paint designs']);
            }
            $id = bin2hex(random_bytes(16));
            $fields = implode(', ', array_keys($columns));
            query($db, "INSERT INTO paintshop_designs (id, profile_id, vehicle, $fields, gallery_version)
                SELECT ?, ?, vehicle, $fields, version FROM paintshop_gallery WHERE version = ?", [$id, $profile, $version]);
        }
        $vehicle = $snapshot['vehicle'];
        if (isset($slot)) {
            $wheels = ($current['vehicle'] ?? null) === $vehicle ? $current['wheels'] : 'svt_cobra';
            $design = ['id' => $id, ...$snapshot];
            unset($design['paint'], $design['checksum'], $design['textures']);
            writeFavoriteBay($db, $profile, $slot, $current, $vehicle, $snapshot['paint'], $wheels, $snapshot['textures'], $design, $now);
        } else {
            saveActivePaintshop($db, $profile, $id, $snapshot['paint'], $snapshot['checksum'], $snapshot['textures']);
            if ($schema >= 14) {
                query($db, 'UPDATE garage_setups SET favorite_slot = NULL WHERE profile_id = ? AND vehicle = ?', [$profile, $vehicle]);
            }
        }
        $db->exec('COMMIT');
    } catch (Throwable $error) {
        $db->exec('ROLLBACK');
        throw $error;
    }
    unset($snapshot['paint'], $snapshot['checksum'], $snapshot['textures']);
    $response = ['design' => ['id' => $id, ...$snapshot]];
    if (isset($slot)) {
        $response['design'] = savedPaintshopDesign($db, $profile, $id, $schema);
        $response['favorites'] = profileFavorites($db, $profile, $schema);
    }
    reply(200, $response);
}

function galleryAccountRequest(PDO $db, string $profile, string $action, array $input, int $now, int $schema): never
{
    if ($action === 'paintshop_gallery_install') {
        installGalleryDesign($db, $profile, galleryVersion($input['version'] ?? null), $schema, $input, $now);
    }
    if ($action === 'paintshop_gallery_mine') {
        $rows = query($db, 'SELECT d.id, g.author, g.version FROM paintshop_gallery g
            JOIN paintshop_designs d ON d.id = g.design_id WHERE d.profile_id = ?', [$profile])->fetchAll(PDO::FETCH_ASSOC);
        reply(200, ['publications' => $rows]);
    }
    $id = $input['id'] ?? null;
    if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id)) {
        reply(400, ['error' => 'Invalid paint design ID']);
    }
    if ($action === 'paintshop_gallery_publish') {
        publishGalleryDesign($db, $profile, $id, $now, $schema);
    }
    if (query($db, 'DELETE FROM paintshop_gallery WHERE design_id = ?
        AND design_id IN (SELECT id FROM paintshop_designs WHERE profile_id = ?)', [$id, $profile])->rowCount() !== 1) {
        reply(404, ['error' => 'Publication not found']);
    }
    reply(200, ['unpublished' => true]);
}
