import type { SlashCommand } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { Listbox, ListboxEmpty, ListboxOption } from "@dm-bench/ui/listbox";
import { useId, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

// The menu opens while the message begins with `/` and its first word is still being typed
// (#68): no whitespace yet, and no further slash, which a path has.
const typedName = (draft: string): string | undefined => /^\/([^\s/]*)$/u.exec(draft)?.[1];

const slashed = (name: string): string => `/${name}`;

const namesOf = (command: SlashCommand): ReadonlyArray<string> =>
  [command.name, ...command.otherNames].map((name) => name.toLowerCase());

const matchRanks = { nameBegins: 0, nameHolds: 1, descriptionHolds: 2 } as const;

type MatchRank = (typeof matchRanks)[keyof typeof matchRanks];

// Names that begin with what was typed first, then names that contain it, then descriptions
// that contain it, a command's other names counting as names (#68).
const matchOf = (command: SlashCommand, typed: string): MatchRank | undefined => {
  const names = namesOf(command);
  if (names.some((name) => name.startsWith(typed))) {
    return matchRanks.nameBegins;
  }
  if (names.some((name) => name.includes(typed))) {
    return matchRanks.nameHolds;
  }
  return command.description.toLowerCase().includes(typed)
    ? matchRanks.descriptionHolds
    : undefined;
};

const matching = (
  commands: ReadonlyArray<SlashCommand>,
  typed: string,
): { readonly listed: ReadonlyArray<SlashCommand>; readonly byName: boolean } => {
  const lower = typed.toLowerCase();
  const ranked = commands
    .flatMap((command) => {
      const match = matchOf(command, lower);
      return match === undefined ? [] : [{ command, match }];
    })
    .toSorted((a, b) => a.match - b.match);
  return {
    listed: ranked.map(({ command }) => command),
    byName: ranked.some(({ match }) => match !== matchRanks.descriptionHolds),
  };
};

interface ChosenRow {
  readonly typed: string;
  readonly place: number;
}

const chosenElseFirstNameMatch = (
  chosen: ChosenRow | undefined,
  typed: string,
  { listed, byName }: ReturnType<typeof matching>,
): number | undefined => {
  if (chosen?.typed === typed && chosen.place < listed.length) {
    return chosen.place;
  }
  return byName ? 0 : undefined;
};

const moves = { ArrowDown: 1, ArrowUp: -1 } as const;

const isMove = (key: string): key is keyof typeof moves => Object.hasOwn(moves, key);

const movedTo = (active: number | undefined, step: 1 | -1, count: number): number => {
  const from = active ?? (step > 0 ? -1 : count);
  return (from + step + count) % count;
};

const picksTheActiveRow = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  (event.key === "Enter" || event.key === "Tab") && !event.shiftKey;

const placedAboveTheBox = "absolute inset-x-0 bottom-full z-20 mb-2";

const intoView = (row: HTMLElement | null) => {
  row?.scrollIntoView({ block: "nearest" });
};

const MenuRows = ({
  id,
  listed,
  active,
  typed,
  onPick,
  onPoint,
}: {
  readonly id: string;
  readonly listed: ReadonlyArray<SlashCommand>;
  readonly active: number | undefined;
  readonly typed: string;
  readonly onPick: (command: SlashCommand) => void;
  readonly onPoint: ((place: number) => void) | undefined;
}) =>
  listed.length === 0 ? (
    <ListboxEmpty className={placedAboveTheBox}>
      {text("session.slashCommands.noMatch", { typed })}
    </ListboxEmpty>
  ) : (
    <Listbox
      id={id}
      aria-label={text("session.slashCommands")}
      className={`${placedAboveTheBox} max-h-72`}
    >
      {listed.map((command, place) => (
        <ListboxOption
          key={command.name}
          id={`${id}-${place}`}
          active={place === active}
          ref={place === active ? intoView : undefined}
          onClick={() => onPick(command)}
          onPointerMove={onPoint === undefined ? undefined : () => onPoint(place)}
        >
          <span className="max-w-1/2 shrink-0 truncate font-mono text-[13px] text-foreground">
            {slashed(command.name)}
          </span>
          {command.argumentHint === "" ? null : (
            <span className="max-w-[40%] shrink-0 truncate font-mono text-[13px] text-muted-foreground">
              {command.argumentHint}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {command.description}
          </span>
        </ListboxOption>
      ))}
    </Listbox>
  );

/** What the message box takes of the menu: the menu while it is open, and its field's names. */
export interface SlashMenu {
  /** The menu, drawn above the message box, or null while it is closed. */
  readonly menu: ReactNode;
  /** What the message box's field says of the menu, for a reader of the page. */
  readonly field: {
    readonly "aria-controls"?: string;
    readonly "aria-activedescendant"?: string;
    readonly "aria-autocomplete": "list";
  };
  /**
   * Takes a key pressed in the message box while the menu is open, and says whether the menu
   * took it, so that the message box does nothing more with it.
   */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

/**
 * The menu of the Slash Commands the Harness declares, which opens while the message begins
 * with `/` and its first word is still being typed. Typing narrows it, its first row active
 * when a name matches; arrow up and down move through it and wrap around, and while a name
 * matches the pointer makes the row under it active, until the word changes; Enter or Tab on
 * the active row, or a click on a row, writes `/name ` in place of the word and sends nothing;
 * Escape closes it until the word changes. While no row is active, as when only descriptions
 * match, Enter and Tab are the message box's, and Enter sends the message as typed. With no
 * command matching it says so, unless it is `quietWithoutMatch`.
 */
export const useSlashMenu = ({
  commands,
  draft,
  onDraft,
  quietWithoutMatch,
}: {
  readonly commands: ReadonlyArray<SlashCommand>;
  readonly draft: string;
  readonly onDraft: (draft: string) => void;
  /** Whether the menu stays closed while no command matches, as beside another notice. */
  readonly quietWithoutMatch: boolean;
}): SlashMenu => {
  const id = useId();
  const [closedAt, setClosedAt] = useState<string | undefined>(undefined);
  const [chosen, setChosen] = useState<ChosenRow>();
  if (closedAt !== undefined && closedAt !== draft) {
    setClosedAt(undefined);
  }
  const typed = commands.length === 0 || closedAt === draft ? undefined : typedName(draft);
  if (chosen !== undefined && chosen.typed !== typed) {
    setChosen(undefined);
  }
  const matched = typed === undefined ? { listed: [], byName: false } : matching(commands, typed);
  const { listed } = matched;
  if (typed === undefined || (quietWithoutMatch && listed.length === 0)) {
    return { menu: null, field: { "aria-autocomplete": "list" }, onKeyDown: () => false };
  }
  const active = chosenElseFirstNameMatch(chosen, typed, matched);
  const choose = (place: number) => setChosen({ typed, place });
  const pick = (command: SlashCommand) => onDraft(`${slashed(command.name)} `);
  const picked = active === undefined ? undefined : listed[active];
  const actionOf = (event: KeyboardEvent<HTMLTextAreaElement>): (() => void) | undefined => {
    if (event.nativeEvent.isComposing) {
      return undefined;
    }
    if (event.key === "Escape") {
      return () => setClosedAt(draft);
    }
    if (isMove(event.key) && listed.length > 0) {
      const to = movedTo(active, moves[event.key], listed.length);
      return () => choose(to);
    }
    return picksTheActiveRow(event) && picked !== undefined ? () => pick(picked) : undefined;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const action = actionOf(event);
    if (action === undefined) {
      return false;
    }
    event.preventDefault();
    action();
    return true;
  };
  return {
    menu: (
      <MenuRows
        id={id}
        listed={listed}
        active={active}
        typed={typed}
        onPick={pick}
        onPoint={matched.byName ? choose : undefined}
      />
    ),
    field: {
      ...(listed.length === 0 ? null : { "aria-controls": id }),
      ...(active === undefined ? null : { "aria-activedescendant": `${id}-${active}` }),
      "aria-autocomplete": "list",
    },
    onKeyDown,
  };
};
