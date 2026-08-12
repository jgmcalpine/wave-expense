#!/usr/bin/env bash
set -euo pipefail

if [[ "${WAVELENGTH_NETWORK:-}" != "mainnet" || "${ALLOW_MAINNET:-}" != "true" || "${WAVELENGTH_ALLOW_MAINNET:-}" != "true" ]]; then
  echo "Mainnet requires WAVELENGTH_NETWORK=mainnet, ALLOW_MAINNET=true, and WAVELENGTH_ALLOW_MAINNET=true." >&2
  exit 1
fi
: "${WAVELENGTH_ARK_SERVER:?required}"
: "${WAVELENGTH_SWAP_SERVER:?required}"
: "${WAVELENGTH_ESPLORA_URL:?required}"

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
waved="${project_root}/.tools/wavelength/v0.1.1/source/bin/waved"
mainnet_dir="${WAVELENGTH_MAINNET_DATA_DIR:-${project_root}/data/mainnet/wavelength}"
if [[ ! -f "${mainnet_dir}/data/mainnet/wallet.db" ]]; then
  echo "No existing approved Mainnet wallet found at ${mainnet_dir}; refusing to create an identity." >&2
  exit 1
fi

exec "${waved}" \
  --network mainnet \
  --allow-mainnet \
  --datadir "${mainnet_dir}" \
  --server.host "${WAVELENGTH_ARK_SERVER}" \
  --swap.serveraddress "${WAVELENGTH_SWAP_SERVER}" \
  --wallet.esploraurl "${WAVELENGTH_ESPLORA_URL}" \
  --rpc.listenaddr localhost:11029 \
  --rpc.gateway.listenaddr localhost:11031
