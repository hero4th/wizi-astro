#!/usr/bin/env python3
"""
Sincroniza un directorio local con un servidor FTP.

LEGADO: la implementación activa es scripts/deploy-ftp.mjs (Node). Este archivo
se conserva como referencia y como respaldo si la versión Node fallara; el
script normal ya no lo usa y no requiere Python.

No imprime ni registra la contraseña: la lee de FTP_PASS.

Dos modos:

- FTP incremental (por defecto en el script de bash si se usa --ftp): sube solo
  los archivos que cambiaron, comparando el manifiesto de la subida anterior.
- ZIP (--zip): comprime los cambios en un solo archivo, lo sube y un PHP
  temporal lo descomprime en el servidor. Con --limpiar reemplaza todo el
  build viejo, dejando intactos .htaccess, cgi-bin, .well-known y los php.ini.

En ambos modos solo se borra lo que puso este script, salvo --limpiar, que
hace un reemplazo total del contenido del sitio.
"""

from __future__ import annotations

import argparse
import ftplib
import hashlib
import io
import json
import os
import posixpath
import secrets
import shutil
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

MANIFEST_NAME = ".deploy-manifest.json"
CHUNK = 1024 * 1024

# Ejecutor temporal que se sube junto al ZIP. Se borra a sí mismo después de
# extraer. El token va en el nombre y en una cabecera; sin él responde 403.
PHP_TEMPLATE = r'''<?php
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
'''


def log(msg: str = "") -> None:
    print(msg, flush=True)


def human(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{int(n)} B"
        n /= 1024
    return f"{n:.1f} GB"


def connect(cfg: dict) -> ftplib.FTP:
    ftp = ftplib.FTP()
    ftp.encoding = "utf-8"
    ftp.connect(cfg["host"], cfg["port"], timeout=90)
    ftp.login(cfg["user"], cfg["pass"])
    ftp.set_pasv(True)
    try:
        ftp.voidcmd("TYPE I")
    except ftplib.all_errors:
        pass
    return ftp


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            block = fh.read(CHUNK)
            if not block:
                break
            h.update(block)
    return h.hexdigest()


def normalize_base(path: str) -> str:
    path = "/" + (path or "").strip("/")
    return path if path != "" else "/"


def rel_from(base: str, remote_path: str) -> str | None:
    prefix = base if base.endswith("/") else base + "/"
    if prefix == "/":
        return remote_path.lstrip("/")
    if remote_path.startswith(prefix):
        return remote_path[len(prefix):]
    return None


def scan_remote(ftp: ftplib.FTP, base: str) -> dict[str, dict]:
    """Devuelve {ruta_relativa: facts} usando MLSD (si el servidor lo soporta)."""
    found: dict[str, dict] = {}

    def walk(path: str) -> None:
        try:
            entries = list(ftp.mlsd(path))
        except ftplib.error_perm as exc:
            log(f"   ! no se pudo listar {path}: {exc}")
            return
        for name, facts in entries:
            if name in (".", ".."):
                continue
            full = posixpath.join(path, name)
            kind = facts.get("type")
            if kind == "dir":
                walk(full)
            elif kind == "file":
                rel = rel_from(base, full)
                if rel:
                    found[rel] = facts

    walk(base)
    return found


def fetch_manifest(ftp: ftplib.FTP, base: str) -> dict:
    buf = io.BytesIO()
    path = posixpath.join(base, MANIFEST_NAME)
    try:
        ftp.retrbinary("RETR " + path, buf.write)
    except ftplib.all_errors:
        return {}
    try:
        data = json.loads(buf.getvalue().decode("utf-8"))
        return data if isinstance(data, dict) else {}
    except (ValueError, UnicodeDecodeError):
        return {}


def ensure_dir(ftp: ftplib.FTP, base: str, rel_dir: str) -> None:
    ftp.cwd(base)
    if not rel_dir or rel_dir == ".":
        return
    for part in rel_dir.split("/"):
        if not part:
            continue
        try:
            ftp.cwd(part)
        except ftplib.error_perm:
            ftp.mkd(part)
            ftp.cwd(part)


def collect_local(root: str) -> dict[str, dict]:
    files: dict[str, dict] = {}
    root = os.path.abspath(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in (".git", "node_modules"))
        for name in sorted(filenames):
            if name in (".DS_Store", "Thumbs.db"):
                continue
            full = os.path.join(dirpath, name)
            if os.path.islink(full) or not os.path.isfile(full):
                continue
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            if rel == MANIFEST_NAME:
                continue
            st = os.stat(full)
            files[rel] = {
                "local": full,
                "size": st.st_size,
                "sha256": sha256_file(full),
            }
    return files


def upload_one(cfg: dict, base: str, rel: str, local: str, progress=None) -> None:
    parent = posixpath.dirname(rel)
    remote_dir = posixpath.join(base, parent) if parent else base
    last_error: Exception | None = None
    for attempt in range(1, 4):
        ftp = None
        try:
            ftp = connect(cfg)
            ftp.cwd(remote_dir)
            with open(local, "rb") as fh:
                ftp.storbinary(
                    "STOR " + posixpath.basename(rel),
                    fh,
                    blocksize=256 * 1024,
                    callback=progress,
                )
            try:
                ftp.quit()
            except ftplib.all_errors:
                ftp.close()
            return
        except Exception as exc:  # noqa: BLE001 - se reintenta cualquier fallo de red/FTP
            last_error = exc
            if ftp is not None:
                try:
                    ftp.close()
                except Exception:
                    pass
            if attempt < 3:
                time.sleep(1.5 * attempt)
    raise RuntimeError(f"{rel}: {last_error}")


def upload_manifest(cfg: dict, base: str, manifest: dict) -> None:
    payload = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8")
    ftp = connect(cfg)
    try:
        ftp.cwd(base)
        ftp.storbinary("STOR " + MANIFEST_NAME, io.BytesIO(payload))
    finally:
        try:
            ftp.quit()
        except ftplib.all_errors:
            ftp.close()


def delete_files(cfg: dict, base: str, rels: list[str]) -> int:
    if not rels:
        return 0
    ftp = connect(cfg)
    deleted = 0
    try:
        for rel in rels:
            full = posixpath.join(base, rel)
            try:
                ftp.delete(full)
                deleted += 1
                log(f"   - borrado {rel}")
            except ftplib.error_perm as exc:
                log(f"   ! no se pudo borrar {rel}: {exc}")
    finally:
        try:
            ftp.quit()
        except ftplib.all_errors:
            ftp.close()
    return deleted


def make_progress(label: str, total: int):
    state = {"sent": 0, "next": 0}

    def callback(block: bytes) -> None:
        state["sent"] += len(block)
        pct = min(100, int(state["sent"] * 100 / max(total, 1)))
        if pct >= state["next"]:
            log(f"   … {label}: {pct}% ({human(state['sent'])}/{human(total)})")
            state["next"] = pct + 10

    return callback


def build_zip(root: str, rels: list[str], meta: dict, out_path: str) -> None:
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.writestr("_deploy_meta.json", json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
        for rel in rels:
            zf.write(os.path.join(root, rel), arcname=rel)


class PhpDeployError(RuntimeError):
    def __init__(self, message: str, safe_cleanup: bool):
        super().__init__(message)
        self.safe_cleanup = safe_cleanup


def trigger_php(url: str, token: str) -> tuple[int, str]:
    req = urllib.request.Request(
        url,
        data=b"",
        method="POST",
        headers={
            "X-Deploy-Token": token,
            "User-Agent": "proacademy-deploy/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=900) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")
        raise PhpDeployError(f"HTTP {exc.code}: {body}", True) from exc
    except Exception as exc:  # noqa: BLE001 - timeout, DNS, TLS, etc.
        raise PhpDeployError(str(exc), False) from exc


def deploy_zip_mode(
    cfg: dict,
    base: str,
    root: str,
    local_files: dict[str, dict],
    to_upload: list[str],
    to_delete: list[str],
    url: str,
    limpiar: bool,
) -> int:
    if not url:
        log("El modo ZIP necesita una URL pública para llamar al extractor PHP.")
        return 2

    started = time.time()
    mode = "full" if limpiar else "sync"
    tempdir = tempfile.mkdtemp(prefix="proacademy-deploy-")
    zip_path = os.path.join(tempdir, "build.zip")
    token = secrets.token_hex(16)
    zip_name = f"_deploy_{token}.zip"
    php_name = f"_deploy_{token}.php"
    php_path = os.path.join(tempdir, php_name)
    triggered = False

    manifest = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "url": url,
        "commit": os.environ.get("DEPLOY_COMMIT", ""),
        "files": {
            rel: {"size": info["size"], "sha256": info["sha256"]}
            for rel, info in sorted(local_files.items())
        },
    }
    meta = {
        "mode": mode,
        "delete": to_delete,
        "manifest": manifest,
    }

    try:
        log(f"Comprimiendo {len(to_upload)} archivos…")
        build_zip(root, to_upload, meta, zip_path)
        zip_size = os.path.getsize(zip_path)
        log(f"   ZIP: {human(zip_size)}")

        with open(php_path, "w", encoding="utf-8") as fh:
            fh.write(
                PHP_TEMPLATE.replace("__TOKEN__", token).replace("__ZIP_NAME__", zip_name)
            )

        log(f"Subiendo el ZIP por FTP…")
        upload_one(cfg, base, zip_name, zip_path, progress=make_progress("ZIP", zip_size))
        ok("ZIP subido")

        log("Subiendo el extractor temporal…")
        upload_one(cfg, base, php_name, php_path)

        log("Descomprimiendo y limpiando en el servidor…")
        triggered = True
        status, body = trigger_php(url.rstrip("/") + "/" + php_name, token)
        log(f"   respuesta HTTP {status}: {body.strip()}")
        try:
            result = json.loads(body)
        except ValueError as exc:
            raise PhpDeployError("respuesta inválida del extractor", True) from exc
        if not isinstance(result, dict) or not result.get("ok"):
            raise PhpDeployError(f"el extractor falló: {result}", True)

        elapsed = max(time.time() - started, 0.001)
        log("")
        log(f"Archivos movidos: {result.get('moved', '?')}")
        log(f"Archivos borrados: {result.get('deleted', '?')}")
        log(f"Tiempo:            {elapsed:.1f} s")
        return 0
    except PhpDeployError as exc:
        log(f"   ✗ {exc}")
        if exc.safe_cleanup:
            log("   Limpiando ZIP y extractor remotos…")
            delete_files(cfg, base, [zip_name, php_name])
        else:
            log("   No se borran los temporales: la extracción podría seguir en curso.")
            log(f"   Revisa y borra a mano: {zip_name} y {php_name}")
        return 1
    except Exception as exc:  # noqa: BLE001 - fallo de FTP antes de ejecutar PHP
        log(f"   ✗ {exc}")
        if not triggered:
            log("   Limpiando temporales remotos…")
            delete_files(cfg, base, [zip_name, php_name])
        return 1
    finally:
        shutil.rmtree(tempdir, ignore_errors=True)


def ok(msg: str) -> None:
    log(f"   ✓ {msg}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sube un directorio por FTP comparando un manifiesto.")
    parser.add_argument("--local", required=True, help="Directorio local a subir (p. ej. dist)")
    parser.add_argument("--remote", default="/", help="Directorio remoto base (por defecto /)")
    parser.add_argument("--url", default="", help="URL pública para dejarla en el manifiesto")
    parser.add_argument("--jobs", type=int, default=3, help="Subidas simultáneas (por defecto 3)")
    parser.add_argument("--dry-run", action="store_true", help="Solo mostrar qué haría")
    parser.add_argument("--zip", action="store_true", help="Comprimir los cambios y descomprimir en el servidor")
    parser.add_argument("--limpiar", action="store_true", help="Con --zip: reemplazar todo el build viejo")
    args = parser.parse_args()

    cfg = {
        "host": os.environ.get("FTP_HOST", "").strip(),
        "port": int(os.environ.get("FTP_PORT", "21")),
        "user": os.environ.get("FTP_USER", "").strip(),
        "pass": os.environ.get("FTP_PASS", ""),
    }
    missing = [key for key, value in (("FTP_HOST", cfg["host"]), ("FTP_USER", cfg["user"]), ("FTP_PASS", cfg["pass"])) if not value]
    if missing:
        log("Faltan variables de entorno: " + ", ".join(missing))
        return 2

    base = normalize_base(args.remote)
    root = os.path.abspath(args.local)
    if not os.path.isfile(os.path.join(root, "index.html")):
        log(f"No parece un build de Astro: falta {os.path.join(root, 'index.html')}")
        return 2

    log(f"Local:  {root}")
    log(f"Remoto: {cfg['user']} · {cfg['host']}:{base}")

    log("Calculando hashes locales…")
    local_files = collect_local(root)
    log(f"   {len(local_files)} archivos, {human(sum(f['size'] for f in local_files.values()))}")

    ftp = connect(cfg)
    try:
        log("Leyendo el estado remoto…")
        remote_files = scan_remote(ftp, base)
        manifest = fetch_manifest(ftp, base)
    finally:
        try:
            ftp.quit()
        except ftplib.all_errors:
            ftp.close()

    old_manifest = manifest.get("files", {}) if isinstance(manifest.get("files"), dict) else {}
    log(f"   {len(remote_files)} archivos remotos, manifiesto {'sí' if old_manifest else 'no'}")

    to_upload: list[str] = []
    unchanged = 0
    for rel, info in local_files.items():
        remote = remote_files.get(rel)
        old_sha = old_manifest.get(rel, {}).get("sha256") if isinstance(old_manifest.get(rel), dict) else None
        if remote is None or int(remote.get("size", -1)) != info["size"] or old_sha != info["sha256"]:
            to_upload.append(rel)
        else:
            unchanged += 1

    # Borrar solo lo que subió este script y ya no existe en el build actual.
    to_delete = sorted(rel for rel in old_manifest if rel not in local_files)

    if args.limpiar and not args.zip:
        log("--limpiar solo tiene sentido con --zip.")
        return 2

    if args.zip and args.limpiar:
        # Reemplazo total: el PHP aparta todo el build viejo y pone este.
        to_upload = sorted(local_files)
        to_delete = []
        unchanged = 0

    if args.zip:
        log(f"Modo: ZIP {'completo (reemplaza el build viejo)' if args.limpiar else 'incremental'}")
    else:
        log("Modo: FTP incremental")
    log(f"Plan: {len(to_upload)} por subir, {unchanged} sin cambios, {len(to_delete)} por borrar")

    if args.dry_run:
        for rel in to_upload:
            log(f"   ↑ {rel} ({human(local_files[rel]['size'])})")
        for rel in to_delete:
            log(f"   - {rel}")
        return 0

    if args.zip:
        if not to_upload and not to_delete:
            log("El servidor ya estaba al día.")
            return 0
        return deploy_zip_mode(
            cfg, base, root, local_files, to_upload, to_delete, args.url, args.limpiar
        )

    dirs = sorted(
        {posixpath.dirname(rel) for rel in to_upload if posixpath.dirname(rel)},
        key=lambda p: (p.count("/"), p),
    )
    if dirs:
        log("Creando carpetas remotas…")
        ftp = connect(cfg)
        try:
            for rel_dir in dirs:
                ensure_dir(ftp, base, rel_dir)
        finally:
            try:
                ftp.quit()
            except ftplib.all_errors:
                ftp.close()

    uploaded = 0
    uploaded_bytes = 0
    failures: list[str] = []
    lock = threading.Lock()
    started = time.time()
    total = len(to_upload)

    if total:
        log("Subiendo archivos…")
        with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
            futures = {
                pool.submit(upload_one, cfg, base, rel, local_files[rel]["local"]): rel
                for rel in to_upload
            }
            for future in as_completed(futures):
                rel = futures[future]
                try:
                    future.result()
                    with lock:
                        uploaded += 1
                        uploaded_bytes += local_files[rel]["size"]
                        log(f"   ↑ [{uploaded}/{total}] {rel} ({human(local_files[rel]['size'])})")
                except Exception as exc:  # noqa: BLE001
                    failures.append(str(exc))
                    log(f"   ✗ {exc}")

    deleted = 0
    if not failures and to_delete:
        log("Borrando archivos que ya no forman parte del sitio…")
        deleted = delete_files(cfg, base, to_delete)

    elapsed = max(time.time() - started, 0.001)
    log("")
    log(f"Subidos:     {uploaded} ({human(uploaded_bytes)})")
    log(f"Sin cambios: {unchanged}")
    log(f"Borrados:    {deleted}")
    log(f"Tiempo:      {elapsed:.1f} s ({human(uploaded_bytes / elapsed)}/s)")

    if failures:
        log(f"Fallaron {len(failures)} archivos. No se actualiza el manifiesto.")
        return 1

    if not to_upload and not to_delete:
        log("El servidor ya estaba al día.")
        return 0

    new_manifest = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "url": args.url,
        "commit": os.environ.get("DEPLOY_COMMIT", ""),
        "files": {
            rel: {"size": info["size"], "sha256": info["sha256"]}
            for rel, info in sorted(local_files.items())
        },
    }
    upload_manifest(cfg, base, new_manifest)
    log("Manifiesto remoto actualizado.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
