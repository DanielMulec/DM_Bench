import { describe, expect, it } from "vite-plus/test";

import { contentSecurityPolicy } from "./content-security-policy.ts";

const hostUrl = "ws://127.0.0.1:4100/connection";

// The policy as it stood before the Window stored and showed images (#69), word for word.
const before = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src ws://127.0.0.1:4100",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const directivesOf = (policy: string): ReadonlyMap<string, ReadonlyArray<string>> =>
  new Map(
    policy.split(";").map((directive) => {
      const [name = "", ...sources] = directive.trim().split(/\s+/u);
      return [name, sources] as const;
    }),
  );

const added = (now: ReadonlyArray<string>, was: ReadonlyArray<string>) =>
  now.filter((source) => !was.includes(source));

describe("the interface's content security policy", () => {
  it("lets the page make HTTP requests to its Host beside the connection, on the Host's port only", () => {
    const connect = directivesOf(contentSecurityPolicy(hostUrl)).get("connect-src");

    expect(connect).toEqual(["ws://127.0.0.1:4100", "http://127.0.0.1:4100"]);
  });

  it("lets the page show images from its own memory", () => {
    const images = directivesOf(contentSecurityPolicy(hostUrl)).get("img-src");

    expect(images).toEqual(["'self'", "data:", "blob:"]);
  });

  it("changes in those two places and loosens nothing else", () => {
    const now = directivesOf(contentSecurityPolicy(hostUrl));
    const was = directivesOf(before);

    expect([...now.keys()]).toEqual([...was.keys()]);
    const changes = [...now].flatMap(([name, sources]) => {
      const earlier = was.get(name) ?? [];
      const gained = added(sources, earlier);
      const lost = added(earlier, sources);
      return gained.length === 0 && lost.length === 0 ? [] : [{ name, gained, lost }];
    });
    expect(changes).toEqual([
      { name: "img-src", gained: ["blob:"], lost: [] },
      { name: "connect-src", gained: ["http://127.0.0.1:4100"], lost: [] },
    ]);
  });

  it("names the Host of a secure connection under HTTPS", () => {
    const connect = directivesOf(contentSecurityPolicy("wss://127.0.0.1:4100/connection")).get(
      "connect-src",
    );

    expect(connect).toEqual(["wss://127.0.0.1:4100", "https://127.0.0.1:4100"]);
  });
});
