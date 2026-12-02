import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { parsePort, startServer } from "./server";

let root: string;
let server: ReturnType<typeof startServer>;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "ls-api-"));
  await mkdir(join(root, "folder"));
  await mkdir(join(root, "empty dir + ünï"));
  await mkdir(join(root, "locked"));
  await writeFile(join(root, "file.txt"), "hi");
  await symlink(join(root, "folder"), join(root, "link"));
  await symlink(join(root, "nowhere"), join(root, "broken"));
  await chmod(join(root, "locked"), 0o000);
  server = startServer(0);
});

afterAll(async () => {
  await server?.stop(true);
  await chmod(join(root, "locked"), 0o700);
  await rm(root, { recursive: true, force: true });
});

const request = (target: string, init?: RequestInit) =>
  fetch(`http://127.0.0.1:${server.port}${target}`, init);
const ls = (path: string, init?: RequestInit) =>
  request(`/ls?path=${encodeURIComponent(path)}`, init);

async function expectError(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(await res.json()).toEqual({ error: expect.stringMatching(/.+/) });
}

describe("listing", () => {
  test("returns the name and type of every entry, sorted by name", async () => {
    const res = await ls(root);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      path: root,
      entries: [
        { name: "broken", type: "symlink" },
        { name: "empty dir + ünï", type: "directory" },
        { name: "file.txt", type: "file" },
        { name: "folder", type: "directory" },
        { name: "link", type: "symlink" },
        { name: "locked", type: "directory" },
      ],
    });
  });

  test("reports a unix socket as other", async () => {
    const dir = await mkdtemp("/tmp/ls-s-"); // socket paths have a short limit
    const socket = createServer();
    try {
      await new Promise<void>((ok) => socket.listen(join(dir, "s"), ok));
      const body = (await (await ls(dir)).json()) as any;
      expect(body.entries).toEqual([{ name: "s", type: "other" }]);
    } finally {
      await new Promise((done) => socket.close(done));
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("decodes special characters and returns [] for an empty folder", async () => {
    const path = join(root, "empty dir + ünï");
    expect(await (await ls(path)).json()).toEqual({ path, entries: [] });
  });

  test("lists the filesystem root", async () => {
    expect((await ls("/")).status).toBe(200);
  });

  test("follows a symlink given as the path", async () => {
    expect((await ls(join(root, "link"))).status).toBe(200);
  });
});

describe("errors", () => {
  test.each([
    ["missing path", "/ls"],
    ["empty path", "/ls?path="],
    ["relative path", "/ls?path=src"],
    ["null byte", "/ls?path=/tmp%00x"],
    ["invalid percent escape", "/ls?path=/tmp/%ZZ"],
    ["invalid UTF-8", "/ls?path=/tmp/%ff"],
    ["overlong name", `/ls?path=/${"a".repeat(2000)}`],
  ])("400 for %s", async (_name, target) => {
    await expectError(await request(target), 400);
  });

  test("400 for a file", async () => {
    await expectError(await ls(join(root, "file.txt")), 400);
  });

  // Root bypasses permission bits, so the case cannot be produced there.
  test.skipIf(process.getuid?.() === 0)("403 for an unreadable folder", async () => {
    await expectError(await ls(join(root, "locked")), 403);
  });

  test.each(["missing", "broken"])("404 for %s", async (name) => {
    await expectError(await ls(join(root, name)), 404);
  });

  test("404 for an unknown route", async () => {
    await expectError(await request("/nope"), 404);
  });

  test.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])("405 for %s /ls", async (method) => {
    const res = await ls(root, { method });
    expect(res.headers.get("allow")).toBe("GET");
    await expectError(res, 405);
  });

  test("405 for HEAD /ls", async () => {
    expect((await ls(root, { method: "HEAD" })).status).toBe(405);
  });
});

describe("local access only", () => {
  test.each([
    "evil.example",
    "localhost.evil.example",
    "127.0.0.1.evil.example",
    "evil.example:80",
    "192.168.1.5",
  ])("403 for Host %s", async (host) => {
    await expectError(await ls(root, { headers: { Host: host } }), 403);
  });

  test.each(["localhost", "LOCALHOST:8080", "127.0.0.1", "127.0.0.1:1"])(
    "accepts Host %s",
    async (host) => {
      expect((await ls(root, { headers: { Host: host } })).status).toBe(200);
    },
  );

  test("sends no CORS headers, even on preflight", async () => {
    const headers = { Origin: "http://evil.example", "Access-Control-Request-Method": "GET" };
    for (const method of ["GET", "OPTIONS"]) {
      const res = await ls(root, { method, headers });
      expect(res.status).toBe(method === "GET" ? 200 : 405);
      expect([...res.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
    }
  });

  test("is not reachable on other interfaces", async () => {
    expect(server.hostname).toBe("127.0.0.1");
    const external = Object.values(networkInterfaces())
      .flat()
      .filter((i) => i && !i.internal && i.family === "IPv4");
    for (const i of external) {
      const url = `http://${i!.address}:${server.port}/ls?path=/`;
      await expect(fetch(url, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
    }
  });
});

describe("port", () => {
  test("defaults to 3000 and accepts valid values", () => {
    expect(parsePort(undefined)).toBe(3000);
    expect(parsePort("8080")).toBe(8080);
    expect(parsePort("0")).toBe(0);
    expect(parsePort("65535")).toBe(65535);
  });

  test.each(["", "abc", "-1", "65536", "80.5", "0x50"])("rejects %p", (value) => {
    expect(() => parsePort(value)).toThrow("PORT");
  });

  test("the entry point reads PORT", async () => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "index.ts")], {
      env: { ...process.env, PORT: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const { value } = await proc.stdout.getReader().read();
      const url = new TextDecoder().decode(value).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      expect(url).toBeDefined();
      expect((await fetch(`${url}/ls?path=/`)).status).toBe(200);
    } finally {
      proc.kill();
      await proc.exited;
    }
  });
});
