/**
 * A Session's title, its name: never a Session Item. A Session without a message has none;
 * its first message, cut short, gives it one.
 */

/** How many characters of the first message a title keeps before its ellipsis. */
const firstTitleLength = 50;

// A character as a reader sees one, such as an emoji made of several code points.
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * The title a first message gives its Session: the message with its whitespace collapsed, cut
 * to 50 characters with an ellipsis; null for a message of whitespace alone. A character is
 * one as a reader sees it, so that a cut never splits one.
 */
export const firstTitle = (message: string): string | null => {
  const collapsed = message.replaceAll(/\s+/gu, " ").trim();
  if (collapsed === "") {
    return null;
  }
  const segments = Array.from(characters.segment(collapsed), ({ segment }) => segment);
  return segments.length <= firstTitleLength
    ? collapsed
    : `${segments.slice(0, firstTitleLength).join("").trimEnd()}…`;
};
