#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
waved="${project_root}/.tools/wavelength/v0.1.1/source/bin/waved"
wavecli="${project_root}/.tools/wavelength/v0.1.1/source/bin/wavecli"
wallet_dir="${project_root}/data/signet/wavelength"
password_file="${project_root}/data/signet/secrets/wallet-password.txt"

if [[ ! -x "${waved}" || ! -x "${wavecli}" ]]; then
  echo "Run npm run wavelength:setup first." >&2
  exit 1
fi
if [[ ! -f "${wallet_dir}/data/signet/wallet.db" ]]; then
  echo "No Signet wallet exists. Start waved, then run npm run wavelength:init in another terminal." >&2
  exit 1
fi
if [[ ! -f "${password_file}" ]]; then
  echo "The local Signet wallet password file is missing; unlock manually without pasting a secret into chat." >&2
  exit 1
fi

"${waved}" \
  --network signet \
  --datadir "${wallet_dir}" \
  --logdir "${project_root}/data/signet/logs" \
  --wallet.password_file "${password_file}" \
  --rpc.listenaddr localhost:11029 \
  --rpc.gateway.listenaddr localhost:11031 &
waved_pid=$!
trap 'kill "${waved_pid}" 2>/dev/null || true' EXIT INT TERM

ready=false
for _ in {1..60}; do
  if "${wavecli}" --datadir "${wallet_dir}" --network signet --rpcserver localhost:11029 --timeout 2s --json --no-input balance >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "${ready}" != "true" ]]; then
  echo "Wavelength did not become ready within 60 seconds." >&2
  exit 1
fi

cd "${project_root}"
npm start
