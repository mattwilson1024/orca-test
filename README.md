# orca-test

A small [Bun](https://bun.sh) HTTP API that lists folders on this machine. No dependencies to install.

## Run

```sh
bun run start             # http://127.0.0.1:3000
PORT=8080 bun run start   # another port
bun test
```

## `GET /ls?path=<absolute path>`

```sh
curl -G http://127.0.0.1:3000/ls --data-urlencode "path=/tmp"
```

```json
{ "path": "/tmp", "entries": [{ "name": "notes.txt", "type": "file" }] }
```

`type` is `file`, `directory`, `symlink` or `other`. Entries are sorted by name and include hidden files.

Errors look like `{ "error": "..." }`:

| Status | Cause |
| ------ | ----- |
| 400 | Path is missing, relative, malformed or not a folder |
| 403 | Permission denied, or the `Host` header is not loopback |
| 404 | Path or route not found |
| 405 | `/ls` called with a method other than GET |
| 500 | Any other filesystem failure |

## Security

Any folder the server's user can read may be listed, and there is no login. The server therefore listens only on
127.0.0.1, rejects `Host` headers other than `localhost` or `127.0.0.1` (blocking DNS rebinding), and sends no CORS
headers. Other programs on this machine can still call it, so do not put it behind a proxy or tunnel.
