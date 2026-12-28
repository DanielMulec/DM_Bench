import { Server } from "node:http";
import type { Socket } from "node:net";

/**
 * The Host's Node HTTP server, whose close also ends each connection that has sent nothing yet:
 * Node 24's close (https://nodejs.org/api/http.html#serverclosecallback) leaves such a connection
 * open with no timeout (`src/node_http_parser.cc`, `httpServerPreClose` in `lib/_http_server.js`).
 */
export const makeHostHttpServer = (): Server => {
  const connections = new Set<Socket>();

  class HostHttpServer extends Server {
    override close(callback?: (error?: Error) => void): this {
      super.close(callback);
      for (const connection of connections) {
        if (connection.bytesRead === 0) {
          connection.destroy();
        }
      }
      return this;
    }
  }

  const server = new HostHttpServer();
  server.on("connection", (connection) => {
    connections.add(connection);
    connection.once("close", () => connections.delete(connection));
  });
  return server;
};
