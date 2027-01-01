import { Server } from "node:http";
import type { Socket } from "node:net";

// Node 24's close leaves a connection that has sent nothing yet open, with no timeout:
// https://nodejs.org/api/http.html#serverclosecallback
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
