#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
wavecli="${project_root}/.tools/wavelength/v0.1.1/source/bin/wavecli"
wallet_dir="${project_root}/data/signet/wavelength"
network_dir="${wallet_dir}/data/signet"
secrets_dir="${project_root}/data/signet/secrets"
password_file="${secrets_dir}/wallet-password.txt"
recovery_file="${secrets_dir}/recovery.txt"

if [[ ! -x "${wavecli}" ]]; then
  echo "Run npm run wavelength:setup first." >&2
  exit 1
fi
if [[ -f "${network_dir}/wallet.db" ]]; then
  echo "Existing Signet wallet found; refusing to recreate it."
  exit 0
fi
mkdir -p "${secrets_dir}"
chmod 700 "${secrets_dir}"
if [[ ! -f "${password_file}" ]]; then
  openssl rand -base64 -out "${password_file}" 32
  chmod 600 "${password_file}"
fi

"${wavecli}" \
  --datadir "${wallet_dir}" \
  --network signet \
  --rpcserver localhost:11029 \
  --json --no-input \
  create --wallet-password-file "${password_file}" \
  2> "${recovery_file}"
chmod 600 "${recovery_file}"
echo "Signet wallet created. Recovery material is local-only at data/signet/secrets/recovery.txt."
