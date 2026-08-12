import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.ts";
import { GatewayDatabase } from "./database.ts";
import { createAppServer } from "./http.ts";
import { loadOrCreateSecret } from "./security.ts";
import { CardService } from "./service.ts";
import { RestWavelengthClient } from "./wavelength.ts";

const config = loadConfig();
const db = new GatewayDatabase(config.dbPath);
const pepper = loadOrCreateSecret(config.gatewayDataDir, "token-pepper", config.tokenPepper);
const ownerToken = loadOrCreateSecret(config.gatewayDataDir, "owner-token", config.ownerToken);
const wavelength = new RestWavelengthClient(
  config.wavelengthApiUrl,
  config.wavelengthMacaroonPath,
);
const service = new CardService(db, wavelength, config, pepper, ownerToken);
const here = path.dirname(fileURLToPath(import.meta.url));
const server = createAppServer(service, config, path.resolve(here, "../web"));

const timer = setInterval(() => {
  service.reconcile().catch((error) => {
    console.warn(JSON.stringify({ at: new Date().toISOString(), event: "reconcile_failed", message: error.message }));
  });
}, config.reconcileIntervalMs);
timer.unref();

server.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      at: new Date().toISOString(),
      event: "gateway_started",
      url: `http://${config.host}:${config.port}`,
      network: config.network,
      owner_token_path: path.join(config.gatewayDataDir, "owner-token"),
      wavelength_api_url: config.wavelengthApiUrl,
    }),
  );
});

function shutdown(): void {
  clearInterval(timer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
