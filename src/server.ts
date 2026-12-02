import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute } from "node:path";

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;

const FS_ERRORS: Record<string, [status: number, message: string]> = {
  EACCES: [403, "Permission denied"],
  EPERM: [403, "Permission denied"],
  ENOENT: [404, "Path not found"],
  ENOTDIR: [400, "Path is not a folder"],
  ENAMETOOLONG: [400, "Path is too long"],
  ELOOP: [400, "Path has too many symbolic links"],
};

function error(status: number, message: string, headers?: Record<string, string>) {
  return Response.json({ error: message }, { status, headers });
}

function entryType(entry: Dirent) {
  if (entry.isSymbolicLink()) return "symlink";
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  return "other";
}

async function list(url: URL): Promise<Response> {
  try {
    // searchParams silently accepts bad percent-encoding; this throws on it.
    decodeURIComponent(url.search);
  } catch {
    return error(400, "Query string is not valid percent-encoded UTF-8");
  }

  const path = url.searchParams.get("path");
  if (!path) return error(400, "Query parameter 'path' is required");
  if (path.includes("\0")) return error(400, "Path must not contain null bytes");
  if (!isAbsolute(path)) return error(400, "Path must be absolute");

  try {
    const entries = (await readdir(path, { withFileTypes: true }))
      .map((entry) => ({ name: entry.name, type: entryType(entry) }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    return Response.json({ path, entries });
  } catch (cause) {
    const known = FS_ERRORS[(cause as NodeJS.ErrnoException).code ?? ""];
    if (known) return error(...known);
    console.error(cause);
    return error(500, "Could not list folder");
  }
}

function handle(req: Request): Response | Promise<Response> {
  // Any folder is exposed, so block DNS rebinding: a web page that points its
  // own hostname at 127.0.0.1 still sends that hostname here.
  if (!LOOPBACK_HOST.test(req.headers.get("host") ?? "")) {
    return error(403, "Host header must be localhost or 127.0.0.1");
  }
  const url = new URL(req.url);
  if (url.pathname !== "/ls") return error(404, "Route not found");
  if (req.method !== "GET") return error(405, "Method not allowed", { Allow: "GET" });
  return list(url);
}

export function parsePort(value: string | undefined): number {
  if (value === undefined) return 3000;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) {
    throw new Error("PORT must be an integer from 0 to 65535");
  }
  return port;
}

export function startServer(port: number) {
  return Bun.serve({ hostname: "127.0.0.1", port, development: false, fetch: handle });
}
