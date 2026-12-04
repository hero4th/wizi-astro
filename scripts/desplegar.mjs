#!/usr/bin/env node
/**
 * Despliega el sitio a test.proacademymx.com por FTP.
 *
 *   node scripts/desplegar.mjs              compila y sube en ZIP incremental
 *   node scripts/desplegar.mjs --zip        igual que arriba
 *   node scripts/desplegar.mjs --ftp        sube archivo por archivo
 *   node scripts/desplegar.mjs --zip --limpiar  reemplaza todo el build viejo
 *   node scripts/desplegar.mjs --sin-build  sube el dist/ que ya existe
 *   node scripts/desplegar.mjs --dry-run    muestra qué subiría, sin tocar el servidor
 *
 * POR QUÉ EXISTE
 * Netlify cobra créditos por deploy. test.proacademymx.com es un servidor FTP
 * normal (cPanel) para probar la rama propuesta-blog-estatico sin gastar esos
 * créditos. Este script compila en local y despliega solo lo que cambió.
 *
 * Solo necesita Node 20.3+ (el mismo que exige Astro). No necesita Python ni
 * bash. En Windows funciona desde CMD o PowerShell.
 *
 * LÍMITE IMPORTANTE
 * En el FTP solo hay archivos estáticos. Las rutas que dependen de Netlify
 * Functions (/admin y /api/contact) NO funcionan en test: no hay runtime de
 * servidor. El resto del sitio público sí.
 *
 * CREDENCIALES
 * Van en .env.deploy (ignorado por git), nunca en este archivo. Ver
 * docs/DESPLIEGUE-FTP-TEST.md para la plantilla.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOTOR = path.join(RAIZ, 'scripts', 'deploy-ftp.mjs');
const ES_WINDOWS = process.platform === 'win32';

// ---------------------------------------------------------------------------
// Salida con color
// ---------------------------------------------------------------------------

const titulo = (texto) => console.log(`\n\x1b[1m── ${texto}\x1b[0m`);
const ok = (texto) => console.log(`   \x1b[32m✓\x1b[0m ${texto}`);
const aviso = (texto) => console.log(`   \x1b[33m!\x1b[0m ${texto}`);
const error = (texto) => console.error(`   \x1b[31m✗\x1b[0m ${texto}`);

const AYUDA = `Uso: node scripts/desplegar.mjs [test|beta] [opciones]

En Windows: scripts\\desplegar.cmd [opciones]
En Linux/macOS: ./scripts/desplegar.sh [opciones]

Opciones:
  --zip          Comprime los cambios y descomprime en el servidor (por defecto).
  --ftp          Sube archivo por archivo, sin ZIP (modo anterior).
  --limpiar      Con --zip: aparta el build viejo y deja solo el nuevo.
  --sin-build    No compila; sube el dist/ existente.
  --dry-run      Muestra qué se subiría y qué se borraría, sin tocar el servidor.
  -h, --help     Muestra esta ayuda.

Variables (en .env.deploy o en el entorno):
  FTP_HOST       Servidor FTP.           Ej.: ftp.proacademymx.com
  FTP_USER       Usuario FTP.            Ej.: test_proacademymx_deploy@proacademymx.com
  FTP_PASS       Contraseña FTP.
  FTP_PORT       Puerto FTP.             Por defecto 21.
  FTP_DIR        Carpeta remota.         Ej.: /  (el usuario ya está enjaulado ahí)
  DEPLOY_URL     URL pública.            Ej.: https://test.proacademymx.com/
  DEPLOY_JOBS    Subidas simultáneas.    Por defecto 3.
`;

// ---------------------------------------------------------------------------
// Entorno
// ---------------------------------------------------------------------------

/**
 * Lee .env y .env.deploy sin ejecutar el archivo.
 *
 * Tolera CRLF (Bloc de notas), BOM, comentarios, "export " y comillas. El
 * segundo archivo pisa al primero, igual que antes con `.` en bash.
 */
function cargarEnv(archivo) {
  const ruta = path.join(RAIZ, archivo);
  if (!fs.existsSync(ruta)) return false;

  const contenido = fs.readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '');
  for (const linea of contenido.split(/\r?\n/)) {
    const limpia = linea.trim();
    if (!limpia || limpia.startsWith('#')) continue;
    const coincidencia = limpia.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!coincidencia) continue;
    const [, clave, bruto] = coincidencia;
    let valor = bruto.trim();
    if (
      (valor.startsWith('"') && valor.endsWith('"')) ||
      (valor.startsWith("'") && valor.endsWith("'"))
    ) {
      valor = valor.slice(1, -1);
    }
    process.env[clave] = valor;
  }
  return true;
}

function comprobarNode() {
  const [mayor, menor] = process.versions.node.split('.').map(Number);
  if (mayor < 20 || (mayor === 20 && menor < 3)) {
    error(`Node ${process.versions.node} es demasiado antiguo. Hace falta 20.3 o superior.`);
    return false;
  }
  return true;
}

function git(args, respaldo) {
  const resultado = spawnSync('git', args, { cwd: RAIZ, encoding: 'utf8' });
  if (resultado.status !== 0) return respaldo;
  return resultado.stdout.trim() || respaldo;
}

function isoUtc() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

// ---------------------------------------------------------------------------
// Programa principal
// ---------------------------------------------------------------------------

async function main() {
  let valores;
  let posicionales;
  try {
    ({ values: valores, positionals: posicionales } = parseArgs({
      options: {
        zip: { type: 'boolean', default: false },
        ftp: { type: 'boolean', default: false },
        incremental: { type: 'boolean', default: false },
        limpiar: { type: 'boolean', default: false },
        'sin-build': { type: 'boolean', default: false },
        'no-build': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
      allowPositionals: true,
    }));
  } catch (fallo) {
    error(fallo.message);
    console.error(AYUDA);
    return 2;
  }

  if (valores.help) {
    console.log(AYUDA);
    return 0;
  }

  for (const posicional of posicionales) {
    if (posicional !== 'test' && posicional !== 'beta') {
      error(`Opción desconocida: ${posicional}`);
      console.error(AYUDA);
      return 2;
    }
  }

  if (!comprobarNode()) return 2;

  const modo = valores.ftp || valores.incremental ? 'ftp' : 'zip';
  const limpiar = valores.limpiar;
  const sinBuild = valores['sin-build'] || valores['no-build'];
  const dryRun = valores['dry-run'];

  if (limpiar && modo !== 'zip') {
    error('--limpiar solo tiene sentido con --zip.');
    return 2;
  }

  cargarEnv('.env');
  const hayDeployEnv = cargarEnv('.env.deploy');

  const FTP_HOST = (process.env.FTP_HOST ?? '').trim() || 'ftp.proacademymx.com';
  const FTP_DIR = process.env.FTP_DIR ?? '/';
  let DEPLOY_URL = process.env.DEPLOY_URL ?? 'https://test.proacademymx.com/';
  DEPLOY_URL = `${DEPLOY_URL.replace(/\/+$/, '')}/`;
  const DEPLOY_JOBS = process.env.DEPLOY_JOBS ?? '3';

  process.env.FTP_HOST = FTP_HOST;
  process.env.FTP_DIR = FTP_DIR;
  process.env.DEPLOY_URL = DEPLOY_URL;
  process.env.DEPLOY_JOBS = DEPLOY_JOBS;

  if (!process.env.FTP_USER || !process.env.FTP_PASS) {
    error('Faltan FTP_USER o FTP_PASS. Crea .env.deploy (ver docs/DESPLIEGUE-FTP-TEST.md).');
    if (!hayDeployEnv) {
      aviso('No se encontró .env.deploy en la raíz del repo.');
    }
    return 2;
  }

  titulo(`Destino · ${DEPLOY_URL}`);
  console.log(`   ${process.env.FTP_USER} · ${FTP_HOST}:${FTP_DIR}`);

  // --- Compilar -----------------------------------------------------------
  if (sinBuild) {
    aviso('Se omite la compilación (--sin-build).');
  } else {
    titulo('Compilando');
    const resultado = ES_WINDOWS
      ? spawnSync('npm run build', { cwd: RAIZ, stdio: 'inherit', shell: true })
      : spawnSync('npm', ['run', 'build'], { cwd: RAIZ, stdio: 'inherit' });
    if (resultado.error) {
      error(`No se pudo ejecutar npm: ${resultado.error.message}`);
      return 2;
    }
    if (resultado.status !== 0) {
      error('la compilación falló');
      return resultado.status ?? 1;
    }
    ok('compilado');
  }

  const DIST = path.join(RAIZ, 'dist');
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    error('No existe dist/index.html. La compilación no produjo un sitio estático.');
    return 1;
  }

  // --- Marca de versión ---------------------------------------------------
  titulo('Subiendo');
  const commit = git(['rev-parse', '--short', 'HEAD'], 'sin-git');
  const commitLargo = git(['rev-parse', 'HEAD'], 'sin-git');
  const rama = git(['branch', '--show-current'], 'sin-rama');
  const estado = spawnSync('git', ['status', '--porcelain'], { cwd: RAIZ, encoding: 'utf8' });
  const sucio = estado.status === 0 && estado.stdout.trim().length > 0;
  const mensaje = git(['log', '-1', '--pretty=%s'], '');

  const info = {
    sitio: DEPLOY_URL,
    rama,
    commit,
    commit_largo: commitLargo,
    mensaje,
    working_tree_dirty: sucio,
    fecha: isoUtc(),
  };
  fs.writeFileSync(
    path.join(DIST, 'deploy-info.json'),
    `${JSON.stringify(info, null, 2)}\n`,
    'utf8',
  );
  console.log(`   ${commit} · ${rama}`);

  // --- Subir --------------------------------------------------------------
  const args = [
    MOTOR,
    '--local',
    DIST,
    '--remote',
    FTP_DIR,
    '--url',
    DEPLOY_URL,
    '--jobs',
    String(DEPLOY_JOBS),
  ];
  if (modo === 'zip') {
    args.push('--zip');
    if (limpiar) args.push('--limpiar');
  }
  if (dryRun) args.push('--dry-run');

  const subida = spawnSync(process.execPath, args, {
    cwd: RAIZ,
    stdio: 'inherit',
    env: { ...process.env, DEPLOY_COMMIT: commit },
  });

  if (subida.error) {
    error(`No se pudo ejecutar el motor de subida: ${subida.error.message}`);
    return 2;
  }
  if (subida.status !== 0) return subida.status ?? 1;

  if (dryRun) {
    titulo('Simulación terminada');
    aviso('No se subió nada. Quita --dry-run para desplegar.');
    return 0;
  }

  // --- Comprobar ----------------------------------------------------------
  titulo('Comprobando');

  try {
    const portada = await fetch(DEPLOY_URL, { signal: AbortSignal.timeout(30_000) });
    if (portada.status === 200) {
      ok('la portada responde 200');
    } else {
      aviso(`la portada respondió ${portada.status}`);
    }
  } catch (fallo) {
    aviso(`no se pudo comprobar la portada: ${fallo.message}`);
  }

  try {
    const remoto = await fetch(`${DEPLOY_URL}deploy-info.json?t=${Date.now()}`, {
      signal: AbortSignal.timeout(30_000),
    });
    const datos = await remoto.json();
    const remotoCommit = datos?.commit ?? '';
    if (remotoCommit === commit) {
      ok(`el servidor sirve el commit ${commit}`);
    } else {
      aviso(`el servidor dice commit '${remotoCommit || 'desconocido'}', local es '${commit}'`);
    }
  } catch {
    aviso(`no se pudo leer ${DEPLOY_URL}deploy-info.json`);
  }

  titulo('Listo');
  ok(`${DEPLOY_URL} actualizado`);
  aviso('Recuerda: /admin y /api/contact no funcionan en FTP (necesitan Netlify Functions).');
  return 0;
}

main()
  .then((codigo) => {
    process.exitCode = codigo;
  })
  .catch((fallo) => {
    error(fallo?.stack ?? String(fallo));
    process.exitCode = 1;
  });
