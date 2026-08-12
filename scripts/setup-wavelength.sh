#!/usr/bin/env bash
set -euo pipefail

version="v0.1.1"
release_sha="d19cd903e1f19f1b0f547e83ce60e9113c29014bd965b2e001efebe6f077ce99"
project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
install_root="${project_root}/.tools/wavelength/${version}"
source_root="${install_root}/source"
archive="${install_root}/wavelength-source-${version}.tar.gz"

if [[ -x "${source_root}/bin/waved" && -x "${source_root}/bin/wavecli" ]]; then
  echo "Wavelength ${version} wallet-API binaries already installed under .tools/."
  exit 0
fi

mkdir -p "${install_root}" "${source_root}" "${install_root}/go-cache" "${install_root}/go-mod-cache"
curl -fL "https://github.com/lightninglabs/wavelength/releases/download/${version}/wavelength-source-${version}.tar.gz" -o "${archive}"
actual_sha="$(shasum -a 256 "${archive}" | awk '{print $1}')"
if [[ "${actual_sha}" != "${release_sha}" ]]; then
  echo "Wavelength source checksum mismatch; refusing to build." >&2
  exit 1
fi
tar -xzf "${archive}" -C "${source_root}" --strip-components=1
(
  cd "${source_root}"
  env \
    GOWORK=off \
    GOCACHE="${install_root}/go-cache" \
    GOMODCACHE="${install_root}/go-mod-cache" \
    GOFLAGS=-mod=mod \
    make build-wavewalletrpc
)
echo "Built ${source_root}/bin/waved and wavecli with wavewalletrpc + swapruntime."
