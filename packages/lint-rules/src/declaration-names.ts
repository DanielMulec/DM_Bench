import type { ESTree } from "vite-plus/lint/plugins";

export const isPrivateMember = (node: ESTree.Node): boolean =>
  (node.type === "MethodDefinition" || node.type === "PropertyDefinition") &&
  (node.key.type === "PrivateIdentifier" || node.accessibility === "private");

const identifierNames = (pattern: ESTree.Node | null | undefined): ReadonlyArray<string> => {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "AssignmentPattern":
      return identifierNames(pattern.left);
    case "RestElement":
      return identifierNames(pattern.argument);
    case "TSParameterProperty":
      return identifierNames(pattern.parameter);
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        property.type === "Property" ? memberNames([property]) : identifierNames(property),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap(identifierNames);
    default:
      return [];
  }
};

const memberNames = (members: ReadonlyArray<ESTree.Node>): ReadonlyArray<string> =>
  members.flatMap((member) => {
    if (!("key" in member) || isPrivateMember(member)) {
      return [];
    }
    const { key } = member;
    if (key.type === "Identifier") {
      return [key.name];
    }
    return key.type === "Literal" && typeof key.value === "string" ? [key.value] : [];
  });

export const ownNames = (node: ESTree.Node | null | undefined): ReadonlyArray<string> => {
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
      return node.params.flatMap(identifierNames);
    case "ClassDeclaration":
      return [
        ...memberNames(node.body.body),
        ...ownNames(node.superClass),
        ...ownNames(node.superTypeArguments),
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
      return ownNames(node.typeArguments);
    case "ObjectExpression":
      return memberNames(node.properties);
    case "CallExpression":
      return [node.callee, ...node.arguments].flatMap(ownNames);
    default:
      return [];
  }
};

export const exportedNames = (node: ESTree.Node): ReadonlyArray<string> => {
  if (node.type === "ExportDefaultDeclaration") {
    return ["default"];
  }
  if (node.type !== "ExportNamedDeclaration") {
    return [];
  }
  const { declaration } = node;
  if (declaration?.type === "VariableDeclaration") {
    return declaration.declarations.flatMap(({ id }) => identifierNames(id));
  }
  return declaration !== null && "id" in declaration ? identifierNames(declaration.id) : [];
};
