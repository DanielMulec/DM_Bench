import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Option, Schema, SchemaTransformation } from "effect";
import type { SchemaAST } from "effect";
import { Rpc, RpcGroup, RpcMiddleware, RpcSchema } from "effect/rpc";
import { createHash } from "node:crypto";

import {
  ChangedLine,
  connectionVersion,
  HostRpcs,
  ImageId,
  ItemContent,
  SessionRow,
} from "./shapes.ts";

const committed = {
  version: 44,
  shape: "0aa8fb3ca6371045bdc2ce634299d62ab6882e502077308b187f9995543eb7b2",
};

const versionToCommit =
  connectionVersion === committed.version ? connectionVersion + 1 : connectionVersion;

const howToUpdate = (shape: string) =>
  `The shape of what goes over the connection and \`connectionVersion\` change together. Where a payload, a success, an error or a stream of \`HostRpcs\` changed, set \`connectionVersion\` in packages/core/src/shapes.ts to ${versionToCommit}, and \`committed\` in this test to { version: ${versionToCommit}, shape: "${shape}" }. After a merge of two branches that both raised it, that is one above theirs.`;

type Json =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

const named = (key: PropertyKey): Json => (typeof key === "symbol" ? { symbol: String(key) } : key);

/** Sorted by their keys, so that the order in which an annotation was written does not count. */
const sorted = (value: unknown): Json => {
  switch (typeof value) {
    case "string":
    case "number":
    case "boolean":
      return value;
    case "bigint":
      return { bigint: String(value) };
    case "object":
      if (value === null) {
        return null;
      }
      return Array.isArray(value)
        ? value.map(sorted)
        : Object.entries(value)
            .toSorted(([one], [other]) => (one < other ? -1 : 1))
            .map(([key, inner]) => [key, sorted(inner)]);
    default:
      return assert.fail(`A Schema's annotation holds a ${typeof value}, which has no fixed form.`);
  }
};

/** A check by what it says of itself, as its function cannot be read: one that says nothing fails. */
const checkShape = (check: SchemaAST.Check<never>): Json => {
  if (check._tag === "FilterGroup") {
    return ["all of", ...check.checks.map(checkShape)];
  }
  const { expected, representation } = check.annotations ?? {};
  const rule =
    representation ??
    expected ??
    assert.fail(
      "A check of a Schema says nothing of its rule, so that a change of it would not show: use one of Effect's own checks, or give it an `expected` that names the rule.",
    );
  return ["check", sorted(rule), check.aborted];
};

const declarationShape = (
  { annotations, typeParameters }: SchemaAST.Declaration,
  shapeOf: (ast: SchemaAST.AST) => Json,
): Json => {
  const representation = annotations?.["representation"];
  if (representation === undefined && typeParameters.length === 0) {
    return assert.fail(
      `The declared Schema ${String(annotations?.["identifier"])} says nothing of its shape: give it a \`representation\`.`,
    );
  }
  return [sorted(representation ?? null), typeParameters.map(shapeOf)];
};

const ownShape = (ast: SchemaAST.AST, shapeOf: (ast: SchemaAST.AST) => Json): Json => {
  switch (ast._tag) {
    case "Declaration":
      return declarationShape(ast, shapeOf);
    case "Literal":
      return sorted(ast.literal);
    case "UniqueSymbol":
      return named(ast.symbol);
    case "Enum":
      return ast.enums.map(([, value]) => value);
    case "TemplateLiteral":
      return ast.parts.map(shapeOf);
    case "Arrays":
      return [ast.elements.map(shapeOf), ast.rest.map(shapeOf)];
    case "Objects":
      return [
        ast.propertySignatures
          .toSorted((one, other) => (String(one.name) < String(other.name) ? -1 : 1))
          .map(({ name, type }) => [named(name), shapeOf(type)]),
        ast.indexSignatures.map(({ parameter, type }) => [shapeOf(parameter), shapeOf(type)]),
      ];
    case "Union":
      return [ast.options?.mode ?? "anyOf", ast.types.map(shapeOf)];
    case "Suspend":
      return shapeOf(ast.thunk());
    default:
      return null;
  }
};

/**
 * What a Schema says of the values it takes, on both sides of each transformation. Its names, its
 * brands, its constructor defaults and the order of its fields are left out: they are not sent. A
 * transformation counts as being there, with both its sides; a change inside its functions does not
 * show. A Schema met again inside itself is given as how many levels up it stands.
 */
const schemaShape = (root: SchemaAST.AST): Json => {
  const around: Array<SchemaAST.AST> = [];
  const shapeOf = (ast: SchemaAST.AST): Json => {
    const above = around.lastIndexOf(ast);
    if (above !== -1) {
      return { again: around.length - above };
    }
    around.push(ast);
    const shape = {
      is: ast._tag,
      optional: ast.context?.isOptional ?? false,
      own: ownShape(ast, shapeOf),
      checks: (ast.checks ?? []).map(checkShape),
      encodedChecks: (("encodingChecks" in ast ? ast.encodingChecks : undefined) ?? []).map(
        checkShape,
      ),
      encodedAs: (ast.encoding ?? []).map(({ to }) => shapeOf(to)),
    };
    around.pop();
    return shape;
  };
  return shapeOf(root);
};

interface Request {
  readonly _tag: string;
  readonly payloadSchema: Schema.Constraint;
  readonly successSchema: Schema.Constraint;
  readonly errorSchema: Schema.Constraint;
  readonly middlewares: ReadonlySet<{ readonly key: string; readonly error: Schema.Constraint }>;
}

interface Group {
  readonly requests: ReadonlyMap<string, Request>;
}

const rpcShape = (rpc: Request): Json => {
  const { errorSchema, middlewares, payloadSchema, successSchema } = rpc;
  const streamed = RpcSchema.isStreamSchema(successSchema) ? successSchema : null;
  return {
    tag: rpc._tag,
    stream: streamed !== null,
    payload: schemaShape(payloadSchema.ast),
    success: schemaShape((streamed?.success ?? successSchema).ast),
    error: schemaShape(errorSchema.ast),
    streamError: streamed === null ? null : schemaShape(streamed.error.ast),
    middlewareErrors: [...middlewares]
      .toSorted((one, other) => (one.key < other.key ? -1 : 1))
      .map(({ error }) => schemaShape(error.ast)),
  };
};

const wireShapeFingerprint = ({ requests }: Group): string => {
  const shapes = [...requests.values()]
    .toSorted((one, other) => (one._tag < other._tag ? -1 : 1))
    .map(rpcShape);
  return createHash("sha256").update(JSON.stringify(shapes)).digest("hex");
};

describe("the connection's version", () => {
  it("is raised with every change of what goes over the connection", () => {
    const shape = wireShapeFingerprint(HostRpcs);

    assert.deepStrictEqual({ version: connectionVersion, shape }, committed, howToUpdate(shape));
  });
});

class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()("Refused", {
  why: Schema.String,
}) {}
class Gone extends Schema.TaggedError<Gone, { readonly brand: unique symbol }>()("Gone", {}) {}

class Guard extends RpcMiddleware.Service<Guard>()("test/Guard", { error: Refused }) {}
class OtherGuard extends RpcMiddleware.Service<OtherGuard>()("test/Guard", { error: Gone }) {}

const ofPayload = (payload: Schema.Struct.Fields) => RpcGroup.make(Rpc.make("Ask", { payload }));

const ofField = (field: Schema.Top) => ofPayload({ field });

interface Folder {
  readonly name: string;
  readonly folders: ReadonlyArray<Folder>;
}

const folderNamedBy = (name: Schema.Codec<string>): Schema.Codec<Folder> => {
  const folder: Schema.Codec<Folder> = Schema.Struct({
    name,
    folders: Schema.Array(Schema.suspend(() => folder)),
  });
  return folder;
};

const kinds = (...values: ReadonlyArray<string>) => Schema.Literals(values);

const asSent = (sent: Schema.Codec<string>) =>
  sent.pipe(
    Schema.decodeTo(
      Schema.Struct({ text: Schema.String }),
      SchemaTransformation.transform({
        decode: (text: string) => ({ text }),
        encode: ({ text }: { readonly text: string }) => text,
      }),
    ),
  );

const checkedFor = (expected: string) =>
  Schema.String.check(Schema.makeFilter((text: string) => text !== "", { expected }));

const changes: ReadonlyArray<readonly [what: string, before: () => Group, after: () => Group]> = [
  ["a request's name", () => RpcGroup.make(Rpc.make("Ask")), () => RpcGroup.make(Rpc.make("Tell"))],
  [
    "a request more",
    () => RpcGroup.make(Rpc.make("Ask")),
    () => RpcGroup.make(Rpc.make("Ask"), Rpc.make("Tell")),
  ],
  [
    "a field's name",
    () => ofPayload({ id: Schema.String }),
    () => ofPayload({ key: Schema.String }),
  ],
  ["a field's type", () => ofField(Schema.String), () => ofField(Schema.Finite)],
  [
    "whether a field may be missing",
    () => ofField(Schema.String),
    () => ofField(Schema.optionalKey(Schema.String)),
  ],
  [
    "whether a field may be missing as it is sent",
    () => ofField(Schema.String),
    () => ofField(Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("")))),
  ],
  ["a literal", () => ofField(kinds("a", "b")), () => ofField(kinds("a", "c"))],
  ["a literal more", () => ofField(kinds("a", "b")), () => ofField(kinds("a", "b", "c"))],
  [
    "a union's member",
    () => ofField(Schema.Union([Schema.String, Schema.Null])),
    () => ofField(Schema.Union([Schema.String, Schema.Boolean])),
  ],
  [
    "a tuple's rest",
    () => ofField(Schema.Tuple([Schema.String])),
    () => ofField(Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.String])),
  ],
  [
    "a record's values",
    () => ofField(Schema.Record(Schema.String, Schema.String)),
    () => ofField(Schema.Record(Schema.String, Schema.Boolean)),
  ],
  [
    "a check",
    () => ofField(Schema.String),
    () => ofField(Schema.String.check(Schema.isMaxLength(3))),
  ],
  [
    "a check's limit",
    () => ofField(Schema.String.check(Schema.isMaxLength(3))),
    () => ofField(Schema.String.check(Schema.isMaxLength(4))),
  ],
  [
    "the rule a check of our own names",
    () => ofField(checkedFor("a word")),
    () => ofField(checkedFor("a word in capitals")),
  ],
  [
    "what a value is sent as",
    () => ofField(asSent(Schema.String)),
    () => ofField(asSent(Schema.String.check(Schema.isMaxLength(3)))),
  ],
  [
    "a declared type",
    () => ofField(Schema.DateTimeUtcFromMillis),
    () => ofField(Schema.DateFromMillis),
  ],
  [
    "a field inside a Schema that holds itself",
    () => ofField(folderNamedBy(Schema.String)),
    () => ofField(folderNamedBy(Schema.String.check(Schema.isMaxLength(3)))),
  ],
  [
    "a success",
    () => RpcGroup.make(Rpc.make("Ask", { success: Schema.String })),
    () => RpcGroup.make(Rpc.make("Ask", { success: Schema.Boolean })),
  ],
  [
    "an error",
    () => RpcGroup.make(Rpc.make("Ask", { error: Refused })),
    () => RpcGroup.make(Rpc.make("Ask", { error: Gone })),
  ],
  [
    "whether the answer is a stream",
    () => RpcGroup.make(Rpc.make("Ask", { success: Schema.String, error: Refused })),
    () => RpcGroup.make(Rpc.make("Ask", { success: Schema.String, error: Refused, stream: true })),
  ],
  [
    "a stream's success",
    () => RpcGroup.make(Rpc.make("Ask", { success: Schema.String, stream: true })),
    () => RpcGroup.make(Rpc.make("Ask", { success: Schema.Boolean, stream: true })),
  ],
  [
    "a stream's error",
    () => RpcGroup.make(Rpc.make("Ask", { error: Refused, stream: true })),
    () => RpcGroup.make(Rpc.make("Ask", { error: Gone, stream: true })),
  ],
  [
    "the error of a request whose answer is a stream",
    () => RpcGroup.make(Rpc.make("Ask", { error: Refused, stream: true }).setError(Refused)),
    () => RpcGroup.make(Rpc.make("Ask", { error: Refused, stream: true }).setError(Gone)),
  ],
  [
    "the error of the check before every request",
    () => RpcGroup.make(Rpc.make("Ask")).middleware(Guard),
    () => RpcGroup.make(Rpc.make("Ask")).middleware(OtherGuard),
  ],
];

describe("the fingerprint of what goes over the connection", () => {
  for (const [what, before, after] of changes) {
    it(`changes with ${what}, and is the same for the same Schemas made anew`, () => {
      assert.notStrictEqual(wireShapeFingerprint(before()), wireShapeFingerprint(after()));
      assert.strictEqual(wireShapeFingerprint(before()), wireShapeFingerprint(before()));
      assert.strictEqual(wireShapeFingerprint(after()), wireShapeFingerprint(after()));
    });
  }

  it("fails where a check says nothing of its rule", () => {
    const silent = Schema.String.check(Schema.makeFilter((text: string) => text !== ""));
    const inAGroup = Schema.String.check(
      Schema.makeFilter((text: string) => text !== "").and(Schema.isMaxLength(3)),
    );

    for (const field of [silent, inAGroup]) {
      assert.throws(() => wireShapeFingerprint(ofField(field)), /says nothing of its rule/u);
    }
  });

  it("leaves out what is not sent: a brand, a class's name, a default and the order of fields and requests", () => {
    class Named extends Schema.Class<Named, { readonly brand: unique symbol }>("Named")({
      id: Schema.String,
    }) {}
    class Renamed extends Schema.Class<Renamed, { readonly brand: unique symbol }>("Renamed")({
      id: Schema.String,
    }) {}

    const branded = Schema.String.pipe(Schema.brand("Id"));
    const defaulted = Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed("a")));
    const ask = Rpc.make("Ask");
    const tell = Rpc.make("Tell");
    const one = Schema.String;
    const other = Schema.Boolean;

    for (const [first, second] of [
      [ofField(Schema.String), ofField(branded)],
      [ofField(Schema.String), ofField(defaulted)],
      [ofField(Named), ofField(Renamed)],
      [ofPayload({ one, other }), ofPayload({ other, one })],
      [RpcGroup.make(ask, tell), RpcGroup.make(tell, ask)],
    ] as const) {
      assert.strictEqual(wireShapeFingerprint(first), wireShapeFingerprint(second));
    }
  });
});

describe("a value that a check of our own refuses", () => {
  const waitingWithoutARequest = {
    id: "a-session",
    projectId: "a-project",
    title: null,
    state: "waitingForUser",
    openRequest: null,
    lastActivity: 0,
    turnEnd: null,
    lastSeen: null,
  };

  for (const [what, schema, value, told] of [
    ["an image's id", ImageId, "../an-image", "an image's id is one the Host made"],
    ["a changed line", ChangedLine, { sign: "+", text: "a\n" }, "a line holds no end of line"],
    ["a Session Item's kind", ItemContent, { _tag: "Thinking" }, "Thinking is a known kind"],
    [
      "a Session's row",
      SessionRow,
      waitingWithoutARequest,
      "A row waits for the user exactly when it names an open Harness Request",
    ],
  ] as const) {
    it(`is refused with the reason: ${what}`, () => {
      const refusal = Exit.findErrorOption(Schema.decodeUnknownExit(schema)(value));

      assert.include(String(Option.getOrThrow(refusal)), told);
    });
  }
});
