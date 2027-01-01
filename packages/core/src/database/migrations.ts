import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { randomUUID } from "node:crypto";

import { firstTitle } from "../titles.ts";
import type { Migration } from "./database.ts";
import { continuingCutTurns } from "./continuing-cut-turns.ts";
import { loginShellEnvironment } from "./login-shell-environment.ts";
import { owedWorkOfEveryKind } from "./owed-work-of-every-kind.ts";
import { queuedMessagesPastAHold } from "./queued-messages-past-a-hold.ts";
import { workingFoldersOfTurns } from "./working-folders-of-turns.ts";

/**
 * The one numbered list of migrations that tells the format of the Core's data. A step is
 * only ever added at the end; a step that shipped is never changed.
 */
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
  /** `sessions.changed_at`: in milliseconds since 1970. */
  {
    id: 2,
    name: "host-id-and-session-dates",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE host (
          id TEXT PRIMARY KEY
        ) STRICT
      `;
      yield* sql`INSERT INTO host (id) VALUES (${randomUUID()})`;
      yield* sql`ALTER TABLE sessions ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0`;
      yield* sql`UPDATE sessions SET changed_at = rowid`;
    }),
  },
  /**
   * `harness_conversations.conversation_id`: the Harness's own id of the conversation, which
   * it names after the conversation started. `turns`: times in milliseconds since 1970.
   * `session_items.content`: as JSON.
   */
  {
    id: 3,
    name: "session-records",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE harness_conversations (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id),
          harness TEXT NOT NULL,
          conversation_id TEXT
        ) STRICT
      `;
      yield* sql`CREATE INDEX harness_conversations_by_session ON harness_conversations (session_id)`;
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
  /**
   * `resume_at`: the position a Harness Conversation settled at last, in the Harness's own words.
   * `turns.usage`: the usage totals the Harness reported for a Turn, as JSON.
   */
  {
    id: 4,
    name: "resume-positions-and-turn-usage",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE harness_conversations ADD COLUMN resume_at TEXT`;
      yield* sql`ALTER TABLE harness_conversations ADD COLUMN replaces TEXT REFERENCES harness_conversations (id)`;
      yield* sql`ALTER TABLE turns ADD COLUMN usage TEXT`;
    }),
  },
  /**
   * The subagent that made a Session Item and that subagent's parent, as ids its Harness
   * Adapter gave; the parent is null for a subagent the main agent started.
   */
  {
    id: 5,
    name: "subagents-of-session-items",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE session_items ADD COLUMN subagent_id TEXT`;
      yield* sql`ALTER TABLE session_items ADD COLUMN subagent_parent_id TEXT`;
    }),
  },
  /** `stop_reason`: what stopped a Turn that failed, as its Harness Adapter knew it, as JSON. */
  {
    id: 6,
    name: "stop-reasons-of-turns",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE turns ADD COLUMN stop_reason TEXT`;
    }),
  },
  /** `permission_mode`: by DM Bench's own name for it. */
  {
    id: 7,
    name: "session-settings",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'fullAccess'`;
      yield* sql`ALTER TABLE sessions ADD COLUMN plan INTEGER NOT NULL DEFAULT 0`;
    }),
  },
  /**
   * `value`: the Harness's own id of the value picked. An option without a row is on Default.
   */
  {
    id: 8,
    name: "harness-option-picks",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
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
  /** `started_at` and `last_activity`: in milliseconds since 1970. */
  {
    id: 9,
    name: "session-titles-and-activity",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE sessions ADD COLUMN title TEXT`;
      yield* sql`ALTER TABLE sessions ADD COLUMN started_at INTEGER NOT NULL DEFAULT 0`;
      yield* sql`ALTER TABLE sessions ADD COLUMN last_activity INTEGER NOT NULL DEFAULT 0`;
      yield* sql`
        UPDATE sessions SET last_activity = changed_at,
          started_at = COALESCE(
            (SELECT MIN(t.started_at) FROM turns t WHERE t.session_id = sessions.id),
            changed_at)
      `;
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
      yield* sql`ALTER TABLE sessions ADD COLUMN title_set_by_user INTEGER NOT NULL DEFAULT 0`;
    }),
  },
  /** `last_seen`: by the Host's clock, in milliseconds since 1970. */
  {
    id: 11,
    name: "sessions-last-seen",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE sessions ADD COLUMN last_seen INTEGER`;
      const now = yield* Clock.currentTimeMillis;
      yield* sql`
        UPDATE sessions SET last_seen = MAX(${now}, COALESCE(
          (SELECT MAX(t.ended_at) FROM turns t WHERE t.session_id = sessions.id), ${now}))
      `;
    }),
  },
  /** `name_written`: the name DM Bench last wrote into the conversation, or started it with. */
  {
    id: 12,
    name: "names-written-into-harness-conversations",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE harness_conversations ADD COLUMN name_written TEXT`;
    }),
  },
  {
    id: 13,
    name: "bench-settings",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE bench_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          notifications INTEGER NOT NULL CHECK (notifications IN (0, 1))
        ) STRICT
      `;
      yield* sql`INSERT INTO bench_settings (id, notifications) VALUES (1, 1)`;
    }),
  },
  /** `deleted_at`: by the Host's clock, in milliseconds since 1970. */
  {
    id: 14,
    name: "deleted-sessions",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE deleted_sessions (
          id TEXT PRIMARY KEY,
          deleted_at INTEGER NOT NULL
        ) STRICT
      `;
    }),
  },
  /**
   * `snapshots`: a Turn's Snapshots or why it lacks them, and `changes`: the list of its
   * changes, each as JSON; null for a Turn saved before.
   */
  {
    id: 15,
    name: "snapshots-of-turns",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE turns ADD COLUMN snapshots TEXT`;
      yield* sql`ALTER TABLE turns ADD COLUMN changes TEXT`;
    }),
  },
  /**
   * `harness_started`: for a Turn the Harness started by itself, the Background Task that
   * opened it, as JSON; null for a Turn a message of the user's started.
   */
  {
    id: 16,
    name: "turns-the-harness-started",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE turns ADD COLUMN harness_started TEXT`;
    }),
  },
  /**
   * `stored_files`: each file the Host stored in its folder of files, under the id it made:
   * its type as its bytes told it, its size in bytes, and `stored_at`, by the Host's clock in
   * milliseconds since 1970.
   */
  {
    id: 17,
    name: "stored-files",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE stored_files (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          size INTEGER NOT NULL,
          stored_at INTEGER NOT NULL
        ) STRICT
      `;
    }),
  },
  /** `project_trust`: 1 while Project Trust is on, for all Projects and for each one. */
  {
    id: 18,
    name: "project-trust-switches",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        ALTER TABLE bench_settings ADD COLUMN
          project_trust INTEGER NOT NULL DEFAULT 1 CHECK (project_trust IN (0, 1))
      `;
      yield* sql`
        ALTER TABLE projects ADD COLUMN
          project_trust INTEGER NOT NULL DEFAULT 1 CHECK (project_trust IN (0, 1))
      `;
    }),
  },
  /** `idle_minutes`: how long a Harness without work stays, in minutes; null for never. */
  {
    id: 19,
    name: "idle-time",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        ALTER TABLE bench_settings ADD COLUMN
          idle_minutes INTEGER DEFAULT 30
            CHECK (idle_minutes IS NULL OR idle_minutes IN (15, 30, 60, 120, 240, 480, 1440))
      `;
    }),
  },
  /** `permission_mode`: the Permission Mode a Turn runs in; null while unknown or saved before. */
  {
    id: 20,
    name: "permission-modes-of-turns",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE turns ADD COLUMN permission_mode TEXT`;
    }),
  },
  {
    id: 21,
    name: "receipts",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE receipts (
          request_id TEXT PRIMARY KEY,
          session_id TEXT REFERENCES sessions (id),
          project_id TEXT,
          kind TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK (outcome IN ('accepted', 'refused')),
          answered TEXT NOT NULL,
          turn_id TEXT
        ) STRICT
      `;
      yield* sql`CREATE INDEX receipts_by_session ON receipts (session_id)`;
    }),
  },
  // A message without a row in `message_hand_overs` is one of which nothing is known (ADR 0025).
  {
    id: 22,
    name: "owed-work-and-hand-over-marks",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE owed_work (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES sessions (id),
          kind TEXT NOT NULL,
          piece TEXT NOT NULL
        ) STRICT
      `;
      yield* sql`CREATE INDEX owed_work_by_session ON owed_work (session_id)`;
      yield* sql`
        CREATE TABLE message_hand_overs (
          session_id TEXT NOT NULL,
          item_id TEXT NOT NULL,
          handing_at INTEGER,
          confirmed_at INTEGER,
          PRIMARY KEY (session_id, item_id),
          FOREIGN KEY (session_id, item_id) REFERENCES session_items (session_id, id)
        ) STRICT
      `;
    }),
  },
  {
    id: 23,
    name: "queued-messages",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE queued_messages (
          session_id TEXT NOT NULL REFERENCES sessions (id),
          id TEXT NOT NULL,
          place INTEGER NOT NULL,
          text TEXT NOT NULL,
          images TEXT NOT NULL,
          sent_by TEXT NOT NULL,
          picks TEXT NOT NULL,
          plan INTEGER NOT NULL CHECK (plan IN (0, 1)),
          waits_for_background_tasks INTEGER NOT NULL DEFAULT 0
            CHECK (waits_for_background_tasks IN (0, 1)),
          PRIMARY KEY (session_id, id)
        ) STRICT
      `;
      yield* sql`
        ALTER TABLE sessions ADD COLUMN
          queue_held INTEGER NOT NULL DEFAULT 0 CHECK (queue_held IN (0, 1))
      `;
      yield* sql`
        ALTER TABLE turns ADD COLUMN stopping INTEGER NOT NULL DEFAULT 0 CHECK (stopping IN (0, 1))
      `;
      yield* sql`ALTER TABLE turns ADD COLUMN not_sent TEXT`;
      yield* sql`ALTER TABLE message_hand_overs ADD COLUMN place INTEGER`;
      yield* sql`ALTER TABLE message_hand_overs ADD COLUMN picks TEXT`;
      yield* sql`ALTER TABLE message_hand_overs ADD COLUMN plan INTEGER`;
      yield* sql`
        ALTER TABLE bench_settings ADD COLUMN
          enter_while_turn_runs TEXT NOT NULL DEFAULT 'send'
            CHECK (enter_while_turn_runs IN ('send', 'queue'))
      `;
    }),
  },
  owedWorkOfEveryKind,
  /**
   * `turns.never_began`: 1 for a Turn whose messages were provably never handed over, which the
   * Session Record keeps and no Client is told of. What a message without `picks` and `plan` was sent
   * with is not known: one that can still wait as a Queued Message needs both, so it gets its Session's.
   */
  {
    id: 25,
    name: "turns-that-never-began",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        ALTER TABLE turns ADD COLUMN
          never_began INTEGER NOT NULL DEFAULT 0 CHECK (never_began IN (0, 1))
      `;
      yield* sql`
        UPDATE message_hand_overs SET
          picks = (SELECT json_group_object(p.option, p.value)
            FROM session_items i JOIN turns t ON t.id = i.turn_id
              JOIN harness_conversations c ON c.id = t.harness_conversation_id
              JOIN harness_option_picks p ON p.session_id = i.session_id AND p.harness = c.harness
            WHERE i.session_id = message_hand_overs.session_id
              AND i.id = message_hand_overs.item_id),
          plan = (SELECT s.plan FROM sessions s WHERE s.id = message_hand_overs.session_id)
        WHERE picks IS NULL AND handing_at IS NULL AND confirmed_at IS NULL
      `;
    }),
  },
  continuingCutTurns,
  queuedMessagesPastAHold,
  loginShellEnvironment,
  workingFoldersOfTurns,
];
