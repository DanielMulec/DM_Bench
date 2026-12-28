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

// Names that begin with what was typed first, then names that contain it, then descriptions
// that contain it, a command's other names counting as names (#68).
const matchOf = (command: SlashCommand, typed: string): number | undefined => {
  const names = namesOf(command);
  if (names.some((name) => name.startsWith(typed))) {
    return 0;
  }
  if (names.some((name) => name.includes(typed))) {
    return 1;
  }
  return command.description.toLowerCase().includes(typed) ? 2 : undefined;
};

const matching = (
  commands: ReadonlyArray<SlashCommand>,
  typed: string,
): ReadonlyArray<SlashCommand> => {
  const lower = typed.toLowerCase();
  const ranked = commands.flatMap((command) => {
    const match = matchOf(command, lower);
    return match === undefined ? [] : [{ command, match }];
  });
  return ranked.toSorted((a, b) => a.match - b.match).map(({ command }) => command);
};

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
  readonly active: number;
  readonly typed: string;
  readonly onPick: (command: SlashCommand) => void;
  readonly onPoint: (place: number) => void;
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
          onPointerMove={() => onPoint(place)}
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
 * with `/` and its first word is still being typed. Typing narrows it; arrow up and down move
 * through it and wrap around; Enter, Tab or a click writes `/name ` in place of the word and
 * sends nothing; Escape closes it until the word changes. With no command matching it says so,
 * unless it is `quietWithoutMatch`, and Enter is the message box's again, which sends the
 * message as typed.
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
  const [pointed, setPointed] = useState({ typed: "", place: 0 });
  if (closedAt !== undefined && closedAt !== draft) {
    setClosedAt(undefined);
  }
  const typed = commands.length === 0 || closedAt === draft ? undefined : typedName(draft);
  const listed = typed === undefined ? [] : matching(commands, typed);
  if (typed === undefined || (quietWithoutMatch && listed.length === 0)) {
    return { menu: null, field: { "aria-autocomplete": "list" }, onKeyDown: () => false };
  }
  const active = pointed.typed === typed && pointed.place < listed.length ? pointed.place : 0;
  const point = (place: number) => setPointed({ typed, place });
  const pick = (command: SlashCommand) => onDraft(`${slashed(command.name)} `);
  const picked = listed[active];
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing) {
      return false;
    }
    const moves = { ArrowDown: 1, ArrowUp: -1 } as const;
    const taken =
      event.key === "Escape" ||
      (picked !== undefined &&
        (event.key in moves ||
          ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey)));
    if (!taken) {
      return false;
    }
    event.preventDefault();
    if (event.key === "Escape") {
      setClosedAt(draft);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      point((active + moves[event.key] + listed.length) % listed.length);
    } else if (picked !== undefined) {
      pick(picked);
    }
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
        onPoint={point}
      />
    ),
    field: {
      ...(picked === undefined
        ? null
        : { "aria-controls": id, "aria-activedescendant": `${id}-${active}` }),
      "aria-autocomplete": "list",
    },
    onKeyDown,
  };
};
