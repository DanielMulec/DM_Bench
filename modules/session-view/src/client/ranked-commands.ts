import type { SlashCommand } from "@dm-bench/core/shapes";

const ranks = {
  nameIs: 0,
  nameBegins: 1,
  nameContains: 2,
  nameHoldsLettersInOrder: 3,
  descriptionContains: 4,
  none: Number.POSITIVE_INFINITY,
} as const;

const otherNamesLag = 0.5;

const holdsLettersInOrder = (name: string, typed: string): boolean => {
  let from = 0;
  for (const letter of typed) {
    const at = name.indexOf(letter, from);
    if (at === -1) {
      return false;
    }
    from = at + letter.length;
  }
  return true;
};

type NameTest = (name: string, typed: string) => boolean;

const nameTests: ReadonlyArray<readonly [rank: number, passes: NameTest]> = [
  [ranks.nameIs, (name, typed) => name === typed],
  [ranks.nameBegins, (name, typed) => name.startsWith(typed)],
  [ranks.nameContains, (name, typed) => name.includes(typed)],
  [ranks.nameHoldsLettersInOrder, holdsLettersInOrder],
];

const rankAsWritten = (name: string, typed: string): number =>
  nameTests.find(([, passes]) => passes(name, typed))?.[0] ?? ranks.none;

const composed = (lower: string): string => lower.normalize("NFC");

const rankOfName = (name: string, typed: string): number => {
  const lower = name.toLowerCase();
  const written = rankAsWritten(lower, typed);
  return written === ranks.none ? rankAsWritten(composed(lower), composed(typed)) : written;
};

const rankOf = ({ description, name, otherNames }: SlashCommand, typed: string): number =>
  Math.min(
    rankOfName(name, typed),
    ...otherNames.map((other) => rankOfName(other, typed) + otherNamesLag),
    description.toLowerCase().includes(typed) ? ranks.descriptionContains : ranks.none,
  );

export interface RankedCommands {
  readonly listed: ReadonlyArray<SlashCommand>;
  /** Whether a name matches, and not descriptions alone. */
  readonly byName: boolean;
}

export const rankedCommands = (
  commands: ReadonlyArray<SlashCommand>,
  typed: string,
  {
    besideHeldBack,
  }: {
    /**
     * Whether what was typed is the name of a command DM Bench holds back, which is not among
     * `commands`: then only names that begin with or contain what was typed are listed.
     */
    readonly besideHeldBack: boolean;
  },
): RankedCommands => {
  if (typed === "") {
    return { listed: commands, byName: commands.length > 0 };
  }
  const lower = typed.toLowerCase();
  const listedBelow = besideHeldBack ? ranks.nameHoldsLettersInOrder : ranks.none;
  const ranked = commands
    .flatMap((command) => {
      const rank = rankOf(command, lower);
      return rank < listedBelow ? [{ command, rank }] : [];
    })
    .toSorted((a, b) => a.rank - b.rank);
  return {
    listed: ranked.map(({ command }) => command),
    byName: ranked.some(({ rank }) => rank < ranks.descriptionContains),
  };
};
