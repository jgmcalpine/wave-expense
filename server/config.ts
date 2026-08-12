import path from "node:path";
import type { Network } from "./models.ts";

export interface AppConfig {
  network: Network;
  allowMainnet: boolean;
  host: string;
  port: number;
  wavelengthApiUrl: string;
  wavelengthMacaroonPath: string;
  gatewayDataDir: string;
  dbPath: string;
  ownerToken?: string;
  tokenPepper?: string;
  reconcileIntervalMs: number;
}

function enabled(value: string | undefined): boolean {
  return value === "true";
}

function requireValue(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Mainnet guard: ${key} is required`);
  return value;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): AppConfig {
  const rawNetwork = (env.WAVELENGTH_NETWORK || "signet").toLowerCase();
  if (rawNetwork !== "signet" && rawNetwork !== "mainnet") {
    throw new Error("WAVELENGTH_NETWORK must be exactly signet or mainnet");
  }
  const network = rawNetwork as Network;
  const allowMainnet = enabled(env.ALLOW_MAINNET);

  if (network === "mainnet") {
    if (!allowMainnet || !enabled(env.WAVELENGTH_ALLOW_MAINNET)) {
      throw new Error(
        "Mainnet guard: set both ALLOW_MAINNET=true and WAVELENGTH_ALLOW_MAINNET=true",
      );
    }
    requireValue(env, "WAVELENGTH_ARK_SERVER");
    requireValue(env, "WAVELENGTH_SWAP_SERVER");
    requireValue(env, "WAVELENGTH_ESPLORA_URL");
  }

  const gatewayDataDir = path.resolve(
    cwd,
    env.GATEWAY_DATA_DIR || `data/${network}/gateway`,
  );
  const normalizedParts = gatewayDataDir.split(path.sep);
  if (!normalizedParts.includes(network)) {
    throw new Error(`GATEWAY_DATA_DIR must contain a distinct ${network} path segment`);
  }

  const wavelengthMacaroonPath = path.resolve(
    cwd,
    env.WAVELENGTH_MACAROON_PATH ||
      `data/${network}/wavelength/data/${network}/admin.macaroon`,
  );
  if (!wavelengthMacaroonPath.split(path.sep).includes(network)) {
    throw new Error(`WAVELENGTH_MACAROON_PATH must use ${network}-specific state`);
  }

  const port = Number.parseInt(env.PORT || "3000", 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer from 0 to 65535");
  }

  return {
    network,
    allowMainnet,
    host: env.HOST || "127.0.0.1",
    port,
    wavelengthApiUrl: (env.WAVELENGTH_API_URL || "http://127.0.0.1:11031").replace(
      /\/$/,
      "",
    ),
    wavelengthMacaroonPath,
    gatewayDataDir,
    dbPath: path.join(gatewayDataDir, "cards.sqlite"),
    ownerToken: env.OWNER_API_TOKEN,
    tokenPepper: env.TOKEN_PEPPER,
    reconcileIntervalMs: Number.parseInt(env.RECONCILE_INTERVAL_MS || "2000", 10),
  };
}
