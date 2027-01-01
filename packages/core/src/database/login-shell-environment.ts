import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

export const loginShellEnvironment: Migration = {
  id: 28,
  name: "login-shell-environment",
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      ALTER TABLE bench_settings ADD COLUMN
        login_shell_environment INTEGER NOT NULL DEFAULT 1
          CHECK (login_shell_environment IN (0, 1))
    `;
  }),
};
