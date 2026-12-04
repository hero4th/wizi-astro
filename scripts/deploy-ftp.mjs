#!/usr/bin/env node
/**
 * Sincroniza un directorio local con un servidor FTP.
 *
 * Lo usa scripts/desplegar.mjs. No imprime ni registra la contraseña: la lee
 * de FTP_PASS.
 *
 * Dos modos:
 *
 * - FTP incremental: sube solo los archivos que cambiaron, comparando el
 *   manifiesto de la subida anterior.
 * - ZIP (--zip): comprime los cambios en un solo archivo, lo sube y el
 *   extractor PHP (scripts/deploy-extractor.php) lo descomprime en el
 *   servidor. Con --limpiar reemplaza todo el build viejo, dejando intactos
 *   .htaccess, cgi-bin, .well-known y los php.ini.
 *
 * En ambos modos solo se borra lo que puso este script, salvo --limpiar, que
 * hace un reemplazo total del contenido del sitio.
 *
 * Requiere Node 20.3+. No necesita Python.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Client, FileType } from 'basic-ftp';
import JSZip from 'jszip';

const MANIFEST_NAME = '.deploy-manifest.json';
const CHUNK = 1024 * 1024;
const posix = path.posix;

const PLANTILLA_PHP = new URL('./deploy-extractor.php', import.meta.url);

// ---------------------------------------------------------------------------
// Utilidades de salida
// ---------------------------------------------------------------------------

function log(msg = '') {
  console.log(msg);
}

function ok(msg) {
  log(`   ✓ ${msg}`);
}

function human(n) {
  const unidades = ['B', 'KB', 'MB', 'GB'];
  let valor = n;
  for (let i = 0; i < unidades.length; i++) {
    const unidad = unidades[i];
    if (valor < 1024 || unidad === 'GB') {
      return unidad === 'B' ? `${Math.trunc(valor)} B` : `${valor.toFixed(1)} ${unidad}`;
    }
    valor /= 1024;
  }
  return `${valor.toFixed(1)} GB`;
}

// ---------------------------------------------------------------------------
// FTP
// ---------------------------------------------------------------------------

function cfgDesdeEntorno() {
  return {
    host: (process.env.FTP_HOST ?? '').trim(),
    port: Number.parseInt(process.env.FTP_PORT ?? '21', 10),
    user: (process.env.FTP_USER ?? '').trim(),
    pass: process.env.FTP_PASS ?? '',
  };
}

async function conectar(cfg) {
  const cliente = new Client(90_000);
  cliente.ftp.verbose = false;
  await cliente.access({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.pass,
    secure: false,
  });
  return cliente;
}

async function cerrar(cliente) {
  if (!cliente) return;
  // Despedirse antes de cerrar: si solo se destruye el socket, el servidor deja
  // la sesión colgada y, tras varias subidas, empieza a responder con timeout.
  try {
    await cliente.send('QUIT');
  } catch {
    // el servidor puede cerrar él mismo; no es un error
  }
  try {
    cliente.close();
  } catch {
    // ignorar
  }
}

function normalizarBase(remoto) {
  const limpio = `/${(remoto ?? '').trim().replace(/^\/+|\/+$/g, '')}`;
  return limpio === '/' ? '/' : limpio;
}

function relativaDesde(base, rutaRemota) {
  const prefijo = base.endsWith('/') ? base : `${base}/`;
  if (prefijo === '/') return rutaRemota.replace(/^\//, '');
  return rutaRemota.startsWith(prefijo) ? rutaRemota.slice(prefijo.length) : null;
}

async function escanearRemoto(cliente, base) {
  const encontrados = {};

  async function recorrer(dir) {
    let entradas;
    try {
      entradas = await cliente.list(dir);
    } catch (error) {
      log(`   ! no se pudo listar ${dir}: ${error.message}`);
      return;
    }
    for (const entrada of entradas) {
      if (entrada.name === '.' || entrada.name === '..') continue;
      const completo = posix.join(dir, entrada.name);
      if (entrada.type === FileType.Directory) {
        await recorrer(completo);
      } else if (entrada.type === FileType.File) {
        const rel = relativaDesde(base, completo);
        if (rel) encontrados[rel] = { size: entrada.size };
      }
    }
  }

  await recorrer(base);
  return encontrados;
}

async function leerManifiesto(cliente, base) {
  const temporal = path.join(os.tmpdir(), `deploy-manifest-${process.pid}.json`);
  try {
    await cliente.downloadTo(temporal, posix.join(base, MANIFEST_NAME));
    const datos = JSON.parse(await fsp.readFile(temporal, 'utf8'));
    return datos && typeof datos === 'object' && !Array.isArray(datos) ? datos : {};
  } catch {
    return {};
  } finally {
    await fsp.rm(temporal, { force: true });
  }
}

async function asegurarDir(cliente, base, relDir) {
  if (!relDir || relDir === '.') return;
  await cliente.ensureDir(posix.join(base, relDir));
}

// ---------------------------------------------------------------------------
// Archivos locales
// ---------------------------------------------------------------------------

function sha256Archivo(ruta) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const flujo = fs.createReadStream(ruta);
    flujo.on('error', reject);
    flujo.on('data', (bloque) => hash.update(bloque));
    flujo.on('end', () => resolve(hash.digest('hex')));
  });
}

async function recolectarLocal(raiz) {
  const archivos = {};

  async function recorrer(dir) {
    const entradas = await fsp.readdir(dir, { withFileTypes: true });
    entradas.sort((a, b) => a.name.localeCompare(b.name));
    for (const entrada of entradas) {
      const nombre = entrada.name;
      const completo = path.join(dir, nombre);
      if (entrada.isSymbolicLink()) continue;
      if (entrada.isDirectory()) {
        if (nombre === '.git' || nombre === 'node_modules') continue;
        await recorrer(completo);
        continue;
      }
      if (!entrada.isFile()) continue;
      if (nombre === '.DS_Store' || nombre === 'Thumbs.db') continue;
      const rel = path.relative(raiz, completo).split(path.sep).join('/');
      if (rel === MANIFEST_NAME) continue;
      const info = await fsp.stat(completo);
      archivos[rel] = {
        local: completo,
        size: info.size,
        sha256: await sha256Archivo(completo),
      };
    }
  }

  await recorrer(raiz);

  // Orden estable, igual que el manifiesto.
  const ordenado = {};
  for (const rel of Object.keys(archivos).sort()) ordenado[rel] = archivos[rel];
  return ordenado;
}

// ---------------------------------------------------------------------------
// Subida archivo por archivo
// ---------------------------------------------------------------------------

function crearProgreso(etiqueta, total) {
  const estado = { enviado: 0, siguiente: 0 };
  return (bytesAcumulados) => {
    estado.enviado = bytesAcumulados;
    const pct = Math.min(100, Math.trunc((estado.enviado * 100) / Math.max(total, 1)));
    if (pct >= estado.siguiente) {
      log(`   … ${etiqueta}: ${pct}% (${human(estado.enviado)}/${human(total)})`);
      estado.siguiente = pct + 10;
    }
  };
}

async function subirUno(cfg, base, rel, local, progreso = null) {
  const padre = posix.dirname(rel);
  const dirRemoto = padre ? posix.join(base, padre) : base;
  let ultimoError = null;

  for (let intento = 1; intento <= 3; intento++) {
    let cliente = null;
    try {
      cliente = await conectar(cfg);
      await cliente.ensureDir(dirRemoto);
      if (progreso) {
        cliente.trackProgress((info) => progreso(info.bytesOverall));
      }
      await cliente.uploadFrom(local, posix.basename(rel));
      if (progreso) cliente.trackProgress();
      await cerrar(cliente);
      return;
    } catch (error) {
      ultimoError = error;
      await cerrar(cliente);
      if (intento < 3) {
        await new Promise((r) => setTimeout(r, 1500 * intento));
      }
    }
  }

  throw new Error(`${rel}: ${ultimoError?.message ?? ultimoError}`);
}

async function subirManifiesto(cfg, base, manifiesto) {
  const temporal = path.join(os.tmpdir(), `deploy-manifest-${process.pid}-nuevo.json`);
  const payload = `${JSON.stringify(manifiesto, null, 2)}\n`;
  await fsp.writeFile(temporal, payload, 'utf8');
  let cliente = null;
  try {
    cliente = await conectar(cfg);
    await cliente.uploadFrom(temporal, posix.join(base, MANIFEST_NAME));
  } finally {
    await cerrar(cliente);
    await fsp.rm(temporal, { force: true });
  }
}

async function borrarArchivos(cfg, base, rels) {
  if (!rels || rels.length === 0) return 0;
  let cliente = null;
  let borrados = 0;
  try {
    cliente = await conectar(cfg);
    for (const rel of rels) {
      const completo = posix.join(base, rel);
      try {
        await cliente.remove(completo);
        borrados++;
        log(`   - borrado ${rel}`);
        await podarDirVacio(cliente, base, posix.dirname(completo));
      } catch (error) {
        log(`   ! no se pudo borrar ${rel}: ${error.message}`);
      }
    }
  } finally {
    await cerrar(cliente);
  }
  return borrados;
}

async function podarDirVacio(cliente, base, dir) {
  let actual = dir;
  while (actual && actual !== base && actual !== '/' && actual.startsWith(base)) {
    try {
      await cliente.removeEmptyDir(actual);
    } catch {
      return;
    }
    actual = posix.dirname(actual);
  }
}

// El extractor PHP borra su carpeta temporal al terminar. Si un despliegue
// quedó a medias (corte de red, timeout del hosting), puede dejar
// .deploy_new_* o .deploy_old_*. Se limpian solo si llevan más de una hora:
// el token del extractor caduca a los 30 minutos, así que a esa altura ya no
// puede haber un despliegue en curso.
const PATRON_TEMPORAL = /^\.deploy_(?:new|old)_[0-9a-f]{16}$/;

async function limpiarTemporalesAntiguos(cfg, base, minutos = 60) {
  let cliente = null;
  try {
    cliente = await conectar(cfg);
    const entradas = await cliente.list(base);
    const limite = Date.now() - minutos * 60_000;
    for (const entrada of entradas) {
      if (entrada.type !== FileType.Directory || !PATRON_TEMPORAL.test(entrada.name)) continue;
      const fecha = entrada.modifiedAt instanceof Date ? entrada.modifiedAt.getTime() : Number.NaN;
      if (!Number.isFinite(fecha) || fecha > limite) continue;
      try {
        await cliente.removeDir(posix.join(base, entrada.name));
        log(`   - limpiado temporal antiguo ${entrada.name}`);
      } catch (error) {
        log(`   ! no se pudo limpiar ${entrada.name}: ${error.message}`);
      }
    }
  } catch {
    // La limpieza es best-effort: nunca debe hacer fallar un despliegue correcto.
  } finally {
    await cerrar(cliente);
  }
}

// ---------------------------------------------------------------------------
// Modo ZIP
// ---------------------------------------------------------------------------

class ErrorExtractor extends Error {
  constructor(mensaje, limpiezaSegura) {
    super(mensaje);
    this.limpiezaSegura = limpiezaSegura;
  }
}

async function construirZip(raiz, rels, meta, salida) {
  const zip = new JSZip();
  zip.file('_deploy_meta.json', JSON.stringify(meta));
  for (const rel of rels) {
    zip.file(rel, await fsp.readFile(path.join(raiz, rel)));
  }
  let ultimoTramo = 0;
  const contenido = await zip.generateAsync(
    {
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      platform: 'UNIX',
    },
    (info) => {
      // Solo se informa cada 10 % para no inundar la consola.
      const tramo = Math.floor(info.percent / 10);
      if (tramo > ultimoTramo) {
        ultimoTramo = tramo;
        log(`   … comprimiendo: ${tramo * 10}%`);
      }
    },
  );
  await fsp.writeFile(salida, contenido);
  return contenido.length;
}

async function dispararPhp(url, token) {
  let respuesta;
  try {
    respuesta = await fetch(url, {
      method: 'POST',
      headers: {
        'X-Deploy-Token': token,
        'User-Agent': 'proacademy-deploy/1.0',
      },
      signal: AbortSignal.timeout(900_000),
    });
  } catch (error) {
    throw new ErrorExtractor(error.message, false);
  }

  const cuerpo = await respuesta.text();
  if (!respuesta.ok) {
    throw new ErrorExtractor(`HTTP ${respuesta.status}: ${cuerpo.trim()}`, true);
  }
  return { estado: respuesta.status, cuerpo };
}

async function modoZip(cfg, base, raiz, archivosLocales, aSubir, aBorrar, url, limpiar) {
  if (!url) {
    log('El modo ZIP necesita una URL pública para llamar al extractor PHP.');
    return 2;
  }

  const inicio = Date.now();
  const modo = limpiar ? 'full' : 'sync';
  const token = crypto.randomBytes(16).toString('hex');
  const nombreZip = `_deploy_${token}.zip`;
  const nombrePhp = `_deploy_${token}.php`;
  const dirTemporal = await fsp.mkdtemp(path.join(os.tmpdir(), 'proacademy-deploy-'));
  const rutaZip = path.join(dirTemporal, 'build.zip');
  const rutaPhp = path.join(dirTemporal, nombrePhp);
  let disparado = false;

  const manifiesto = {
    generated: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    url,
    commit: process.env.DEPLOY_COMMIT ?? '',
    files: Object.fromEntries(
      Object.entries(archivosLocales).map(([rel, info]) => [
        rel,
        { size: info.size, sha256: info.sha256 },
      ]),
    ),
  };
  const meta = { mode: modo, delete: aBorrar, manifest: manifiesto };

  try {
    log(`Comprimiendo ${aSubir.length} archivos…`);
    const tamZip = await construirZip(raiz, aSubir, meta, rutaZip);
    log(`   ZIP: ${human(tamZip)}`);

    const plantilla = await fsp.readFile(PLANTILLA_PHP, 'utf8');
    await fsp.writeFile(
      rutaPhp,
      plantilla.replaceAll('__TOKEN__', token).replaceAll('__ZIP_NAME__', nombreZip),
      'utf8',
    );

    log('Subiendo el ZIP por FTP…');
    await subirUno(cfg, base, nombreZip, rutaZip, crearProgreso('ZIP', tamZip));
    ok('ZIP subido');

    log('Subiendo el extractor temporal…');
    await subirUno(cfg, base, nombrePhp, rutaPhp);

    log('Descomprimiendo y limpiando en el servidor…');
    disparado = true;
    const { estado, cuerpo } = await dispararPhp(`${url.replace(/\/+$/, '')}/${nombrePhp}`, token);
    log(`   respuesta HTTP ${estado}: ${cuerpo.trim()}`);

    let resultado;
    try {
      resultado = JSON.parse(cuerpo);
    } catch {
      throw new ErrorExtractor('respuesta inválida del extractor', true);
    }
    if (!resultado || typeof resultado !== 'object' || resultado.ok !== true) {
      throw new ErrorExtractor(`el extractor falló: ${cuerpo.trim()}`, true);
    }

    const segundos = (Date.now() - inicio) / 1000;
    log('');
    log(`Archivos movidos: ${resultado.moved ?? '?'}`);
    log(`Archivos borrados: ${resultado.deleted ?? '?'}`);
    log(`Tiempo:            ${segundos.toFixed(1)} s`);

    await limpiarTemporalesAntiguos(cfg, base);
    return 0;
  } catch (error) {
    log(`   ✗ ${error.message}`);
    if (error instanceof ErrorExtractor) {
      if (error.limpiezaSegura) {
        log('   Limpiando ZIP y extractor remotos…');
        await borrarArchivos(cfg, base, [nombreZip, nombrePhp]);
      } else {
        log('   No se borran los temporales: la extracción podría seguir en curso.');
        log(`   Revisa y borra a mano: ${nombreZip} y ${nombrePhp}`);
      }
    } else if (!disparado) {
      log('   Limpiando temporales remotos…');
      await borrarArchivos(cfg, base, [nombreZip, nombrePhp]);
    }
    return 1;
  } finally {
    await fsp.rm(dirTemporal, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Programa principal
// ---------------------------------------------------------------------------

async function main() {
  let valores;
  try {
    ({ values: valores } = parseArgs({
      options: {
        local: { type: 'string' },
        remote: { type: 'string', default: '/' },
        url: { type: 'string', default: '' },
        jobs: { type: 'string', default: '3' },
        'dry-run': { type: 'boolean', default: false },
        zip: { type: 'boolean', default: false },
        limpiar: { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    log(error.message);
    return 2;
  }

  if (!valores.local) {
    log('Falta --local (por ejemplo: --local dist).');
    return 2;
  }

  const cfg = cfgDesdeEntorno();
  const faltan = [
    ['FTP_HOST', cfg.host],
    ['FTP_USER', cfg.user],
    ['FTP_PASS', cfg.pass],
  ]
    .filter(([, valor]) => !valor)
    .map(([nombre]) => nombre);
  if (faltan.length > 0) {
    log(`Faltan variables de entorno: ${faltan.join(', ')}`);
    return 2;
  }

  const base = normalizarBase(valores.remote);
  const raiz = path.resolve(valores.local);
  if (!fs.existsSync(path.join(raiz, 'index.html'))) {
    log(`No parece un build de Astro: falta ${path.join(raiz, 'index.html')}`);
    return 2;
  }

  log(`Local:  ${raiz}`);
  log(`Remoto: ${cfg.user} · ${cfg.host}:${base}`);

  log('Calculando hashes locales…');
  const archivosLocales = await recolectarLocal(raiz);
  const bytesTotales = Object.values(archivosLocales).reduce((suma, f) => suma + f.size, 0);
  log(`   ${Object.keys(archivosLocales).length} archivos, ${human(bytesTotales)}`);

  let cliente = null;
  let remotos;
  let manifiesto;
  try {
    log('Leyendo el estado remoto…');
    cliente = await conectar(cfg);
    remotos = await escanearRemoto(cliente, base);
    manifiesto = await leerManifiesto(cliente, base);
  } finally {
    await cerrar(cliente);
  }

  const manifiestoViejo =
    manifiesto && typeof manifiesto.files === 'object' && manifiesto.files !== null
      ? manifiesto.files
      : {};
  log(
    `   ${Object.keys(remotos).length} archivos remotos, manifiesto ${
      Object.keys(manifiestoViejo).length > 0 ? 'sí' : 'no'
    }`,
  );

  let aSubir = [];
  let sinCambios = 0;
  for (const [rel, info] of Object.entries(archivosLocales)) {
    const remoto = remotos[rel];
    const shaViejo =
      manifiestoViejo[rel] && typeof manifiestoViejo[rel] === 'object'
        ? manifiestoViejo[rel].sha256
        : null;
    if (remoto === undefined || Number(remoto.size) !== info.size || shaViejo !== info.sha256) {
      aSubir.push(rel);
    } else {
      sinCambios++;
    }
  }

  // Borrar solo lo que subió este script y ya no existe en el build actual.
  let aBorrar = Object.keys(manifiestoViejo)
    .filter((rel) => archivosLocales[rel] === undefined)
    .sort();

  if (valores.limpiar && !valores.zip) {
    log('--limpiar solo tiene sentido con --zip.');
    return 2;
  }

  if (valores.zip && valores.limpiar) {
    // Reemplazo total: el PHP aparta todo el build viejo y pone este.
    aSubir = Object.keys(archivosLocales).sort();
    aBorrar = [];
    sinCambios = 0;
  }

  log(
    valores.zip
      ? `Modo: ZIP ${valores.limpiar ? 'completo (reemplaza el build viejo)' : 'incremental'}`
      : 'Modo: FTP incremental',
  );
  log(`Plan: ${aSubir.length} por subir, ${sinCambios} sin cambios, ${aBorrar.length} por borrar`);

  if (valores['dry-run']) {
    for (const rel of aSubir) {
      log(`   ↑ ${rel} (${human(archivosLocales[rel].size)})`);
    }
    for (const rel of aBorrar) {
      log(`   - ${rel}`);
    }
    return 0;
  }

  if (valores.zip) {
    if (aSubir.length === 0 && aBorrar.length === 0) {
      log('El servidor ya estaba al día.');
      return 0;
    }
    return modoZip(
      cfg,
      base,
      raiz,
      archivosLocales,
      aSubir,
      aBorrar,
      valores.url,
      valores.limpiar,
    );
  }

  // --- Modo FTP incremental ---
  const dirs = [...new Set(aSubir.map((rel) => posix.dirname(rel)).filter(Boolean))].sort(
    (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
  );
  if (dirs.length > 0) {
    log('Creando carpetas remotas…');
    cliente = await conectar(cfg);
    try {
      for (const relDir of dirs) {
        await asegurarDir(cliente, base, relDir);
      }
    } finally {
      await cerrar(cliente);
    }
  }

  const inicio = Date.now();
  const total = aSubir.length;
  const jobs = Math.max(1, Number.parseInt(valores.jobs ?? '3', 10) || 3);
  const fallos = [];
  let subidos = 0;
  let bytesSubidos = 0;

  if (total > 0) {
    log('Subiendo archivos…');
    let indice = 0;
    async function trabajador() {
      for (;;) {
        const i = indice++;
        if (i >= total) return;
        const rel = aSubir[i];
        const info = archivosLocales[rel];
        try {
          await subirUno(cfg, base, rel, info.local);
          subidos++;
          bytesSubidos += info.size;
          log(`   ↑ [${subidos}/${total}] ${rel} (${human(info.size)})`);
        } catch (error) {
          fallos.push(error.message);
          log(`   ✗ ${error.message}`);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(jobs, total) }, () => trabajador()));
  }

  let borrados = 0;
  if (fallos.length === 0 && aBorrar.length > 0) {
    log('Borrando archivos que ya no forman parte del sitio…');
    borrados = await borrarArchivos(cfg, base, aBorrar);
  }

  const segundos = Math.max((Date.now() - inicio) / 1000, 0.001);
  log('');
  log(`Subidos:     ${subidos} (${human(bytesSubidos)})`);
  log(`Sin cambios: ${sinCambios}`);
  log(`Borrados:    ${borrados}`);
  log(`Tiempo:      ${segundos.toFixed(1)} s (${human(bytesSubidos / segundos)}/s)`);

  if (fallos.length > 0) {
    log(`Fallaron ${fallos.length} archivos. No se actualiza el manifiesto.`);
    return 1;
  }

  if (aSubir.length === 0 && aBorrar.length === 0) {
    log('El servidor ya estaba al día.');
    return 0;
  }

  const nuevoManifiesto = {
    generated: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    url: valores.url,
    commit: process.env.DEPLOY_COMMIT ?? '',
    files: Object.fromEntries(
      Object.entries(archivosLocales).map(([rel, info]) => [
        rel,
        { size: info.size, sha256: info.sha256 },
      ]),
    ),
  };
  await subirManifiesto(cfg, base, nuevoManifiesto);
  log('Manifiesto remoto actualizado.');
  return 0;
}

main()
  .then((codigo) => {
    process.exitCode = codigo;
  })
  .catch((error) => {
    log(`   ✗ ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
