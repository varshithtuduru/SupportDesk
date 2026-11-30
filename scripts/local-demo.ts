/** Local SupportDesk application server. Bind only to loopback for development. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { LocalDatabase, FileBucket } from "../lib/local-storage.ts";
import { createApplication } from "../lib/application.ts";

const root = resolve(process.cwd());
if (existsSync(join(root,".env"))) process.loadEnvFile(join(root,".env"));
const port = Number(process.env.PORT ?? 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a number from 1 to 65535.");
const dataDirectory = join(root,".supportdesk-data");
const db = new LocalDatabase(dataDirectory,join(root,"drizzle"));
const application = createApplication(db,new FileBucket(join(dataDirectory,"uploads")),process.env);
const api = application.handle;
let maintaining = false;
async function maintain() {
  if (maintaining) return;
  maintaining=true;
  try {await application.runMaintenance();} catch {console.error("Deadline check failed. It will retry in one minute.");} finally {maintaining=false;}
}
void maintain();
const maintenanceTimer=setInterval(()=>void maintain(),60_000);
maintenanceTimer.unref();

const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const assets: Record<string, { path: string; type: string }> = {
  "/": { path: "demo/index.html", type: "text/html; charset=utf-8" },
  "/index.html": { path: "demo/index.html", type: "text/html; charset=utf-8" },
  "/app.js": { path: "demo/app.js", type: "text/javascript; charset=utf-8" },
  "/app.css": { path: "demo/app.css", type: "text/css; charset=utf-8" },
  "/favicon.svg": { path: "public/favicon.svg", type: "image/svg+xml" },
};
const maximumBodyBytes = 4 * 1024 * 1024;

function sendError(response: ServerResponse, status: number, message: string) {
  if (response.headersSent) { response.destroy(); return; }
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify({ error: message }));
}

async function readBody(request: IncomingMessage): Promise<Uint8Array> {
  const declaredLength = Number(request.headers["content-length"] ?? 0);
  if (!Number.isFinite(declaredLength) || declaredLength > maximumBodyBytes) throw new RangeError("Request too large.");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > maximumBodyBytes) throw new RangeError("Request too large.");
    chunks.push(buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function sendWebResponse(webResponse: Response, response: ServerResponse) {
  response.statusCode = webResponse.status;
  webResponse.headers.forEach((value, name) => { if (name.toLowerCase() !== "set-cookie") response.setHeader(name, value); });
  const cookies = webResponse.headers.getSetCookie();
  if (cookies.length) response.setHeader("Set-Cookie", cookies);
  response.end(Buffer.from(await webResponse.arrayBuffer()));
}

const server = createServer(async (request, response) => {
  try {
    const host = request.headers.host?.toLowerCase();
    if (!host || !allowedHosts.has(host)) { sendError(response, 403, "SupportDesk is available only on localhost."); return; }
    const requestTarget = request.url ?? "/";
    if (!requestTarget.startsWith("/") || requestTarget.startsWith("//") || requestTarget.includes("\\")) {
      sendError(response, 400, "Invalid request path."); return;
    }
    const url = new URL(requestTarget, `http://${host}`);
    if (url.pathname.startsWith("/api/")) {
      const method = request.method ?? "GET";
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      const body = method !== "GET" && method !== "HEAD" ? await readBody(request) : undefined;
      const webRequest = new Request(url, { method, headers, body: body as BodyInit | undefined });
      await sendWebResponse(await api(webRequest), response);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") { sendError(response, 405, "Method not supported."); return; }
    const asset = assets[url.pathname];
    if (!asset) { sendError(response, 404, "Page not found."); return; }
    const content = await readFile(join(root, asset.path));
    response.writeHead(200, { "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'", "Referrer-Policy": "same-origin", "Content-Type": asset.type, "Content-Length": content.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    response.end(request.method === "HEAD" ? undefined : content);
  } catch (error) {
    if (error instanceof RangeError) { sendError(response, 413, "The request exceeds the 4 MB upload limit."); return; }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { sendError(response, 404, "The demo files are not built yet."); return; }
    console.error("Local SupportDesk request failed:", error instanceof Error ? error.message : "Unknown error");
    sendError(response, 500, "The local demo could not complete that request.");
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.on("clientError", (_error, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
});
server.on("error", (error) => {
  clearInterval(maintenanceTimer);
  console.error("Could not start SupportDesk:", error.message);
  db.sqlite.close();
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => {
  console.log(`SupportDesk v1: http://127.0.0.1:${port}`);
  console.log("Open the page to set up your coordinator account or sign in. Keep this window open.");
  console.log("Accounts and requests are saved in .supportdesk-data. AI is optional.");
});

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(maintenanceTimer);
  server.close(() => { db.sqlite.close(); process.exitCode = 0; });
  server.closeIdleConnections();
  const timer = setTimeout(() => server.closeAllConnections(), 5000);
  timer.unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
