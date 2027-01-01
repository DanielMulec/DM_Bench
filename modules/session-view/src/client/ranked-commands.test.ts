import { SlashCommand } from "@dm-bench/core/shapes";
import { describe, expect, it } from "vite-plus/test";

import { rankedCommands } from "./ranked-commands.ts";

const command = (
  name: string,
  {
    description = "",
    otherNames = [],
  }: { readonly description?: string; readonly otherNames?: ReadonlyArray<string> } = {},
) => new SlashCommand({ name, description, argumentHint: "", otherNames, origin: "harness" });

const ranking = (
  commands: ReadonlyArray<SlashCommand>,
  typed: string,
  { besideHeldBack = false }: { readonly besideHeldBack?: boolean } = {},
) => {
  const { byName, listed } = rankedCommands(commands, typed, { besideHeldBack });
  return { byName, names: listed.map(({ name }) => name) };
};

const namesFor = (commands: ReadonlyArray<SlashCommand>, typed: string) =>
  ranking(commands, typed).names;

describe("the ranking of Slash Commands", () => {
  it("puts the name that was typed first, then names that begin with it, contain it and hold its letters in order, and last descriptions that contain it", () => {
    const commands = [
      command("tidy", { description: "Before a review" }),
      command("re-view"),
      command("ultrareview"),
      command("review-all"),
      command("review"),
      command("weiver", { description: "Nothing of it" }),
    ];

    expect(namesFor(commands, "review")).toEqual([
      "review",
      "review-all",
      "ultrareview",
      "re-view",
      "tidy",
    ]);
  });

  it("finds a name by its letters in order, each letter taken once, and not by letters out of order", () => {
    const commands = [command("review"), command("wrv"), command("rv")];

    expect(namesFor(commands, "rvw")).toEqual(["review"]);
    expect(namesFor(commands, "rvv")).toEqual([]);
  });

  it("puts another name half a rank behind a command's own name in each rank, and before the next rank", () => {
    const commands = [
      command("g", { description: "To set something" }),
      command("f", { otherNames: ["s-e-t"] }),
      command("s-et"),
      command("e", { otherNames: ["unset"] }),
      command("reset"),
      command("d", { otherNames: ["settings"] }),
      command("setup"),
      command("c", { otherNames: ["other", "set"] }),
      command("set"),
    ];

    expect(namesFor(commands, "set")).toEqual([
      "set",
      "c",
      "setup",
      "d",
      "reset",
      "e",
      "s-et",
      "f",
      "g",
    ]);
  });

  it("takes the best of a command's own and other names", () => {
    const commands = [
      command("settle"),
      command("my-setup", { otherNames: ["set"] }),
      command("setup", { otherNames: ["unset"] }),
    ];

    expect(namesFor(commands, "set")).toEqual(["my-setup", "settle", "setup"]);
  });

  it("ignores case in what was typed, in names, in other names and in descriptions", () => {
    const commands = [
      command("a", { description: "The DEPLOY step" }),
      command("b", { otherNames: ["Deploy"] }),
      command("DePloy"),
    ];

    expect(namesFor(commands, "dEPLOY")).toEqual(["DePloy", "b", "a"]);
  });

  it("finds an accented name however its accents are stored or typed, another name too", () => {
    const stored = "Re\u0301sume\u0301";
    const typed = "r\u00e9sum\u00e9";
    const commands = [
      command(`${stored}-all`),
      command("other", { otherNames: [stored] }),
      command(stored),
    ];
    const ranked = [stored, "other", `${stored}-all`];

    expect(namesFor(commands, typed)).toEqual(ranked);
    expect(namesFor(commands, "re\u0301sume\u0301")).toEqual(ranked);
    expect(namesFor([command(typed)], "re\u0301sume\u0301")).toEqual([typed]);
    expect(namesFor([command(stored)], "r\u00e9m")).toEqual([stored]);
  });

  it("ranks a name that matches as it is stored by that match, also where its composed form would match better", () => {
    const commands = [command("e\u0301-\u00e9"), command("\u00e9-other")];

    expect(namesFor(commands, "\u00e9")).toEqual(["\u00e9-other", "e\u0301-\u00e9"]);
  });

  it("finds a decomposed name by its letters without the accent", () => {
    expect(namesFor([command("Cafe\u0301")], "cafe")).toEqual(["Cafe\u0301"]);
  });

  it("finds a letter that is one character with its accent only in lower case", () => {
    expect(namesFor([command("J\u030cam")], "\u01f0am")).toEqual(["J\u030cam"]);
  });

  it("keeps the Harness's order within a rank, and the whole list in it while nothing is typed", () => {
    const commands = [
      command("usage", { otherNames: ["cost"] }),
      command("context", { otherNames: ["about"] }),
      command("compact"),
      command("color"),
      command("init"),
    ];

    expect(namesFor(commands, "co")).toEqual(["context", "compact", "color", "usage"]);
    expect(ranking(commands, "")).toEqual({
      byName: true,
      names: ["usage", "context", "compact", "color", "init"],
    });
    expect(ranking([command("init"), command("")], "")).toEqual({
      byName: true,
      names: ["init", ""],
    });
    expect(ranking([], "")).toEqual({ byName: false, names: [] });
  });

  it("tells a match by name, also by another name's letters in order, from one by descriptions alone", () => {
    const described = command("tidy", { description: "Before a review" });
    const loosely = command("check", { otherNames: ["re-view"] });

    expect(ranking([described], "review")).toEqual({ byName: false, names: ["tidy"] });
    expect(ranking([described, loosely], "review")).toEqual({
      byName: true,
      names: ["check", "tidy"],
    });
    expect(ranking([described], "zzz")).toEqual({ byName: false, names: [] });
  });

  it("lists beside a held-back command only names that contain it", () => {
    const loosely = command("cloud-search");
    const described = command("tidy", { description: "Until all is clear" });
    const containing = [command("wipe", { otherNames: ["all-clear"] }), command("clearly")];

    expect(ranking([loosely, described, ...containing], "clear", { besideHeldBack: true })).toEqual(
      { byName: true, names: ["clearly", "wipe"] },
    );
    expect(ranking([loosely, described], "clear", { besideHeldBack: true })).toEqual({
      byName: false,
      names: [],
    });
  });
});
