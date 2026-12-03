<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
ignore_user_abort(true);
set_time_limit(900);
ini_set('display_errors', '0');
error_reporting(E_ALL);

$TOKEN = '__TOKEN__';
$ZIP_NAME = '__ZIP_NAME__';
$root = __DIR__;
$self = __FILE__;

function responder(array $data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

$given = $_SERVER['HTTP_X_DEPLOY_TOKEN'] ?? '';
if (!is_string($given) || !hash_equals($TOKEN, $given)) {
    responder(['ok' => false, 'error' => 'forbidden'], 403);
}

if (filemtime($self) < time() - 1800) {
    @unlink($self);
    responder(['ok' => false, 'error' => 'expirado'], 410);
}

$zipPath = $root . '/' . $ZIP_NAME;
if (!is_file($zipPath)) {
    responder(['ok' => false, 'error' => 'no existe el ZIP'], 404);
}
if (!class_exists('ZipArchive')) {
    responder(['ok' => false, 'error' => 'ZipArchive no disponible'], 500);
}

$zip = new ZipArchive();
if ($zip->open($zipPath) !== true) {
    responder(['ok' => false, 'error' => 'no se pudo abrir el ZIP'], 500);
}

$meta = null;
for ($i = 0; $i < $zip->numFiles; $i++) {
    $name = $zip->getNameIndex($i);
    if ($name === false) {
        continue;
    }
    $name = str_replace('\\', '/', $name);
    if ($name === '' || $name[0] === '/' || str_contains($name, "\0") || preg_match('#(^|/)\.\.(/|$)#', $name)) {
        $zip->close();
        responder(['ok' => false, 'error' => 'ruta insegura: ' . $name], 400);
    }
    if ($name === '_deploy_meta.json') {
        $meta = json_decode((string) $zip->getFromIndex($i), true);
    }
}

if (!is_array($meta) || !isset($meta['mode'], $meta['manifest']) || !is_array($meta['manifest'])) {
    $zip->close();
    responder(['ok' => false, 'error' => 'meta inválida'], 400);
}

$mode = $meta['mode'] === 'full' ? 'full' : 'sync';
$delete = isset($meta['delete']) && is_array($meta['delete']) ? $meta['delete'] : [];
$tmp = $root . '/.deploy_new_' . bin2hex(random_bytes(8));

if (!mkdir($tmp, 0755, true)) {
    $zip->close();
    responder(['ok' => false, 'error' => 'no se pudo crear el directorio temporal'], 500);
}
if (!$zip->extractTo($tmp)) {
    $zip->close();
    responder(['ok' => false, 'error' => 'falló la extracción'], 500);
}
$zip->close();

// La meta ya está en memoria: no hace falta conservarla en el directorio
// temporal, y así es imposible que quede como resto si algo falla al mover.
@unlink($tmp . '/_deploy_meta.json');

if (!is_file($tmp . '/index.html')) {
    if ($mode === 'full') {
        responder(['ok' => false, 'error' => 'el ZIP completo no contiene index.html'], 500);
    }
}

$protected = [
    '.htaccess', '.htpasswd', '.user.ini', '.ftpquota',
    'php.ini', 'cgi-bin', '.well-known', 'error_log', 'logs',
    '.deploy-manifest.json',
];
$isInternal = static function (string $name) use ($ZIP_NAME, $self): bool {
    return str_starts_with($name, '_deploy_')
        || str_starts_with($name, '.deploy_')
        || $name === $ZIP_NAME
        || $name === basename($self);
};
$isProtected = static function (string $name) use ($protected, $isInternal): bool {
    return in_array($name, $protected, true) || $isInternal($name);
};

function borrarRuta(string $path): void {
    if (is_link($path) || is_file($path)) {
        @unlink($path);
        return;
    }
    if (!is_dir($path)) {
        return;
    }
    foreach (scandir($path) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        borrarRuta($path . '/' . $entry);
    }
    @rmdir($path);
}

function restaurarBackup(string $backup, string $root): void {
    foreach (scandir($backup) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        @rename($backup . '/' . $entry, $root . '/' . $entry);
    }
}

// Si algo falla, no dejar el directorio temporal tirado en el docroot.
register_shutdown_function(static function () use ($tmp): void {
    if (is_dir($tmp)) {
        borrarRuta($tmp);
    }
});

$moved = 0;
$deleted = 0;

if ($mode === 'full') {
    $backup = $root . '/.deploy_old_' . bin2hex(random_bytes(8));
    if (!mkdir($backup, 0755, true)) {
        responder(['ok' => false, 'error' => 'no se pudo crear el respaldo temporal'], 500);
    }

    foreach (scandir($root) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..' || $entry === basename($tmp) || $isProtected($entry)) {
            continue;
        }
        if (!@rename($root . '/' . $entry, $backup . '/' . $entry)) {
            restaurarBackup($backup, $root);
            responder(['ok' => false, 'error' => 'no se pudo apartar ' . $entry], 500);
        }
    }

    $nuevosMovidos = [];
    foreach (scandir($tmp) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..' || $entry === '_deploy_meta.json') {
            continue;
        }
        if (!@rename($tmp . '/' . $entry, $root . '/' . $entry)) {
            foreach ($nuevosMovidos as $nuevo) {
                borrarRuta($root . '/' . $nuevo);
            }
            restaurarBackup($backup, $root);
            responder(['ok' => false, 'error' => 'no se pudo mover ' . $entry], 500);
        }
        $nuevosMovidos[] = $entry;
        $moved++;
    }

    borrarRuta($backup);
    borrarRuta($tmp);
} else {
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($tmp, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );
    foreach ($it as $item) {
        $rel = ltrim(str_replace('\\', '/', substr($item->getPathname(), strlen($tmp))), '/');
        if ($rel === '' || $rel === '_deploy_meta.json') {
            continue;
        }
        $dest = $root . '/' . $rel;
        if ($item->isDir()) {
            if (is_file($dest)) {
                @unlink($dest);
            }
            if (!is_dir($dest)) {
                @mkdir($dest, 0755, true);
            }
            continue;
        }
        if (is_dir($dest)) {
            borrarRuta($dest);
        }
        if (!is_dir(dirname($dest))) {
            @mkdir(dirname($dest), 0755, true);
        }
        if (!@rename($item->getPathname(), $dest)) {
            if (!@copy($item->getPathname(), $dest)) {
                responder(['ok' => false, 'error' => 'no se pudo escribir ' . $rel], 500);
            }
        }
        $moved++;
    }
    borrarRuta($tmp);

    foreach ($delete as $rel) {
        if (!is_string($rel)) {
            continue;
        }
        $rel = str_replace('\\', '/', $rel);
        if ($rel === '' || $rel[0] === '/' || preg_match('#(^|/)\.\.(/|$)#', $rel)) {
            continue;
        }
        $target = $root . '/' . $rel;
        if (is_file($target) || is_link($target)) {
            if (@unlink($target)) {
                $deleted++;
            }
        }
        $dir = dirname($target);
        while ($dir !== $root && $dir !== '.' && is_dir($dir) && count(scandir($dir) ?: []) === 2) {
            @rmdir($dir);
            $dir = dirname($dir);
        }
    }
}

$manifestJson = json_encode($meta['manifest'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
if ($manifestJson === false || @file_put_contents($root . '/.deploy-manifest.json', $manifestJson . "\n") === false) {
    responder(['ok' => false, 'error' => 'no se pudo escribir el manifiesto'], 500);
}

@unlink($zipPath);
register_shutdown_function(static function () use ($self): void {
    @unlink($self);
});

responder([
    'ok' => true,
    'mode' => $mode,
    'moved' => $moved,
    'deleted' => $deleted,
    'manifest_files' => count($meta['manifest']['files'] ?? []),
]);
