import { parsePort, startServer } from "./server";

const server = startServer(parsePort(process.env.PORT));
console.log(`Listening on http://${server.hostname}:${server.port}`);
