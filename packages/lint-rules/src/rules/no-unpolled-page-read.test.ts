import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import { noUnpolledPageRead } from "./no-unpolled-page-read.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const readsOnce = /reads the page once/u;

new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } }).run(
  "no-unpolled-page-read",
  noUnpolledPageRead,
  {
    valid: [
      {
        name: "expect.element on the locator itself",
        code: "await expect.element(alert).not.toBeInTheDocument();",
      },
      {
        name: "expect.poll around a read",
        code: "await expect.poll(() => alert.query()).toBeNull();",
      },
      {
        name: "a plain expect inside the function that expect.poll calls again",
        code: "await expect.poll(() => { expect(rows.all()).toHaveLength(2); return true; }).toBe(true);",
      },
      {
        name: 'a plain expect inside the function that expect["poll"] calls again',
        code: 'await expect["poll"](() => { expect(rows.all()).toHaveLength(2); return true; }).toBe(true);',
      },
      { name: "a member named by a variable", code: "expect(alert[query]()).toBeNull();" },
      { name: "a read outside every expect", code: "row.element().focus();" },
      {
        name: "a plain expect on what is no page read",
        code: "expect(items()).toHaveLength(2);",
      },
      {
        name: "Promise.all, which takes arguments",
        code: "expect(await Promise.all([first, second])).toEqual([1, 2]);",
      },
      {
        name: "a function of the same name on no object",
        code: "expect(all()).toEqual([]);",
      },
    ],
    invalid: [
      {
        name: "query",
        code: 'expect(window.getByRole("alert").query()).toBeNull();',
        errors: [readsOnce],
      },
      {
        name: "element, under not",
        code: 'expect(card.element().textContent).not.toContain("Steps");',
        errors: [readsOnce],
      },
      { name: "elements", code: "expect(rows.elements().length).toBe(2);", errors: [readsOnce] },
      {
        name: "query in brackets",
        code: 'expect(alert["query"]()).toBeNull();',
        errors: [readsOnce],
      },
      {
        name: "a plain expect in the options of expect.poll, which are read once",
        code: "await expect.poll(() => true, { message: String(expect(alert.query()).toBeNull()) }).toBe(true);",
        errors: [readsOnce],
      },
      { name: "all", code: "expect(rows.all()).toHaveLength(2);", errors: [readsOnce] },
      {
        name: "a read behind an optional chain",
        code: 'expect(alert.query()?.textContent).toBe("Gone");',
        errors: [readsOnce],
      },
      {
        name: "a read inside a function handed to another call",
        code: "expect(rows.map((row) => row.element().id)).toEqual([]);",
        errors: [readsOnce],
      },
      {
        name: "a plain expect inside a function that nothing calls again",
        code: "await passTheWait(() => expect(alert.query()).toBeNull());",
        errors: [readsOnce],
      },
      {
        name: "two reads in one expect, reported once",
        code: "expect([first.query(), second.query()]).toEqual([null, null]);",
        errors: [readsOnce],
      },
    ],
  },
);
