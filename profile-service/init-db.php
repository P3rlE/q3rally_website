<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

if ($argc !== 2 || !is_dir($argv[1]) || !is_writable($argv[1])) {
    fwrite(STDERR, "Usage: php init-db.php <existing writable private directory>\n");
    exit(1);
}

$path = rtrim($argv[1], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'profiles.sqlite';
umask(0077);
$db = new PDO('sqlite:' . $path, options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$db->exec('PRAGMA busy_timeout = 5000');
$db->exec('PRAGMA foreign_keys = ON');
$db->exec('BEGIN IMMEDIATE');

try {
    $version = (int) $db->query('PRAGMA user_version')->fetchColumn();
    if ($version === 0) {
        $schema = file_get_contents(__DIR__ . '/schema.sql');
        if ($schema === false) {
            throw new RuntimeException('Could not read schema.sql');
        }
        $db->exec($schema);
        $db->exec('PRAGMA user_version = 1');
        $version = 1;
    }
    if ($version === 1) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v2.sql'));
        $db->exec('PRAGMA user_version = 2');
        $version = 2;
    }
    if ($version === 2) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v3.sql'));
        $db->exec('PRAGMA user_version = 3');
        $version = 3;
    }
    if ($version === 3) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v4.sql'));
        $db->exec('PRAGMA user_version = 4');
        $version = 4;
    }
    if ($version === 4) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v5.sql'));
        $db->exec('PRAGMA user_version = 5');
        $version = 5;
    }
    if ($version === 5) {
        // The first deployed Garage used version 5 for favorites before Paintshop reserved it.
        $legacyGarage = $db->query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'garage_favorites'")->fetchColumn();
        $hasPaintshop = $db->query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'paintshop_designs'")->fetchColumn();
        if ($legacyGarage && !$hasPaintshop) {
            $db->exec(file_get_contents(__DIR__ . '/schema-v5.sql'));
        }
        $db->exec(file_get_contents(__DIR__ . '/schema-v6.sql'));
        $db->exec('PRAGMA user_version = 6');
        $version = 6;
    }
    if ($version === 6) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v7.sql'));
        $db->exec('PRAGMA user_version = 7');
        $version = 7;
    }
    if ($version === 7) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v8.sql'));
        $db->exec('PRAGMA user_version = 8');
        $version = 8;
    }
    if ($version === 8) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v9.sql'));
        $db->exec('PRAGMA user_version = 9');
        $version = 9;
    }
    if ($version === 9) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v10.sql'));
        $db->exec('PRAGMA user_version = 10');
        $version = 10;
    }
    if ($version === 10) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v11.sql'));
        $db->exec('PRAGMA user_version = 11');
        $version = 11;
    }
    if ($version === 11) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v12.sql'));
        $db->exec('PRAGMA user_version = 12');
        $version = 12;
    }
    if ($version === 12) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v13.sql'));
        $db->exec('PRAGMA user_version = 13');
        $version = 13;
    }
    if ($version === 13) {
        $db->exec(file_get_contents(__DIR__ . '/schema-v14.sql'));
        $db->exec('PRAGMA user_version = 14');
        $version = 14;
    }
    if ($version === 14) {
        $columns = $db->query("SELECT name FROM pragma_table_info('garage_setups')")->fetchAll(PDO::FETCH_COLUMN);
        if (!in_array('head', $columns, true)) {
            $db->exec("ALTER TABLE garage_setups ADD COLUMN head TEXT NOT NULL DEFAULT 'classic'");
        }
        if (!in_array('plate', $columns, true)) {
            $db->exec("ALTER TABLE garage_setups ADD COLUMN plate TEXT NOT NULL DEFAULT 'usa_california'");
        }
        if ($db->query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'garage_favorites'")->fetchColumn()) {
            $db->exec('INSERT OR IGNORE INTO profile_favorites (profile_id, slot, vehicle, paint, wheels, head, plate)
                SELECT profile_id, slot, vehicle, paint, wheels, head, plate FROM garage_favorites');
        }
        $db->exec('PRAGMA user_version = 15');
    } elseif ($version !== 15) {
        throw new RuntimeException("Unsupported schema version: $version");
    }
    $db->exec('COMMIT');
} catch (Throwable $error) {
    $db->exec('ROLLBACK');
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
}

echo "Profile database ready.\n";
