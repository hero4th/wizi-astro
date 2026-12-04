# AGENTS.md — Pro Academy MX (`proacademymx.com`)

Guía operativa para trabajar en local, en beta y en producción.

- **Última verificación:** 2026-12-03
- **Repo local:** `wizi-astro`
- **Producción:** <https://proacademymx.com>
- **Beta (Netlify):** <https://betaproacademymx.netlify.app>
- **Test (FTP/cPanel):** <https://test.proacademymx.com/>
- **Panel:** <https://proacademymx.com/admin>

> Regla de oro: **no hacer push a `main` sin aprobación explícita** y **no usar
> la base de datos de producción** en local ni en beta.
>
> Según la API de Netlify, producción se construye desde
> `luishdzl/proacademytest` rama `main`. `hero4th/wizi-astro@master` está un
> commit atrás y **hoy no dispara deploys**. Confirmar con Luis/Herón si se
> espera publicar desde `hero4th`.

---

## 1. Resumen ejecutivo

| Tema | Estado verificado (2026-12-03) |
|---|---|
| Producción | `proacademymx.com` ← sitio Netlify `proacademymx` ← `luishdzl/proacademytest@main` |
| Último deploy de producción | `f44caa6` — 2026-12-01 21:45 UTC (`Deploy triggered by hook: build_blogs`) |
| Cuenta Netlify de producción | `Professional Academy` (`contacto-bgqn5q`) |
| Beta (Netlify) | `betaproacademymx.netlify.app` ← `propuesta-blog-estatico@926bc66` |
| Cuenta Netlify de beta | `Luis Hernández's team` (`luis-hernandez-ky0fxje`) |
| Test (FTP/cPanel) | `test.proacademymx.com` ← build local de `propuesta-blog-estatico@926bc66` subido por FTP |
| Otra forma de publicar en test | `node scripts/desplegar.mjs` (no gasta créditos de Netlify) |
| Deploy automático de producción | Push a `main` y Build Hook `build_blogs` |
| ¿Push a `master` publica? | **No** (ni `luishdzl/master` ni `hero4th/master`) |
| Base de datos | Neon PostgreSQL |
| Sitio público | Estático; lee un snapshot generado en el build |
| Imágenes subidas desde `/admin` | Netlify Blobs, tienda `uploads` |
| Imágenes históricas | WordPress `cms.proacademymx.com` (64 de 73 portadas) |
| WordPress | **No apagar todavía** |
| Monitoreo / alertas | No configurado en el repo |
| Respaldos automáticos | No configurados en el repo |

---

## 2. Repositorios, ramas y dueños

### 2.1 Remotos de este repo

| Remoto | Repositorio | Uso |
|---|---|---|
| `origin` | `git@github.com:luishdzl/proacademytest.git` | Repo conectado a Netlify (producción y beta) |
| `hero4th` | `git@github.com:hero4th/wizi-astro.git` | Repo histórico/paralelo de Herón |
| `proacademy`, `proacademytest` | `git@github.com:luishdzl/proacademytest.git` | Alias del mismo repo |

`hero4th` corresponde, por inferencia, a **Herón**. Confirmar con Luis antes de
documentarlo como definitivo.

### 2.2 Ramas importantes

| Rama | Dónde | Commit | Estado |
|---|---|---|---|
| `main` | `origin` | `f44caa6` | **Producción** según Netlify |
| `propuesta-blog-estatico` | `origin` | `926bc66` | **Beta (Netlify) y test (FTP)**; 14 commits adelante de `main`, 1 atrás |
| `master` | `hero4th` y local | `9e4c372` | Misma línea que `main`, **1 commit atrás**; no despliega |
| `master` | `origin` | `0ef75e3` | Histórica de `luishdzl`; no despliega |
| `test` | `hero4th` | `884e1e9` | 5 commits adelante de `main`; su trabajo ya está en `propuesta-blog-estatico` |
| `migracion/node`, `netlify` | local | antiguas | No usar |

Comprobaciones:

```bash
git rev-list --left-right --count hero4th/master...origin/main
# 0   1   → hero4th/master no tiene nada que no esté en main; main tiene f44caa6

git rev-list --left-right --count origin/main...origin/propuesta-blog-estatico
# 1   14
```

### 2.3 Qué contiene `propuesta-blog-estatico`

Es la rama más avanzada y la que se publica en beta:

- URLs cortas de cursos: `/toefl-ibt/`, `/paa/`, `/piense-ii/`, `/sat/`, `/gre/`,
  `/gmat/`, etc.
- Ocultar `/cursos` y `/precios` (redirigen a `/`).
- Header con cursos expandible y precios por curso.
- Landings, precios y testimonios alineados a Figma (incluida PAA).
- Fix de categorías del blog sin slug.

Producción **todavía no** tiene esto: sirve `/cursos/paa/` y `/precios/`;
`/paa/`, `/piense-ii/` y `/toefl-ibt/` dan 404.

---

## 3. Producción (Netlify)

### 3.1 Datos del sitio

| Campo | Valor |
|---|---|
| Nombre | `proacademymx` |
| Site ID | `952101d7-a01e-4c53-a599-23599115d287` |
| Cuenta | `Professional Academy` (`contacto-bgqn5q`) |
| Dominio | `proacademymx.com` (`www` redirige 301 al apex) |
| Repo conectado | `luishdzl/proacademytest` |
| Rama de producción | `main` |
| URL Netlify | `https://proacademymx.netlify.app` |
| URL de deploy | `https://main--proacademymx.netlify.app` |
| Build Hook | `build_blogs` (variable `NETLIFY_BUILD_HOOK_URL`) |

### 3.2 Cómo se publica

1. Push/merge a `main` **o** disparo del Build Hook `build_blogs`.
2. Netlify ejecuta `npm run build`.
3. El `prebuild` (`scripts/generate-blog-snapshot.mjs`) consulta Neon y genera
   `src/data/blog-generated.json`.
4. Astro genera el sitio estático y Netlify lo publica.

Consecuencias:

- **Editar en `/admin` no publica nada.** Los cambios quedan en Neon hasta que
  se pulsa “Publicar cambios al sitio” (Build Hook) o se hace un deploy manual.
- Un push a `master` **no** publica. Producción escucha `main`.
- Cada deploy consume créditos de Netlify (~15 según la propuesta interna).
  Evitar builds por cada guardado.

### 3.3 Verificación rápida

```bash
curl -s https://api.netlify.com/api/v1/sites/proacademymx.netlify.app \
  | python3 -c 'import sys,json; d=json.load(sys.stdin)["published_deploy"]; print({k:d.get(k) for k in ["branch","commit_ref","created_at","context","title"]})'
```

Resultado esperado el 2026-12-03: `branch=main`, `commit_ref=f44caa6…`,
`context=production`.

---

## 4. Entornos de pruebas

**Sí hay entornos de pruebas desplegados**, aunque no son un staging formal.
Hoy hay dos, con el mismo código (`propuesta-blog-estatico@926bc66`):

| Entorno | URL | Cómo se publica |
|---|---|---|
| Beta (Netlify) | `https://betaproacademymx.netlify.app` | Automático: push a `propuesta-blog-estatico` |
| Test (FTP/cPanel) | `https://test.proacademymx.com/` | Manual: `node scripts/desplegar.mjs` |

`test.proacademymx.com` **sí resuelve** (198.59.144.25) y sirve por nginx. Su
`/deploy-info.json` confirmaba el 2026-12-03: `rama=propuesta-blog-estatico`,
`commit=926bc66`, `fecha=2026-12-03T17:31:40+00:00`. Ese registro traía
`working_tree_dirty: true`, así que test puede incluir cambios locales que no
están commiteados; no asumir que es idéntico byte a byte a beta.

> Ojo: el subdominio `test.proacademymx.com` **no** publica la rama `test` de
> `hero4th`. Publica `propuesta-blog-estatico`. La rama `test` es histórica y no
> debe usarse.

### 4.1 Beta (Netlify)

| Campo | Valor |
|---|---|
| URL | `https://betaproacademymx.netlify.app` |
| Nombre | `betaproacademymx` |
| Site ID | `888a9c9e-c219-49c7-a9e3-2e1e4444bb55` |
| Cuenta | `Luis Hernández's team` (`luis-hernandez-ky0fxje`) |
| Repo | `luishdzl/proacademytest` |
| Rama | `propuesta-blog-estatico` |
| Último deploy | `926bc66` — 2026-12-01 14:45 UTC |
| Dominio propio | No |
| Protegida con contraseña | **No** (pública) |

Comportamiento verificado:

| Ruta | Producción | Beta (Netlify) | Test (FTP) |
|---|---|---|---|
| `/` | 200 | 200 | 200 |
| `/paa/` | 404 | 200 | 200 |
| `/toefl-ibt/` | 404 | 200 | 200 |
| `/piense-ii/` | 404 | 200 | 200 |
| `/cursos/paa/` | 200 | 301 → `/paa/` | 500 (sin `_redirects`) |
| `/precios/` | 200 | 301 → `/` | 500 (sin `_redirects`) |
| `/blog/` | 200 | 200 | 200 |
| `/admin/login` | 200 | 200 | 500 (sin Functions) |

Advertencias:

- Beta es **pública** y está en otra cuenta de Netlify. Si va a tener datos
  sensibles, protegerla con contraseña o con Netlify Identity.
- **Verificar en Netlify** qué `DATABASE_URL` usa beta. Si hereda la de
  producción, cualquier edición en su `/admin` escribe en la base real.
- No hay branch deploy equivalente en el sitio de producción
  (`propuesta-blog-estatico--proacademymx.netlify.app` da 404).
- Beta y test son independientes: publicar en uno **no** actualiza el otro.

### 4.2 Test por FTP — otra forma de subir cambios

`scripts/desplegar.mjs` compila en local y publica el `dist/` en
`test.proacademymx.com` por FTP (cPanel). Existe para probar
`propuesta-blog-estatico` **sin gastar créditos de Netlify**.

```bash
# Linux / macOS / Git Bash
./scripts/desplegar.sh                     # compila y sube ZIP incremental
./scripts/desplegar.sh --dry-run           # solo muestra qué subiría

# Windows (CMD o PowerShell)
scripts\desplegar.cmd

# Cualquier sistema
node scripts/desplegar.mjs
node scripts/desplegar.mjs --sin-build     # sube el dist/ existente
node scripts/desplegar.mjs --zip --limpiar # reemplaza todo el build viejo
node scripts/desplegar.mjs --ftp           # archivo por archivo, sin ZIP
```

Flujo por defecto (ZIP incremental):

1. Ejecuta `npm run build` (salvo `--sin-build`).
2. Compara `dist/` con el manifiesto remoto `.deploy-manifest.json`.
3. Comprime solo los archivos cambiados y los sube por FTP.
4. Sube un extractor PHP temporal con token; extrae y limpia en el servidor.
5. Escribe `dist/deploy-info.json` con rama, commit y fecha.
6. Verifica que la portada responda 200 y que el servidor sirva ese commit.

Configuración: crear `.env.deploy` en la raíz (ignorado por git):

```bash
FTP_HOST=ftp.proacademymx.com
FTP_USER=test_proacademymx_deploy@proacademymx.com
FTP_PASS=...
FTP_DIR=/
DEPLOY_URL=https://test.proacademymx.com/
DEPLOY_JOBS=3
```

- `FTP_DIR=/` porque el usuario FTP ya está enjaulado en la raíz del subdominio.
- El script también acepta los posicionales `test` y `beta`, pero **ambos usan
  la misma configuración FTP** de `.env.deploy`; no seleccionan un destino
  distinto.
- Requisitos: Node >= 20.3, `npm ci`, y PHP 8 con `ZipArchive` en el servidor.
- Paquetes usados: `basic-ftp` y `jszip`.

Límites del FTP (importante antes de probar):

- Solo archivos estáticos: **`/admin` y `/api/contact` no funcionan** (necesitan
  Netlify Functions).
- Las imágenes subidas desde `/admin` viven en Netlify Blobs y no están en
  `dist/`.
- `_redirects` es de Netlify: los redirects no aplican salvo que estén en
  `.htaccess`. Por eso `/cursos/paa/` y `/precios/` dan 500 en test.
- Las rutas inexistentes pueden devolver 500 en vez de 404.

Detalle completo: `docs/DESPLIEGUE-FTP-TEST.md`.

---

## 5. Base de datos

### 5.1 Producción

- PostgreSQL serverless en **Neon**.
- `DATABASE_URL` se configura en Netlify (Builds + Functions).
- El sitio público **no consulta la base en runtime**: lee
  `src/data/blog-generated.json`, generado en el build.
- `/admin` sí consulta Neon en cada petición.
- Migraciones versionadas en `netlify/database/migrations/`.
- Esquema de referencia: `scripts/db-schema.sql`.

Tablas principales: `posts`, `snippets`, `admin_credentials`, `admin_users`,
`roles`, `permissions`, `role_permissions`, `login_attempts`,
`admin_action_attempts`.

### 5.2 Beta y test

No hay evidencia de una base separada para beta. Antes de probar cambios de
base de datos:

1. Revisar el scope de las variables en el sitio `betaproacademymx`.
2. Si comparte `DATABASE_URL` con producción, **no** ejecutar migraciones ni
   pruebas destructivas.
3. Lo recomendable es una rama de Neon exclusiva para beta.

En **test (`test.proacademymx.com`)** no hay `/admin` ni `/api/contact`: el FTP
sirve solo archivos estáticos. Las pruebas de base o de formulario se hacen en
beta o en local.

### 5.3 Base de datos de prueba local

`scripts/setup-test-db.mjs` aplica el esquema, siembra el usuario admin y carga
los 73 posts de `src/data/blog-fallback.json`.

```bash
DATABASE_URL_UNPOOLED='postgresql://usuario:password@host/db' \
ADMIN_PASSWORD_HASH='$2b$12$...' \
node scripts/setup-test-db.mjs
```

- `DATABASE_URL_UNPOOLED` puede sustituirse por `DATABASE_URL`.
- `ADMIN_PASSWORD_HASH` es un hash bcrypt, no la contraseña en claro:
  ```bash
  node -e "console.log(require('bcryptjs').hashSync('TuPasswordSegura!', 12))"
  ```
- El script es idempotente.
- Crea el usuario `admin@proacademymx.com` con rol `superadmin`.
- **Ojo en una base totalmente nueva:** `db-schema.sql` intenta crear
  `admin_users` a partir de `admin_credentials` antes de que el script siembre
  esas credenciales. Si el login no existe, vuelve a ejecutar el script (la
  segunda pasada lo crea) o inserta el usuario manualmente.
- No usar la `DATABASE_URL` de producción.

También se puede usar cualquier PostgreSQL local o una rama de Neon. La DB local
de Netlify CLI (`.netlify/state.json` → `postgres://localhost:44523/postgres`)
no se versiona y es solo para desarrollo.

---

## 6. Setup local desde cero

### 6.1 Requisitos

- **Node.js >= 20.3.0** (definido en `package.json`).
- npm (el repo usa `package-lock.json`; preferir `npm ci`).

### 6.2 Pasos

```bash
# 1. Clonar el repo conectado a Netlify
git clone git@github.com:luishdzl/proacademytest.git
cd proacademytest

# 2. Instalar dependencias exactas
npm ci

# 3. Crear el archivo de entorno local
cp .env.example .env
# Editar .env con DATABASE_URL, DATABASE_URL_UNPOOLED, SESSION_SECRET, etc.

# 4. Inicializar una base de prueba (opcional, necesario para /admin)
DATABASE_URL_UNPOOLED='postgresql://...' \
ADMIN_PASSWORD_HASH='$2b$12$...' \
node scripts/setup-test-db.mjs

# 5. Arrancar el sitio
npm run dev
# http://localhost:4321
# Panel: http://localhost:4321/admin/login
# Usuario: admin@proacademymx.com
```

Para trabajar en el cambio pendiente:

```bash
git switch propuesta-blog-estatico
npm ci
npm run dev
```

### 6.3 Publicar a test (FTP) — sin gastar créditos

Si quieres probar en `https://test.proacademymx.com/` sin usar Netlify:

```bash
# 1. Crear .env.deploy en la raíz con FTP_HOST, FTP_USER, FTP_PASS,
#    FTP_DIR y DEPLOY_URL (plantilla en la sección 4.2; no se versiona).
# 2. Simular y luego publicar:
node scripts/desplegar.mjs --dry-run
node scripts/desplegar.mjs
```

Esto compila localmente y sube solo lo que cambió. Ver sección 4.2 para los
modos `--sin-build`, `--zip --limpiar` y `--ftp`, y las limitaciones del FTP.

### 6.4 Variables mínimas para trabajar sin tocar producción

| Objetivo | Variables mínimas |
|---|---|
| Ver el sitio público en local | Ninguna. Sin DB, el blog usa `src/data/blog-fallback.json` |
| Usar `/admin` | `DATABASE_URL` + `SESSION_SECRET` |
| Probar el formulario de contacto | `SMTP_USER` + `SMTP_PASS` (+ `CONTACT_TO` opcional) |
| Usar “Publicar cambios al sitio” | `NETLIFY_BUILD_HOOK_URL` |
| Build con posts reales | `DATABASE_URL` |
| Analítica | Opcional (`PUBLIC_*`); dejar vacío en local |

**Nunca** usar en local la `DATABASE_URL` de producción.

### 6.5 Build local: ojo con `prebuild`

`npm run build` ejecuta primero `node scripts/generate-blog-snapshot.mjs`, que
**no carga `.env` automáticamente**. En Netlify funciona porque las variables ya
están en el entorno.

Para build local con la DB real:

```bash
set -a
. ./.env
set +a
npm run build
```

Alternativa equivalente:

```bash
node --env-file=.env scripts/generate-blog-snapshot.mjs
npx astro build
```

Si no hay `DATABASE_URL`, el prebuild genera `blog-generated.json` vacío y el
blog usa el fallback de 73 posts. El build no falla.

### 6.6 Pruebas y validaciones

```bash
npm run check
node --test scripts/paa-landing.test.mjs scripts/sat-landing.test.mjs \
  scripts/hour-price-picker.test.mjs scripts/blog-indexing.test.mjs
```

No hay CI configurado en el repo (no existe `.github/`). Las validaciones son
manuales antes de publicar.

---

## 7. Variables de entorno y secretos

### 7.1 Dónde viven

- **Producción:** Netlify → Site configuration → Environment variables del
  sitio `proacademymx`. El scope debe incluir **Functions** para SMTP, sesión y
  build hook.
- **Beta:** variables propias del sitio `betaproacademymx`. Verificar que no
  apunten a producción.
- **Test (FTP):** `.env.deploy` en la raíz (ignorado por git mediante `.env*`).
  Contiene las credenciales FTP; nunca se versiona.
- **Local:** `.env` (ignorado por git; nunca se versiona).
- **SMTP:** buzón de OquMail. Si se pierden, se restablecen desde el webmail.
- **No hay secretos en el repositorio.**

### 7.2 Variables

| Variable | Uso | ¿Obligatoria? |
|---|---|---|
| `DATABASE_URL` | Neon; admin y snapshot de build | Sí para admin/build con DB |
| `DATABASE_URL_UNPOOLED` | Scripts de esquema/migración | Solo scripts |
| `SESSION_SECRET` | Firmar sesiones de `/admin` | Sí para admin |
| `SMTP_USER` | Buzón de OquMail | Para el formulario |
| `SMTP_PASS` | Contraseña del buzón | Para el formulario |
| `CONTACT_TO` | Destinatario del formulario | Opcional |
| `NETLIFY_BUILD_HOOK_URL` | Botón “Publicar cambios” | Para publicar desde admin |
| `ADMIN_PASSWORD_HASH` | Seed de `setup-test-db.mjs` | Solo setup local |
| `PUBLIC_GTM_ID`, `PUBLIC_GA4_ID`, `PUBLIC_CLARITY_ID`, `PUBLIC_META_PIXEL_ID`, `PUBLIC_LINKEDIN_PARTNER_ID` | Analítica/marketing | Opcionales |
| `NETLIFY_DATABASE_URL` | Fallback del snapshot | Lo pone Netlify DB |
| `WP_GRAPHQL_ENDPOINT` | Legado de importación WordPress | No se usa en runtime |
| `FTP_HOST`, `FTP_USER`, `FTP_PASS`, `FTP_DIR` | Publicar a test por FTP (`scripts/desplegar.mjs`) | Solo para desplegar a test |
| `DEPLOY_URL`, `DEPLOY_JOBS` | URL destino y subidas simultáneas del FTP | Opcionales |

`SMTP_USER` es público (buzón de contacto), pero `SMTP_PASS` no. `netlify.toml`
excluye del escáner de secretos solo claves públicas o de ejemplo
(`SMTP_USER`, `UPLOAD_DIR`, `CONTACT_TO`, `CONTACT_FROM_NAME`).

### 7.3 Accesos

**Pendiente de confirmar con Luis:** quién tiene acceso a Netlify (las dos
cuentas), Neon y el webmail de OquMail, y dónde se guardan las credenciales
compartidas.

---

## 8. Blog, WordPress e imágenes

### 8.1 Blog

- El contenido editorial vive en **Neon** (`posts`).
- `/admin` crea/edita/publica en la DB.
- El sitio público se genera desde `src/data/blog-generated.json`.
- Si el snapshot está vacío, se usa `src/data/blog-fallback.json` (73 posts).
- `src/lib/wordpress.ts` es código heredado de la importación; no consulta
  WordPress en runtime.

### 8.2 Imágenes: estado real (2026-12-03)

No todas las imágenes están en Netlify. Hay tres orígenes:

| Origen | Qué contiene | Dónde se sirve |
|---|---|---|
| WordPress | Portadas históricas del blog | `cms.proacademymx.com` |
| Netlify Blobs | Imágenes subidas desde `/admin` | `/uploads/<uuid>.<ext>` |
| Repo | Diseño, logos, testimonios nuevos | `/images/...` |

Datos verificados:

- **64 de 73** posts tienen su imagen destacada en `cms.proacademymx.com`.
- 9 posts usan imágenes locales del repo.
- La home de producción referencia **29 imágenes** de `cms.proacademymx.com`.
- `/blog/` referencia 43 imágenes de `cms.proacademymx.com`.
- Beta muestra el mismo patrón.
- Las subidas de `/admin` sí viven en Netlify Blobs (tienda `uploads`), límite
  8 MB, formatos JPEG/PNG/WebP/GIF/SVG.

**No apagar WordPress todavía.** Si se apaga sin migrar, se rompen las portadas
de 64 artículos y parte del contenido/testimonios.

Plan documentado en
`docs/INFORME-DEPENDENCIA-WORDPRESS-Y-MIGRACION-NETLIFY.md`:

1. Respaldo e inventario.
2. Descarga y optimización.
3. Almacenamiento definitivo (Blobs o repo).
4. Reescritura de URLs en DB, fallback y testimonios.
5. Validación.
6. Retiro de WordPress.

Estimación: 3–6 días técnicos. **No hay fecha comprometida.**

### 8.3 Exportar / importar

`/admin/backup` genera un ZIP con posts, snippets e imágenes, y permite
importarlo. Sirve como respaldo manual.

---

## 9. Operación: monitoreo, créditos y respaldos

### 9.1 Monitoreo

En el repositorio **no hay** configuración de:

- Monitoreo de caídas / uptime.
- Sentry u otro reporte de errores.
- Alertas del formulario.
- Alertas de consumo de créditos.

Lo que sí existe:

- Logs de funciones en Netlify.
- Panel de uso/créditos de Netlify.
- Dashboard de Neon.

**Pendiente de confirmar en Netlify:** si hay notificaciones de deploy o alertas
configuradas fuera del repo. Recomendación: activar uptime + alerta de errores
del formulario + alerta de créditos/DB.

### 9.2 Créditos de Netlify

- Cada deploy de producción consume créditos (la propuesta interna estima 15).
- El plan Free incluye 300 créditos/mes según `docs/MIGRACION-NETLIFY.md`.
- Por eso el admin **no** dispara build al guardar; se publica manualmente.
- Revisar consumo en Netlify → Usage. No hay alerta automática en el repo.

### 9.3 Respaldos

- **No hay respaldo automático programado en el repo** (no hay cron, Netlify
  Scheduled Function ni GitHub Actions).
- Respaldo manual: `/admin/backup` (ZIP con posts, snippets e imágenes).
- Neon puede tener point-in-time restore según el plan. **Confirmar en el
  dashboard de Neon** la ventana de retención.
- `snapshots/` está ignorado por git y puede contener contenido no publicado;
  guardarlo en almacenamiento privado.
- `src/data/blog-fallback.json` es un fallback de contenido, no un respaldo
  completo de la base.

---

## 10. Preguntas abiertas (solo Luis puede confirmarlas)

- [ ] Producción: la API de Netlify dice que el sitio `proacademymx` está
      conectado a `luishdzl/proacademytest@main`, pero el equipo lo describe
      como `hero4th/wizi-astro@master`. ¿Se cambió el repo en Netlify? ¿Son
      espejos? ¿Cuál debe ser la fuente oficial?
- [ ] Lista de personas con acceso a las dos cuentas de Netlify, Neon y
      OquMail; dónde están las credenciales compartidas.
- [ ] ¿Beta (`betaproacademymx`) usa la DB de producción o una rama de Neon?
      ¿Se va a proteger con contraseña?
- [ ] ¿Beta (`betaproacademymx`) se queda como entorno de pruebas permanente o
      se usará solo `test.proacademymx.com` por FTP? ¿Cuál es la referencia
      oficial para validar cambios?
- [ ] ¿Se mantiene `test.proacademymx.com` como espejo manual de
      `propuesta-blog-estatico`? ¿Quién tiene las credenciales FTP
      (`.env.deploy`)?
- [ ] Fecha y responsable de la migración de imágenes de WordPress y apagado
      del CMS.
- [ ] Plan de monitoreo/alertas (uptime, formulario, créditos) y de respaldos
      automáticos.
- [ ] Alcance y fecha de PIENSE II. En este repo es un curso (`/piense-ii`);
      el trabajo de la plataforma PIENSE II vive en otro repo
      (`arkms/ProAcademy`), no en este sitio.
- [ ] ¿`proacademytest.netlify.app` es un sitio viejo que se puede borrar?
- [ ] Confirmar que `hero4th` es Herón y quién mantiene ese repo.
- [ ] ¿Se mergea `propuesta-blog-estatico` completa a `main` o solo partes
      (p. ej. PAA)?

---

## 11. Reglas para agentes y personas que toquen este repo

1. **No desplegar desde `master`.** Producción es `main` (según Netlify).
2. **No hacer push a `main` sin aprobación explícita** de Luis.
3. **No ejecutar migraciones ni SQL destructivo contra producción.**
4. **No commitear `.env` ni secretos.**
5. **No apuntar local ni beta a la `DATABASE_URL` de producción** sin
   confirmarlo antes.
6. **No asumir que beta es privada**: es pública.
7. Para trabajo pendiente, partir de `propuesta-blog-estatico`, no de `test`.
8. Antes de publicar: `npm run check`, tests y `npm run build`.
9. Recordar que los cambios de `/admin` no salen hasta disparar el Build Hook.
10. Para publicar a test por FTP, usar `--dry-run` primero y revisar el
    `deploy-info.json`; no subir credenciales ni `.env.deploy`.
11. No apagar WordPress: todavía sirve la mayoría de las imágenes del blog.
12. Mantener la documentación y los textos en español.

---

## 12. Comandos útiles

```bash
# Estado de ramas
git fetch --all --prune
git branch -vv
git log --oneline --decorate --graph --all -30

# Comparar producción con trabajo pendiente
git log --oneline origin/main..origin/propuesta-blog-estatico
git rev-list --left-right --count origin/main...origin/propuesta-blog-estatico
git rev-list --left-right --count hero4th/master...origin/main

# Desarrollo
npm ci
npm run dev
npm run check

# Build local con variables de .env
set -a; . ./.env; set +a; npm run build

# Publicar a test por FTP (sin gastar créditos de Netlify)
node scripts/desplegar.mjs --dry-run
node scripts/desplegar.mjs
# Windows: scripts\desplegar.cmd
# Atajo Linux/macOS: ./scripts/desplegar.sh

# Verificar producción, beta y test
curl -I https://proacademymx.com/
curl -I https://betaproacademymx.netlify.app/
curl -I https://test.proacademymx.com/
curl -s https://test.proacademymx.com/deploy-info.json
curl -s https://api.netlify.com/api/v1/sites/proacademymx.netlify.app \
  | python3 -c 'import sys,json; d=json.load(sys.stdin)["published_deploy"]; print(d["branch"], d["commit_ref"], d["created_at"])'
curl -s https://api.netlify.com/api/v1/sites/betaproacademymx.netlify.app \
  | python3 -c 'import sys,json; d=json.load(sys.stdin)["published_deploy"]; print(d["branch"], d["commit_ref"], d["created_at"])'
```

---

## 13. Documentos de referencia

- `docs/DESPLIEGUE-FTP-TEST.md` — despliegue a `test.proacademymx.com` por FTP,
  opciones del script, configuración y límites del servidor.
- `docs/INFORME-DEPENDENCIA-WORDPRESS-Y-MIGRACION-NETLIFY.md` — dependencia de
  WordPress y plan de migración de imágenes.
- `docs/MIGRACION-NETLIFY.md` — migración a Netlify, créditos y checklist.
- `docs/CONTACTO-NETLIFY.md` — configuración SMTP y rama de despliegue.
- `docs/PROPUESTA-BLOG-ESTATICO-AHORRO-CREDITOS.md` — flujo de publicación y
  consumo de créditos.
- `docs/BLOG-INDEXING-REPORT.md` — SEO, snapshots y validaciones del blog.
- `docs/HEADLESS-WORDPRESS.md` — arquitectura histórica con WordPress (obsoleta
  en la edición; útil para entender las imágenes).
