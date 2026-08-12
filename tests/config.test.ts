import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../server/config.ts";

test("Signet is the safe default and state is network-separated", () => {
  const config = loadConfig({}, "/tmp/wave-expense-test");
  assert.equal(config.network, "signet");
  assert.match(config.gatewayDataDir, /\/signet\//);
  assert.match(config.wavelengthMacaroonPath, /\/signet\//);
});

test("mainnet fails closed without both opt-ins", () => {
  assert.throws(
    () => loadConfig({ WAVELENGTH_NETWORK: "mainnet" }, "/tmp/wave-expense-test"),
    /both ALLOW_MAINNET=true and WAVELENGTH_ALLOW_MAINNET=true/,
  );
  assert.throws(
    () => loadConfig({ WAVELENGTH_NETWORK: "mainnet", ALLOW_MAINNET: "true", WAVELENGTH_ALLOW_MAINNET: "true" }, "/tmp/wave-expense-test"),
    /WAVELENGTH_ARK_SERVER is required/,
  );
});

test("mainnet accepts only explicit endpoints and separate state", () => {
  const env = {
    WAVELENGTH_NETWORK: "mainnet",
    ALLOW_MAINNET: "true",
    WAVELENGTH_ALLOW_MAINNET: "true",
    WAVELENGTH_ARK_SERVER: "ark.example:443",
    WAVELENGTH_SWAP_SERVER: "swap.example:443",
    WAVELENGTH_ESPLORA_URL: "https://esplora.example/api",
    GATEWAY_DATA_DIR: "data/mainnet/gateway",
    WAVELENGTH_MACAROON_PATH: "data/mainnet/wavelength/admin.macaroon",
  };
  const config = loadConfig(env, "/tmp/wave-expense-test");
  assert.equal(config.network, "mainnet");
  assert.equal(config.allowMainnet, true);
  assert.match(config.gatewayDataDir, /\/mainnet\//);
});

test("cross-network paths are rejected", () => {
  assert.throws(
    () => loadConfig({ WAVELENGTH_NETWORK: "signet", GATEWAY_DATA_DIR: "data/mainnet/gateway" }, "/tmp/wave-expense-test"),
    /distinct signet path segment/,
  );
});
