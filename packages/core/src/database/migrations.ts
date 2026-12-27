/**
 * The one numbered list of migrations that tells the format of the Core's data. A step is
 * only ever added at the end; a step that shipped is never changed.
 */
import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { randomUUID } from "node:crypto";

import { firstTitle } from "../titles.ts";
import type { Migration } from "./database.ts";

export const coreMigrations: ReadonlyArray<Migration> = [
  {
    id: 1,
    name: "projects-and-sessions",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          folder TEXT NOT NULL UNIQUE
        ) STRICT
      `;
      yield* sql`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id),
          newest_change INTEGER NOT NULL DEFAULT 0
        ) STRICT
      `;
      yield* sql`CREATE INDEX sessions_by_project ON sessions (project_id)`;
    }),
  },
  {
    id: 2,
    name: "host-id-and-session-dates",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The Host's own id, made once, under which a Client files what it holds of this Host.
      yield* sql`
        CREATE TABLE host (
          id TEXT PRIMARY KEY
        ) STRICT
      `;
      yield* sql`INSERT INTO host (id) VALUES (${randomUUID()})`;
      // When a Session last changed, in milliseconds since 1970.
      yield* sql`ALTER TABLE sessions ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0`;
      // The Sessions from before keep the order they were started in, as dates in the first
      // moments of 1970, before every Session started from now on.
      yield* sql`UPDATE sessions SET changed_at = rowid`;
    }),
  },
  {
    id: 3,
    name: "session-records",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The Harness Conversations of a Session: for each its Harness Adapter and the Harness's
      // own id of the conversation, which the Harness names after the conversation started.
      yield* sql`
        CREATE TABLE harness_conversations (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id),
          harness TEXT NOT NULL,
          conversation_id TEXT
        ) STRICT
      `;
      yield* sql`CREATE INDEX harness_conversations_by_session ON harness_conversations (session_id)`;
      // Times in milliseconds since 1970; `end_reason` is null while the Turn runs.
      yield* sql`
        CREATE TABLE turns (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id),
          harness_conversation_id TEXT NOT NULL REFERENCES harness_conversations (id),
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          end_reason TEXT,
          end_message TEXT
        ) STRICT
      `;
      yield* sql`CREATE INDEX turns_by_session ON turns (session_id)`;
      // The Session Items: an id unique within the Session, the Harness's raw id beside it,
      // how it closed (null while open), its place in the order and its content as JSON.
      yield* sql`
        CREATE TABLE session_items (
          session_id TEXT NOT NULL REFERENCES sessions (id),
          id TEXT NOT NULL,
          raw_id TEXT,
          kind TEXT NOT NULL,
          turn_id TEXT REFERENCES turns (id),
          closing TEXT,
          position INTEGER NOT NULL,
          content TEXT NOT NULL,
          PRIMARY KEY (session_id, id),
          UNIQUE (session_id, position)
        ) STRICT
      `;
    }),
  },
  {
    id: 4,
    name: "resume-positions-and-turn-usage",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The position a Harness Conversation is resumed at, in the Harness's own words, and
      // the Harness Conversation it replaced, which no Harness Conversation does yet.
      yield* sql`ALTER TABLE harness_conversations ADD COLUMN resume_at TEXT`;
      yield* sql`ALTER TABLE harness_conversations ADD COLUMN replaces TEXT REFERENCES harness_conversations (id)`;
      // The usage totals the Harness reported for a Turn, as JSON; null when it reported none.
      yield* sql`ALTER TABLE turns ADD COLUMN usage TEXT`;
    }),
  },
  {
    id: 5,
    name: "subagents-of-session-items",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The subagent that made a Session Item and that subagent's parent, as ids its Harness
      // Adapter gave; both null for an item of the main agent or the user, and the parent
      // null for a subagent the main agent started.
      yield* sql`ALTER TABLE session_items ADD COLUMN subagent_id TEXT`;
      yield* sql`ALTER TABLE session_items ADD COLUMN subagent_parent_id TEXT`;
    }),
  },
  {
    id: 6,
    name: "stop-reasons-of-turns",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // What stopped a Turn that failed, when its Harness Adapter knew it, as JSON; null for
      // every other end and while the Turn runs.
      yield* sql`ALTER TABLE turns ADD COLUMN stop_reason TEXT`;
    }),
  },
  {
    id: 7,
    name: "session-settings",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // What a Session is set to: its Permission Mode, by DM Bench's own name for it, and
      // whether Plan is on (1) or off (0). A Session from before is on Full access with Plan
      // off, as a new one starts.
      yield* sql`ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'fullAccess'`;
      yield* sql`ALTER TABLE sessions ADD COLUMN plan INTEGER NOT NULL DEFAULT 0`;
    }),
  },
  {
    id: 8,
    name: "harness-option-picks",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // A Session's picks of Harness Options, filed under the Harness Adapter whose options
      // they are: for each option with a pick, the Harness's own id of the value picked. An
      // option without a row is on Default, as every option of a Session from before is.
      yield* sql`
        CREATE TABLE harness_option_picks (
          session_id TEXT NOT NULL REFERENCES sessions (id),
          harness TEXT NOT NULL,
          option TEXT NOT NULL,
          value TEXT NOT NULL,
          PRIMARY KEY (session_id, harness, option)
        ) STRICT
      `;
    }),
  },
  {
    id: 9,
    name: "session-titles-and-activity",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // A Session's title, null while it has none; when it was started and its last activity,
      // in milliseconds since 1970.
      yield* sql`ALTER TABLE sessions ADD COLUMN title TEXT`;
      yield* sql`ALTER TABLE sessions ADD COLUMN started_at INTEGER NOT NULL DEFAULT 0`;
      yield* sql`ALTER TABLE sessions ADD COLUMN last_activity INTEGER NOT NULL DEFAULT 0`;
      // A Session from before was started when its first Turn started, or, without one, when
      // it last changed; its last activity is when it last changed.
      yield* sql`
        UPDATE sessions SET last_activity = changed_at,
          started_at = COALESCE(
            (SELECT MIN(t.started_at) FROM turns t WHERE t.session_id = sessions.id),
            changed_at)
      `;
      // Its title is its first message, cut short; a Session without a message has none.
      const firsts = yield* sql<{ readonly id: string; readonly message: string | null }>`
        SELECT s.id, (SELECT json_extract(i.content, '$.text') FROM session_items i
          WHERE i.session_id = s.id AND i.kind = 'UserMessage' ORDER BY i.position LIMIT 1)
          AS message
        FROM sessions s
      `;
      for (const { id, message } of firsts) {
        const title = typeof message === "string" ? firstTitle(message) : null;
        if (title !== null) {
          yield* sql`UPDATE sessions SET title = ${title} WHERE id = ${id}`;
        }
      }
    }),
  },
  {
    id: 10,
    name: "titles-set-by-the-user",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Whether the user set the Session's title (1) or not (0). No Session from before was
      // renamed.
      yield* sql`ALTER TABLE sessions ADD COLUMN title_set_by_user INTEGER NOT NULL DEFAULT 0`;
    }),
  },
  {
    id: 11,
    name: "sessions-last-seen",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // When the user last saw a Session, by the Host's clock in milliseconds since 1970; null
      // while the user never has.
      yield* sql`ALTER TABLE sessions ADD COLUMN last_seen INTEGER`;
      // A Session from before counts as seen at the migration, so that none shows up as
      // unread: by the Host's clock, or at its newest Turn's end where that is later, as after
      // the clock was set back.
      const now = yield* Clock.currentTimeMillis;
      yield* sql`
        UPDATE sessions SET last_seen = MAX(${now}, COALESCE(
          (SELECT MAX(t.ended_at) FROM turns t WHERE t.session_id = sessions.id), ${now}))
      `;
    }),
  },
  {
    id: 12,
    name: "names-written-into-harness-conversations",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The name DM Bench last wrote into a Harness Conversation, or started it with; null
      // while it wrote none, as into every Harness Conversation from before.
      yield* sql`ALTER TABLE harness_conversations ADD COLUMN name_written TEXT`;
    }),
  },
  {
    id: 13,
    name: "bench-settings",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // DM Bench's own settings, in their one row: whether notifications are on (1) or off
      // (0). They are on at first, also on a Data Folder from before.
      yield* sql`
        CREATE TABLE bench_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          notifications INTEGER NOT NULL CHECK (notifications IN (0, 1))
        ) STRICT
      `;
      yield* sql`INSERT INTO bench_settings (id, notifications) VALUES (1, 1)`;
    }),
  },
  {
    id: 14,
    name: "deleted-sessions",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // A marker for each Session that was deleted: its id and when it was deleted, by the
      // Host's clock in milliseconds since 1970. What the Session held is gone with it.
      yield* sql`
        CREATE TABLE deleted_sessions (
          id TEXT PRIMARY KEY,
          deleted_at INTEGER NOT NULL
        ) STRICT
      `;
    }),
  },
];
