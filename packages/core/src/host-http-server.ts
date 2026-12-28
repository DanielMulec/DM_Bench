import { Server } from "node:http";
import type { Socket } from "node:net";

/**
 * The Node HTTP server the Host listens with, whose close also ends at once each connection
 * that has sent nothing yet: a request of which the server has read no byte when it closes is
 * refused, as one that comes after.
 *
 * Node's close waits until every connection has ended
 * (https://nodejs.org/api/http.html#serverclosecallback). Node 24 counts a connection that has
 * sent nothing as one whose request is arriving, so its close leaves that connection open
 * (`Parser::Initialize` in `src/node_http_parser.cc` sets `last_message_start_`) and no longer
 * times it out (`httpServerPreClose` in `lib/_http_server.js`).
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
