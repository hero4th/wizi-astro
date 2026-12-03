#!/usr/bin/env bash
#
# Atajo para Linux/macOS. El despliegue real vive en scripts/desplegar.mjs
# (Node), así que este archivo solo pasa los argumentos. En Windows usa
# scripts\desplegar.cmd, que hace lo mismo con node.
#
#   ./scripts/desplegar.sh                 compila y sube en ZIP incremental
#   ./scripts/desplegar.sh --dry-run       muestra qué haría
#   ./scripts/desplegar.sh --zip --limpiar reemplaza todo el build viejo
#
# Ver docs/DESPLIEGUE-FTP-TEST.md.

set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "No se encontró node. Instala Node.js 20.3 o superior: https://nodejs.org" >&2
  exit 2
fi

exec node "$RAIZ/scripts/desplegar.mjs" "$@"
