import type { ESTree } from "vite-plus/lint/plugins";

import { memberName } from "./static-text.ts";

const shapeMakers = new Set([
  "Service",
  "Struct",
  "TaggedStruct",
  "Class",
  "TaggedClass",
  "TaggedError",
]);
const functionWrappers = new Set(["memo", "fn", "fnUntraced"]);
const fieldPreservingTypes = new Set(["Readonly", "Partial", "Required"]);

interface OwnName {
  readonly name: string;
  readonly isHashPrivate: boolean;
}

const keyName = (key: ESTree.Node): string | undefined => {
  switch (key.type) {
    case "Identifier":
      return key.name;
    case "PrivateIdentifier":
      return `#${key.name}`;
    case "Literal":
      return typeof key.value === "string" ? key.value : undefined;
    default:
      return undefined;
  }
};

const memberNames = (members: ReadonlyArray<ESTree.Node>): ReadonlyArray<OwnName> =>
  members.flatMap((member) => {
    if (!("key" in member)) {
      return [];
    }
    const name = keyName(member.key);
    const isHashPrivate = member.key.type === "PrivateIdentifier";
    return name === undefined ? [] : [{ name, isHashPrivate }];
  });

const namesInPattern = (
  pattern: ESTree.Node | null,
  namesOfProperty: (
    property: ESTree.BindingProperty | ESTree.AssignmentTargetProperty,
  ) => string | ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const namesIn = (inner: ESTree.Node | null) => namesInPattern(inner, namesOfProperty);
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "AssignmentPattern":
      return namesIn(pattern.left);
    case "RestElement":
      return namesIn(pattern.argument);
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        property.type === "Property" ? namesOfProperty(property) : namesIn(property),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap(namesIn);
    default:
      return [];
  }
};

const parameterNames = (parameter: ESTree.Node): ReadonlyArray<OwnName> =>
  namesInPattern(parameter, ({ key }) => keyName(key) ?? []).map((name) => ({
    name,
    isHashPrivate: false,
  }));

const boundNames = (pattern: ESTree.Node): ReadonlyArray<string> =>
  namesInPattern(pattern, ({ value }) => boundNames(value));

const makerName = (callee: ESTree.Node | null): string | undefined => {
  switch (callee?.type) {
    case "Identifier":
      return callee.name;
    case "MemberExpression":
      return memberName(callee);
    case "CallExpression":
      return makerName(callee.callee);
    default:
      return undefined;
  }
};

const makes = (makers: ReadonlySet<string>, callee: ESTree.Node | null): boolean =>
  makers.has(makerName(callee) ?? "");

const namesGivenTo = (call: ESTree.CallExpression): ReadonlyArray<OwnName> => {
  const { callee } = call;
  if (makes(shapeMakers, callee)) {
    return [
      ...(callee.type === "CallExpression" ? namesGivenTo(callee) : []),
      ...ownNames(call.typeArguments),
      ...call.arguments.filter(({ type }) => type === "ObjectExpression").flatMap(ownNames),
    ];
  }
  if (makes(functionWrappers, callee)) {
    return call.arguments
      .filter(({ type }) => type === "FunctionExpression" || type === "ArrowFunctionExpression")
      .flatMap(ownNames);
  }
  return callee.type === "MemberExpression" && callee.object.type === "CallExpression"
    ? namesGivenTo(callee.object)
    : [];
};

export const ownNames = (node: ESTree.Node | null | undefined): ReadonlyArray<OwnName> => {
  switch (node?.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration":
      return ownNames(node.declaration);
    case "VariableDeclaration":
      return node.declarations.flatMap(({ init }) => ownNames(init));
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "TSDeclareFunction":
    case "TSFunctionType":
      return node.params.flatMap(parameterNames);
    case "ClassDeclaration":
    case "ClassExpression":
      return [
        ...memberNames(node.body.body),
        ...ownNames(node.superClass),
        ...(makes(shapeMakers, node.superClass) ? ownNames(node.superTypeArguments) : []),
      ];
    case "TSTypeParameterInstantiation":
      return node.params.flatMap(ownNames);
    case "TSInterfaceDeclaration":
      return memberNames(node.body.body);
    case "TSTypeAliasDeclaration":
      return ownNames(node.typeAnnotation);
    case "TSTypeLiteral":
      return memberNames(node.members);
    case "TSIntersectionType":
    case "TSUnionType":
      return node.types.flatMap(ownNames);
    case "TSTypeReference":
      return node.typeName.type === "Identifier" && fieldPreservingTypes.has(node.typeName.name)
        ? ownNames(node.typeArguments)
        : [];
    case "ObjectExpression":
      return memberNames(node.properties);
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return ownNames(node.expression);
    case "CallExpression":
      return namesGivenTo(node);
    default:
      return [];
  }
};

const declaredNames = (node: ESTree.Node | null): ReadonlyArray<string> => {
  switch (node?.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration":
      return declaredNames(node.declaration);
    case "VariableDeclaration":
      return node.declarations.flatMap(({ id }) => boundNames(id));
    case "FunctionDeclaration":
    case "TSDeclareFunction":
    case "ClassDeclaration":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSEnumDeclaration":
      return node.id === null ? [] : [node.id.name];
    default:
      return [];
  }
};

export const isDeclaration = (node: ESTree.Node): boolean =>
  node.type === "ExportDefaultDeclaration" || declaredNames(node).length > 0;

const localExportAliases = (program: ESTree.Program, name: string): ReadonlyArray<string> =>
  program.body.flatMap((statement) => {
    if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;
      return declaration.type === "Identifier" && declaration.name === name ? ["default"] : [];
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.source !== null) {
      return [];
    }
    return statement.specifiers.flatMap(({ exported, local }) =>
      local.type === "Identifier" && local.name === name
        ? [exported.type === "Literal" ? exported.value : exported.name]
        : [],
    );
  });

export const exportedNames = (node: ESTree.Node): ReadonlyArray<string> => {
  if (node.parent?.type !== "Program") {
    return [];
  }
  const program = node.parent;
  const declared = declaredNames(node);
  const aliases = declared.flatMap((name) => localExportAliases(program, name));
  if (node.type === "ExportDefaultDeclaration") {
    return ["default", ...aliases];
  }
  return node.type === "ExportNamedDeclaration" ? [...declared, ...aliases] : aliases;
};
