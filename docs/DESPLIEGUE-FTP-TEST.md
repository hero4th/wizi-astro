# Despliegue a test.proacademymx.com por FTP

Netlify cobra créditos por cada deploy. Para probar la rama
`propuesta-blog-estatico` sin gastarlos, este repo compila en local y publica
por FTP en `test.proacademymx.com` (cPanel).

Todo el despliegue está escrito en **Node.js**: no hace falta Python ni bash.
Node ya es obligatorio para compilar con Astro.

## Uso

```bash
./scripts/desplegar.sh                    # Linux/macOS/Git Bash
scripts\desplegar.cmd                     # Windows (CMD o PowerShell)
node scripts/desplegar.mjs                # cualquier sistema
```

Opciones (iguales en los tres):

```bash
--dry-run        muestra qué subiría y qué borraría, sin tocar el servidor
--sin-build      no compila; sube el dist/ que ya existe
--zip            comprime los cambios y descomprime en el servidor (por defecto)
--ftp            sube archivo por archivo, sin ZIP
--limpiar        con --zip: reemplaza todo el build viejo
-h, --help       ayuda
```

## Modos

### ZIP incremental (por defecto)

1. Compila (`npm run build`) salvo que se use `--sin-build`.
2. Compara `dist/` con el manifiesto remoto `.deploy-manifest.json`.
3. Comprime **solo los archivos cambiados** en un único ZIP.
4. Lo sube por FTP y sube un extractor PHP temporal con token
   (`scripts/deploy-extractor.php`).
5. El PHP extrae el ZIP, borra los archivos viejos que ya no están en el build
   y elimina el ZIP y el PHP.
6. Escribe el manifiesto nuevo y se verifica que el sitio responda con el
   commit recién subido.

Un cambio pequeño suele tardar unos segundos y subir pocos KB. En el primer
despliegue (sin manifiesto) sube el build completo, ~69 MB.

### Reemplazo total (`--zip --limpiar`)

Hace lo mismo, pero el PHP:

1. Extrae el ZIP completo a una carpeta temporal.
2. Verifica que tenga `index.html`.
3. Aparta **todo el build viejo** a otra carpeta temporal.
4. Mueve el build nuevo a la raíz.
5. Borra el build viejo apartado.

Conserva intactos:

- `.htaccess`
- `.htpasswd`
- `.user.ini`
- `php.ini`
- `.ftpquota`
- `cgi-bin/`
- `.well-known/`
- `error_log`, `logs/`

También borra restos como `dist.zip` o carpetas `dist/` de pruebas anteriores.
Si algo falla al mover, restaura el build anterior.

### FTP incremental (`--ftp`)

Sube archivo por archivo y borra solo lo que registró el manifiesto. Sirve si el
PHP del servidor deja de funcionar o si se prefiere no subir un ejecutor
temporal.

## Configuración

Crear `.env.deploy` en la raíz del repo (git lo ignora por `.env*`):

```bash
FTP_HOST=ftp.proacademymx.com
FTP_USER=test_proacademymx_deploy@proacademymx.com
FTP_PASS=...
FTP_DIR=/
DEPLOY_URL=https://test.proacademymx.com/
DEPLOY_JOBS=3
```

`FTP_DIR=/` porque el usuario FTP ya está enjaulado en la raíz del subdominio.
La ruta absoluta del servidor (`/home/proacade/public_html/...`) no es visible
desde el FTP.

El archivo puede venir con CRLF (Bloc de notas): el script lo tolera.

## Windows

Solo hace falta **Node.js 20.3 o superior** y **Git** (para clonar y para el
commit que se anota en `deploy-info.json`).

```bat
git clone git@github.com:luishdzl/proacademytest.git
cd proacademytest
git switch propuesta-blog-estatico
npm ci
scripts\desplegar.cmd
```

`desplegar.cmd` llama a `node scripts/desplegar.mjs` y le pasa los argumentos.
No necesita Git Bash, WSL ni Python.

Si PowerShell bloquea scripts, no afecta: no se ejecuta ningún `.ps1`.

Nota: compilar en Windows puede cambiar finales de línea por `core.autocrlf`.
No rompe nada; como mucho, la primera subida desde ese equipo vuelve a enviar
más archivos de los cambiados. Para evitarlo:
`git config --global core.autocrlf input` antes de clonar.

## Seguridad del extractor PHP

- El nombre del PHP y el token son aleatorios.
- Sin la cabecera `X-Deploy-Token` responde `403`.
- El script caduca a los 30 minutos y se borra a sí mismo al terminar.
- El ZIP y el PHP se borran al finalizar; si el fallo es de red y la extracción
  podría seguir en curso, el script local avisa en vez de borrarlos a ciegas.
- Solo acepta rutas relativas y rechaza `..`, rutas absolutas y nombres con
  bytes nulos.

## Límites del servidor FTP

- Solo sirve archivos estáticos. **`/admin` y `/api/contact` no funcionan**:
  dependen de Netlify Functions (Astro `prerender = false`).
- Las imágenes subidas desde `/admin` viven en Netlify Blobs y no están en
  `dist/`.
- `_redirects` es de Netlify; el servidor FTP no lo interpreta. Los redirects
  antiguos de WordPress no aplican salvo que se configuren en `.htaccess`.
- Las rutas inexistentes pueden devolver `500` en vez de `404` según la
  configuración de nginx/Apache del hosting.

## Requisitos

- Node.js ≥ 20.3 y dependencias instaladas (`npm ci`).
- En el servidor: PHP 8 con `ZipArchive` (verificado: PHP 8.3.37).

`deploy-ftp.mjs` usa dos paquetes: `basic-ftp` (cliente FTP) y `jszip` (crear el
ZIP). `jszip` ya estaba en el proyecto; `basic-ftp` es devDependency.

## Archivos que participan

| Archivo | Papel |
|---|---|
| `scripts/desplegar.mjs` | Orquestador: entorno, build, `deploy-info.json`, verificación |
| `scripts/deploy-ftp.mjs` | Motor: comparación, ZIP, subida, limpieza |
| `scripts/deploy-extractor.php` | Plantilla del PHP que extrae el ZIP en el servidor |
| `scripts/desplegar.sh` | Atajo para Linux/macOS/Git Bash |
| `scripts/desplegar.cmd` | Atajo para Windows |

`scripts/deploy-ftp.py` es la implementación anterior en Python. Se conserva
como referencia y como respaldo si alguna vez fallara la versión Node; el flujo
normal ya no lo usa.

## Problemas típicos

| Síntoma | Causa probable | Solución |
|---|---|---|
| `Faltan FTP_USER o FTP_PASS` | No existe `.env.deploy` | Crearlo en la raíz |
| `Timeout (control socket)` | Sesiones FTP colgadas o red inestable | Reintentar; el motor cierra con `QUIT` |
| `HTTP 403` al extraer | Token inválido o PHP caducado | Reintentar; el script limpia los temporales |
| `HTTP 500` con `index.html` | ZIP incompleto | Reintentar o usar `--zip --limpiar` |
| El sitio no cambia | Caché del navegador o del hosting | Probar con `?v=2` o recarga forzada |
| `/admin` da error | No hay Functions en FTP | Es esperado; usar Netlify |
