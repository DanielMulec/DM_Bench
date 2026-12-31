/**
 * The condition on `turns`, under the name or alias a statement gives it, for each reader of the Turns
 * that a Client is told of or that are counted: a Turn that never began is none of them (#106).
 */
export const shownTurnCondition = (alias: string) => `${alias}.never_began = 0`;
