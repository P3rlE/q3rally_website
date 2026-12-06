<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function reply(int $status, array $body): never
{
    http_response_code($status);
    echo json_encode($body, JSON_THROW_ON_ERROR);
    exit;
}

function query(PDO $db, string $sql, array $args = []): PDOStatement
{
    $statement = $db->prepare($sql);
    $statement->execute($args);
    return $statement;
}

function throttle(PDO $db, string $bucket, int $max, int $now): void
{
    query($db, 'DELETE FROM request_limits WHERE expires_at <= ?', [$now]);
    $attempts = query($db, 'INSERT INTO request_limits VALUES (?, 1, ?)
        ON CONFLICT(bucket) DO UPDATE SET attempts = attempts + 1 RETURNING attempts',
        [$bucket, $now + 900])->fetchColumn();
    if ($attempts > $max) {
        reply(429, ['error' => 'Too many attempts. Try again in 15 minutes.']);
    }
}

function sendProfileMail(string $email, string $subject, string $message): void
{
    $config = getenv('Q3RALLY_SMTP_CONFIG') ?: '/etc/q3rally-profile/msmtprc';
    $transport = getenv('Q3RALLY_SMTP_BINARY') ?: '/usr/bin/msmtp';
    $sink = PHP_OS_FAMILY === 'Windows' ? 'NUL' : '/dev/null';
    $process = proc_open([$transport, '--file=' . $config, '--account=q3rally', '--', $email],
        [0 => ['pipe', 'r'], 1 => ['file', $sink, 'w'], 2 => ['file', $sink, 'w']], $pipes);
    if (!is_resource($process)) {
        throw new RuntimeException('Could not start the profile mail transport');
    }
    fwrite($pipes[0], "From: accounts@q3rally.com\r\nTo: $email\r\nSubject: $subject\r\n"
        . "Content-Type: text/plain; charset=UTF-8\r\n\r\n$message\r\n");
    fclose($pipes[0]);
    if (proc_close($process) !== 0) {
        throw new RuntimeException('Profile mail transport failed');
    }
}

function deviceRequest(PDO $db, string $action, array $input, int $now, int $schema): never
{
    $source = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? '');
    if ($action === 'device_start') {
        throttle($db, 'device:start:' . $source, 12, $now);
        query($db, 'DELETE FROM profile_devices WHERE expires_at <= ?', [$now]);
        $token = bin2hex(random_bytes(32));
        $code = strtoupper(bin2hex(random_bytes(5)));
        query($db, 'INSERT INTO profile_devices (token_hash, code, expires_at) VALUES (?, ?, ?)',
            [hash('sha256', $token), $code, $now + 600]);
        reply(201, ['code' => $code, 'token' => $token, 'expiresIn' => 600]);
    }

    $token = $input['token'] ?? null;
    if (!is_string($token) || !preg_match('/^[a-f0-9]{64}$/D', $token)) {
        reply(401, ['error' => 'Invalid device token']);
    }
    $device = query($db, 'SELECT profile_id FROM profile_devices WHERE token_hash = ? AND expires_at > ?',
        [hash('sha256', $token), $now])->fetch(PDO::FETCH_ASSOC);
    if (!$device) {
        reply(401, ['error' => 'Device link expired or revoked']);
    }
    if ($device['profile_id'] === null) {
        reply(202, ['linked' => false]);
    }
    if ($action === 'device_favorite') {
        if ($schema < 7) {
            reply(503, ['error' => 'Web favorites are unavailable']);
        }
        require_once __DIR__ . '/../profile-service/favorites.php';
        saveDeviceFavorite($db, $device['profile_id'], $input, $schema);
    }
    if ($action === 'device_paintshop') {
        if ($schema < 8) {
            reply(404, ['error' => 'Paintshop design unavailable']);
        }
        require_once __DIR__ . '/../profile-service/paintshop.php';
        sendPaintshopTextures($db, $device['profile_id'], $input, $schema);
    }
    $vehicle = array_key_exists('vehicle', $input) ? $input['vehicle'] : 'alpine';
    if (!is_string($vehicle) || !preg_match('/^[a-z0-9_-]{1,48}$/D', $vehicle)) {
        reply(400, ['error' => 'Invalid vehicle']);
    }
    $slotColumn = $schema >= 14 ? ', favorite_slot' : '';
    $extrasColumns = $schema >= 15 ? ', head, plate' : '';
    $setup = query($db, 'SELECT paint, wheels' . $slotColumn . $extrasColumns . ' FROM garage_setups WHERE profile_id = ? AND vehicle = ?',
        [$device['profile_id'], $vehicle])->fetch(PDO::FETCH_ASSOC);
    $paintshop = $input['paintshop'] ?? null;
    $paintshopSupported = $paintshop === 4
        || ($paintshop === 3 && in_array($vehicle, [
            'alpine', 'camaro', 'mini', 'murcielago', 'raptor', 'roadster', 'sidepipe', 'slingshot', 'viper',
        ], true))
        || ($paintshop === 2 && in_array($vehicle, ['alpine', 'viper', 'roadster'], true))
        || ($paintshop === 1 && $vehicle === 'alpine');
    if (isset($setup['favorite_slot'])) {
        require_once __DIR__ . '/../profile-service/favorite-bays.php';
        $setup = favoriteBayForDevice($db, $device['profile_id'], $vehicle, $setup, $paintshopSupported);
    } elseif ($schema >= 8 && $paintshopSupported) {
        $active = query($db, 'SELECT paint, checksum FROM paintshop_active WHERE profile_id = ? AND vehicle = ?',
            [$device['profile_id'], $vehicle])->fetch(PDO::FETCH_ASSOC);
        if ($active) {
            $setup = [...($setup ?: []), 'paint' => $active['paint'], 'wheels' => $setup['wheels'] ?? 'svt_cobra',
                'paintshopChecksum' => $active['checksum']];
        }
    }
    if ($setup) {
        unset($setup['favorite_slot']);
    }
    $response = ['linked' => true, 'vehicle' => $vehicle, 'setup' => $setup ?: null];
    if ($schema >= 7) {
        require_once __DIR__ . '/../profile-service/favorites.php';
        $response['favorites'] = profileFavorites($db, $device['profile_id'], $schema);
    }
    reply(200, $response);
}

$method = $_SERVER['REQUEST_METHOD'] ?? '';
$origin = getenv('Q3RALLY_PROFILE_ORIGIN') ?: 'https://www.q3rally.com';
if (!in_array($method, ['GET', 'POST'], true)) {
    header('Allow: GET, POST');
    reply(405, ['error' => 'Method not allowed']);
}

$input = [];
if ($method === 'POST') {
    $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
    if ($type === 'application/octet-stream' && isset($_GET['paintshop_design'])) {
        $input = ['action' => 'paintshop_activate', 'id' => $_GET['paintshop_design']];
        if (isset($_GET['slot'])) {
            $input['slot'] = $_GET['slot'];
            $input['revision'] = $_GET['revision'] ?? null;
        }
    } elseif ($type === 'application/octet-stream' && isset($_GET['paintshop_publish'])) {
        $input = ['action' => 'paintshop_gallery_publish', 'id' => $_GET['paintshop_publish']];
    } elseif ($type === 'application/json') {
        $raw = file_get_contents('php://input', false, null, 0, 4097);
        if ($raw === false || strlen($raw) > 4096) {
            reply(413, ['error' => 'Request too large']);
        }
        $input = json_decode($raw, true);
        if (!is_array($input)) {
            reply(400, ['error' => 'Invalid request']);
        }
        if (in_array($input['action'] ?? '', ['paintshop_activate', 'paintshop_gallery_publish'], true)) {
            reply(415, ['error' => 'Paintshop texture data required']);
        }
    } else {
        reply(415, ['error' => 'JSON required']);
    }
    $requestOrigin = $_SERVER['HTTP_ORIGIN'] ?? '';
    $nativeAction = in_array($input['action'] ?? '', ['device_start', 'device_setup', 'device_paintshop', 'device_favorite'], true);
    if ($requestOrigin !== $origin && !($nativeAction && $requestOrigin === '')) {
        reply(403, ['error' => 'Same-origin requests only']);
    }
}

try {
    $directory = getenv('Q3RALLY_PROFILE_DIR') ?: '/var/lib/q3rally-profile';
    $database = $directory . '/profiles.sqlite';
    if (!is_file($database)) {
        reply(503, ['error' => 'Profile service unavailable']);
    }
    $db = new PDO('sqlite:' . $database, options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('PRAGMA foreign_keys = ON');
    $schema = (int) $db->query('PRAGMA user_version')->fetchColumn();
    if (!in_array($schema, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], true)) {
        reply(503, ['error' => 'Profile service unavailable']);
    }

    $now = time();
    $action = $method === 'GET' ? 'status' : ($input['action'] ?? '');

    if ($method === 'GET' && (isset($_GET['gallery_preview']) || isset($_GET['gallery_textures']))) {
        if ($schema < 11) {
            reply(503, ['error' => 'Paintshop gallery is unavailable']);
        }
        require_once __DIR__ . '/../profile-service/paintshop-gallery.php';
        sendGalleryAsset($_GET, $db);
    }
    if ($action === 'paintshop_gallery_list') {
        if ($schema < 11) {
            reply(503, ['error' => 'Paintshop gallery is unavailable']);
        }
        require_once __DIR__ . '/../profile-service/paintshop-gallery.php';
        listGallery($db, $input);
    }

    if (in_array($action, ['device_start', 'device_setup', 'device_paintshop', 'device_favorite'], true)) {
        deviceRequest($db, $action, $input, $now, $schema);
    }

    session_name('Q3RALLYPROFILE');
    session_start([
        'use_strict_mode' => 1,
        'use_only_cookies' => 1,
        'cookie_secure' => 1,
        'cookie_httponly' => 1,
        'cookie_samesite' => 'Lax',
        'cookie_path' => '/api/profile.php',
    ]);

    $profile = ($_SESSION['expires'] ?? 0) > $now ? ($_SESSION['profile'] ?? null) : null;
    if ($profile !== null) {
        $hash = query($db, 'SELECT a.password_hash FROM accounts a JOIN profiles p
            ON p.account_id = a.id WHERE p.id = ?', [$profile])->fetchColumn();
        if (!$hash || !hash_equals(hash('sha256', $hash), $_SESSION['credential'] ?? '')) {
            $_SESSION = [];
            $profile = null;
        }
    }
    if ($action === 'status') {
        reply(200, ['signedIn' => $profile !== null]);
    }
    if ($action === 'favorites_list') {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to view your game favorites']);
        }
        if ($schema < 7) {
            reply(503, ['error' => 'Web favorites are unavailable']);
        }
        require_once __DIR__ . '/../profile-service/favorites.php';
        reply(200, ['favorites' => profileFavorites($db, $profile, $schema)]);
    }
    if (in_array($action, ['favorite_save', 'favorite_apply', 'favorite_design'], true)) {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to use your garage bays']);
        }
        if ($schema < 14) {
            reply(503, ['error' => 'Garage bays are unavailable']);
        }
        require_once __DIR__ . '/../profile-service/favorite-bays.php';
        favoriteBayRequest($db, $profile, $action, $input, $now, $schema);
    }
    if ($action === 'favorite_paint') {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to view your game favorites']);
        }
        if ($schema < 13) {
            reply(404, ['error' => 'Favorite paint version unavailable']);
        }
        require_once __DIR__ . '/../profile-service/favorites.php';
        sendFavoritePaint($db, $profile, $input);
    }
    if (in_array($action, ['paintshop_list', 'paintshop_save', 'paintshop_delete', 'paintshop_activate'], true)) {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to manage your paint designs']);
        }
        if ($schema < 9) {
            reply(503, ['error' => 'Paintshop storage is unavailable']);
        }
        require_once __DIR__ . '/../profile-service/paintshop.php';
        paintshopRequest($db, $profile, $action, $input, $schema);
    }
    if (in_array($action, ['paintshop_gallery_mine', 'paintshop_gallery_publish', 'paintshop_gallery_unpublish', 'paintshop_gallery_install'], true)) {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to share or install a paint design']);
        }
        if ($schema < 11) {
            reply(503, ['error' => 'Paintshop gallery is unavailable']);
        }
        require_once __DIR__ . '/../profile-service/paintshop-gallery.php';
        galleryAccountRequest($db, $profile, $action, $input, $now, $schema);
    }
    if ($action === 'logout') {
        $_SESSION = [];
        session_destroy();
        setcookie(session_name(), '', [
            'expires' => 1, 'path' => '/api/profile.php', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax',
        ]);
        reply(200, ['signedIn' => false]);
    }
    if ($action === 'request_reset') {
        $email = $input['email'] ?? null;
        if (!is_string($email) || strlen($email) > 254 || !filter_var($email, FILTER_VALIDATE_EMAIL)
            || strpbrk($email, "\r\n") !== false) {
            reply(400, ['error' => 'Enter a valid email address']);
        }
        $email = strtolower($email);
        throttle($db, 'reset:ip:' . hash('sha256', $_SERVER['REMOTE_ADDR'] ?? ''), 10, $now);
        throttle($db, 'reset:email:' . hash('sha256', $email), 3, $now);
        $account = query($db, 'SELECT id FROM accounts WHERE email = ? AND verified_at IS NOT NULL',
            [$email])->fetchColumn();
        if ($account) {
            $token = bin2hex(random_bytes(32));
            query($db, 'DELETE FROM password_resets WHERE account_id = ? AND expires_at <= ?', [$account, $now]);
            $inserted = query($db, 'INSERT INTO password_resets VALUES (?, ?, ?)
                ON CONFLICT(account_id) DO NOTHING', [$account, hash('sha256', $token), $now + 1800])->rowCount();
            if ($inserted) {
                try {
                    sendProfileMail($email, 'Reset your Q3Rally password',
                        "Choose a new password within 30 minutes:\r\n" . $origin . '/garage/#reset=' . $token);
                } catch (RuntimeException $error) {
                    query($db, 'DELETE FROM password_resets WHERE token_hash = ?', [hash('sha256', $token)]);
                    error_log($error->getMessage());
                }
            }
        }
        reply(202, ['message' => 'If a verified account exists, check your inbox for a password reset link.']);
    }
    if ($action === 'reset_password') {
        $token = $input['token'] ?? null;
        $password = $input['password'] ?? null;
        if (!is_string($token) || !preg_match('/^[a-f0-9]{64}$/D', $token)) {
            reply(400, ['error' => 'Invalid or expired reset link']);
        }
        if (!is_string($password) || strlen($password) < 12 || strlen($password) > 72 || str_contains($password, "\0")) {
            reply(400, ['error' => 'Enter a password of 12 to 72 bytes']);
        }
        throttle($db, 'reset:consume:' . hash('sha256', $_SERVER['REMOTE_ADDR'] ?? ''), 15, $now);
        $tokenHash = hash('sha256', $token);
        $account = query($db, 'SELECT account_id FROM password_resets WHERE token_hash = ? AND expires_at > ?',
            [$tokenHash, $now])->fetchColumn();
        if (!$account) {
            reply(400, ['error' => 'Invalid or expired reset link']);
        }
        $hash = password_hash($password, PASSWORD_DEFAULT);
        $db->beginTransaction();
        if (query($db, 'DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ?',
            [$tokenHash, time()])->rowCount() !== 1) {
            $db->rollBack();
            reply(400, ['error' => 'Invalid or expired reset link']);
        }
        query($db, 'UPDATE accounts SET password_hash = ? WHERE id = ?', [$hash, $account]);
        query($db, 'DELETE FROM profile_devices WHERE profile_id = (SELECT id FROM profiles WHERE account_id = ?)',
            [$account]);
        $db->commit();
        $_SESSION = [];
        reply(200, ['reset' => true]);
    }
    if ($action === 'verify') {
        $token = $input['token'] ?? null;
        if (!is_string($token) || !preg_match('/^[a-f0-9]{64}$/D', $token)) {
            reply(400, ['error' => 'Invalid or expired confirmation link']);
        }
        $password = $input['password'] ?? null;
        if (!is_string($password) || strlen($password) > 72) {
            reply(400, ['error' => 'Enter the password chosen during registration']);
        }
        throttle($db, 'verify:ip:' . hash('sha256', $_SERVER['REMOTE_ADDR'] ?? ''), 25, $now);
        $tokenHash = hash('sha256', $token);
        $hash = query($db, 'SELECT a.password_hash FROM accounts a JOIN email_verifications v
            ON v.account_id = a.id WHERE v.token_hash = ? AND v.expires_at > ?', [$tokenHash, $now])->fetchColumn();
        if (!$hash || !password_verify($password, $hash)) {
            reply(400, ['error' => 'Invalid password or expired confirmation link']);
        }
        $db->beginTransaction();
        $consume = query($db, 'DELETE FROM email_verifications WHERE token_hash = ? AND expires_at > ?
            RETURNING account_id', [$tokenHash, $now]);
        $account = $consume->fetchColumn();
        $consume->closeCursor();
        if (!$account) {
            $db->rollBack();
            reply(400, ['error' => 'Invalid or expired confirmation link']);
        }
        query($db, 'UPDATE accounts SET verified_at = ? WHERE id = ?', [$now, $account]);
        query($db, 'INSERT INTO profiles (id, account_id) VALUES (?, ?)', [bin2hex(random_bytes(16)), $account]);
        $db->commit();
        reply(200, ['verified' => true]);
    }
    if ($action === 'device_approve' || $action === 'device_revoke') {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to manage linked devices']);
        }
        if ($action === 'device_revoke') {
            query($db, 'DELETE FROM profile_devices WHERE profile_id = ?', [$profile]);
            reply(200, ['revoked' => true]);
        }
        throttle($db, 'device:approve:' . $profile, 15, $now);
        $code = $input['code'] ?? null;
        if (!is_string($code) || !preg_match('/^[A-Fa-f0-9]{10}$/D', $code)) {
            reply(400, ['error' => 'Enter the 10-character code shown in Q3Rally']);
        }
        $approved = query($db, 'UPDATE profile_devices SET profile_id = ?, code = NULL, expires_at = ?
            WHERE code = ? AND profile_id IS NULL AND expires_at > ?',
            [$profile, $now + 90 * 86400, strtoupper($code), $now])->rowCount();
        if ($approved !== 1) {
            reply(400, ['error' => 'Invalid or expired device code']);
        }
        reply(200, ['linked' => true]);
    }
    if ($action === 'garage' || $action === 'garage_list') {
        if (!$profile) {
            reply(401, ['error' => 'Sign in to use your web garage']);
        }
        $extrasColumns = $schema >= 15 ? ', head, plate' : '';
        if ($action === 'garage_list') {
            $rows = query($db, 'SELECT vehicle, paint, wheels' . $extrasColumns . ' FROM garage_setups WHERE profile_id = ?',
                [$profile])->fetchAll(PDO::FETCH_ASSOC);
            reply(200, ['setups' => $rows]);
        }

        $catalog = json_decode(file_get_contents(__DIR__ . '/../src/data/garageCatalog.json'), true, 512, JSON_THROW_ON_ERROR);
        $vehicle = $input['vehicle'] ?? 'alpine';
        if (!is_string($vehicle) || !isset($catalog['vehicles'][$vehicle])) {
            reply(400, ['error' => 'Unknown vehicle']);
        }
        if (array_key_exists('paint', $input) || array_key_exists('wheels', $input)) {
            $paint = $input['paint'] ?? null;
            $wheels = $input['wheels'] ?? null;
            if (!is_string($paint) || !isset($catalog['vehicles'][$vehicle]['paints'][$paint])
                || !is_string($wheels) || !isset($catalog['wheels'][$wheels])) {
                reply(400, ['error' => 'Unknown paint or wheels for this vehicle']);
            }
            $db->beginTransaction();
            $bayReset = $schema >= 14 ? ', favorite_slot = NULL' : '';
            query($db, 'INSERT INTO garage_setups (profile_id, vehicle, paint, wheels, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(profile_id, vehicle) DO UPDATE SET
                paint = excluded.paint, wheels = excluded.wheels, updated_at = excluded.updated_at' . $bayReset,
                [$profile, $vehicle, $paint, $wheels, $now]);
            if ($schema >= 8) {
                query($db, 'DELETE FROM paintshop_active WHERE profile_id = ? AND vehicle = ?', [$profile, $vehicle]);
            } elseif ($schema >= 6 && $vehicle === 'alpine') {
                query($db, 'DELETE FROM paintshop_active WHERE profile_id = ?', [$profile]);
            }
            $db->commit();
        }
        $setup = query($db, 'SELECT paint, wheels' . $extrasColumns . ' FROM garage_setups WHERE profile_id = ? AND vehicle = ?',
            [$profile, $vehicle])->fetch(PDO::FETCH_ASSOC);
        reply(200, ['setup' => $setup ?: null]);
    }
    if ($action !== 'register' && $action !== 'login') {
        reply(400, ['error' => 'Unknown action']);
    }

    $email = $input['email'] ?? null;
    $password = $input['password'] ?? null;
    if (!is_string($email) || strlen($email) > 254 || !filter_var($email, FILTER_VALIDATE_EMAIL)
        || strpbrk($email, "\r\n") !== false || !is_string($password)
        || strlen($password) < 12 || strlen($password) > 72 || str_contains($password, "\0")) {
        reply(400, ['error' => 'Enter a valid email and a password of 12 to 72 bytes']);
    }
    $email = strtolower($email);
    throttle($db, $action . ':ip:' . hash('sha256', $_SERVER['REMOTE_ADDR'] ?? ''), $action === 'login' ? 50 : 10, $now);
    throttle($db, $action . ':email:' . hash('sha256', $email), $action === 'login' ? 10 : 3, $now);

    if ($action === 'login') {
        $account = query($db, 'SELECT a.password_hash, p.id AS profile_id
            FROM accounts a LEFT JOIN profiles p ON a.id = p.account_id WHERE a.email = ?', [$email])->fetch(PDO::FETCH_ASSOC);
        $dummyHash = '$2y$12$VlsZT/7smFUVzb8jK7ifKehE0V79MhlEbK2QNC4uPXrnuJG7xTdkq';
        if (!password_verify($password, $account['password_hash'] ?? $dummyHash) || empty($account['profile_id'])) {
            reply(401, ['error' => 'Invalid credentials or email confirmation pending']);
        }
        if (!session_regenerate_id(true)) {
            throw new RuntimeException('Could not renew profile session');
        }
        $_SESSION = ['profile' => $account['profile_id'], 'expires' => $now + 43200,
            'credential' => hash('sha256', $account['password_hash'])];
        reply(200, ['signedIn' => true]);
    }

    $accountId = bin2hex(random_bytes(16));
    $token = bin2hex(random_bytes(32));
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $db->beginTransaction();
    $insert = query($db, 'INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash
        WHERE accounts.verified_at IS NULL RETURNING id', [$accountId, $email, $hash, $now]);
    $pending = $insert->fetchColumn();
    $insert->closeCursor();
    if ($pending) {
        query($db, 'INSERT INTO email_verifications VALUES (?, ?, ?)
            ON CONFLICT(account_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at',
            [$pending, hash('sha256', $token), $now + 86400]);
    }
    $db->commit();
    if ($pending) {
        try {
            sendProfileMail($email, 'Confirm your Q3Rally account',
                "Confirm your account within 24 hours:\r\n" . $origin . '/garage/#verify=' . $token);
        } catch (RuntimeException $error) {
            error_log($error->getMessage());
        }
    }
    reply(202, ['message' => 'If registration can proceed, a confirmation link will be sent to your email.']);
} catch (Throwable $error) {
    error_log('Q3Rally profile request failed: ' . get_class($error));
    reply(503, ['error' => 'Profile service unavailable']);
}
