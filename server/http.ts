import { createReadStream, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import type { AppConfig } from "./config.ts";
import { AppError } from "./errors.ts";
import type { CardRow } from "./models.ts";
import { CardService } from "./service.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function setSecurityHeaders(response: ServerResponse, network: string): void {
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader(
    "content-security-policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'",
  );
  response.setHeader("x-wavelength-network", network);
  response.setHeader("cache-control", "no-store");
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 1_000_000) throw new AppError("BODY_TOO_LARGE", "Request body is too large", 413);
    chunks.push(buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AppError("INVALID_JSON", "Request body must be valid JSON");
  }
}

function bearerToken(request: IncomingMessage): string | undefined {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return undefined;
  return authorization.slice(7).trim();
}

function ownerToken(request: IncomingMessage): string | undefined {
  const value = request.headers["x-owner-token"];
  return Array.isArray(value) ? value[0] : value;
}

function cardAuth(service: CardService, request: IncomingMessage, active = false): CardRow {
  return service.authenticate(bearerToken(request), active);
}

async function routeApi(
  request: IncomingMessage,
  response: ServerResponse,
  service: CardService,
  url: URL,
): Promise<boolean> {
  const method = request.method || "GET";
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/health") {
    json(response, 200, { ok: true, network: service.config.network.toUpperCase() });
    return true;
  }

  if (pathname.startsWith("/api/admin/")) {
    service.assertOwner(ownerToken(request));
    if (method === "GET" && pathname === "/api/admin/overview") {
      json(response, 200, await service.overview());
      return true;
    }
    if (method === "POST" && pathname === "/api/admin/cards") {
      json(response, 201, await service.createCard(await readJson(request)));
      return true;
    }
    const detail = pathname.match(/^\/api\/admin\/cards\/([^/]+)$/);
    if (method === "GET" && detail) {
      json(response, 200, service.cardDetail(detail[1]));
      return true;
    }
    const revoke = pathname.match(/^\/api\/admin\/cards\/([^/]+)\/revoke$/);
    if (method === "POST" && revoke) {
      json(response, 200, await service.revokeCard(revoke[1]));
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/xray") {
      json(response, 200, await service.xray());
      return true;
    }
    if (method === "POST" && pathname === "/api/admin/exit-plan") {
      const body = await readJson(request);
      json(response, 200, await service.exitPlan(String(body.outpoint || "")));
      return true;
    }
    throw new AppError("NOT_FOUND", "Owner route was not found", 404);
  }

  if (pathname.startsWith("/agent/")) {
    if (method === "GET" && pathname === "/agent/me") {
      json(response, 200, service.agentMe(cardAuth(service, request)));
      return true;
    }
    if (method === "GET" && pathname === "/agent/activity") {
      json(response, 200, service.agentActivity(cardAuth(service, request)));
      return true;
    }
    if (method === "POST" && pathname === "/agent/prepare-payment") {
      const card = cardAuth(service, request, true);
      json(response, 201, await service.preparePayment(card, await readJson(request)));
      return true;
    }
    if (method === "POST" && pathname === "/agent/pay") {
      const card = cardAuth(service, request, true);
      const body = await readJson(request);
      json(response, 200, await service.pay(card, String(body.payment_id || "")));
      return true;
    }
    throw new AppError("NOT_FOUND", "Agent route was not found", 404);
  }
  return false;
}

function serveStatic(response: ServerResponse, webRoot: string, pathname: string): void {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(webRoot, relative);
  if (!filePath.startsWith(`${path.resolve(webRoot)}${path.sep}`)) {
    throw new AppError("NOT_FOUND", "File not found", 404);
  }
  try {
    if (!statSync(filePath).isFile()) throw new Error("not a file");
  } catch {
    throw new AppError("NOT_FOUND", "File not found", 404);
  }
  response.statusCode = 200;
  response.setHeader("content-type", CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream");
  createReadStream(filePath).pipe(response);
}

export function createAppServer(
  service: CardService,
  config: AppConfig,
  webRoot: string,
): Server {
  return createServer(async (request, response) => {
    setSecurityHeaders(response, config.network);
    try {
      const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
      if (await routeApi(request, response, service, url)) return;
      if ((request.method || "GET") !== "GET") {
        throw new AppError("METHOD_NOT_ALLOWED", "Method not allowed", 405);
      }
      serveStatic(response, webRoot, url.pathname);
    } catch (error) {
      const appError = error instanceof AppError ? error : null;
      const code = appError?.code || "INTERNAL_ERROR";
      const status = appError?.status || 502;
      const message = appError?.message || (error as Error).message || "Unexpected error";
      if (code !== "CARD_AUTH_REQUIRED" && code !== "OWNER_AUTH_REQUIRED") {
        const requestPath = request.url?.split("?")[0];
        const event = requestPath === "/agent/prepare-payment" || requestPath === "/agent/pay"
          ? "payment_rejected"
          : "request_rejected";
        console.warn(JSON.stringify({ at: new Date().toISOString(), event, code, path: requestPath }));
      }
      if (!response.headersSent) json(response, status, { error: { code, message } });
      else response.destroy();
    }
  });
}
