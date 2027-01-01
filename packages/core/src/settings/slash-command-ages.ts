import { Duration } from "effect";

// The three numbers are Orca's (#118, read in its code, not run).
const askedAgainAfter = Duration.toMillis(Duration.minutes(5));
const askedAgainAfterAFailure = Duration.toMillis(Duration.seconds(10));
const failuresThatWaitInFull = 3;

export type Asking = symbol;

interface Age {
  readonly askAgainAt: number;
  readonly failuresInARow: number;
  readonly underWay: Asking | undefined;
}

const neverLearned: Age = { askAgainAt: 0, failuresInARow: 0, underWay: undefined };

export class SlashCommandAges {
  private readonly ages = new Map<string, Age>();

  private of(folder: string): Age {
    return this.ages.get(folder) ?? neverLearned;
  }

  mayAsk(folder: string, now: number): boolean {
    const { askAgainAt, underWay } = this.of(folder);
    return underWay === undefined && now >= askAgainAt;
  }

  begin(folder: string): Asking {
    const underWay = Symbol(folder);
    this.ages.set(folder, { ...this.of(folder), underWay });
    return underWay;
  }

  /**
   * Whether the asking still counts: not once it is settled, nor once the Slash Commands were
   * learned another way or forgotten since it began, which makes its answer the older one.
   */
  counts(folder: string, asking: Asking): boolean {
    return this.of(folder).underWay === asking;
  }

  /** Settles the asking, which was answered, and says whether it still counted. */
  answered(folder: string, asking: Asking, now: number): boolean {
    const counted = this.counts(folder, asking);
    if (counted) {
      this.learned(folder, now);
    }
    return counted;
  }

  learned(folder: string, now: number): void {
    this.ages.set(folder, { ...neverLearned, askAgainAt: now + askedAgainAfter });
  }

  /** A failure never brings the next asking forward, as where a Turn told the Slash Commands. */
  failed(folder: string, now: number): void {
    const before = this.of(folder);
    const failuresInARow = before.failuresInARow + 1;
    const wait =
      failuresInARow < failuresThatWaitInFull ? askedAgainAfterAFailure : askedAgainAfter;
    this.ages.set(folder, {
      askAgainAt: Math.max(before.askAgainAt, now + wait),
      failuresInARow,
      underWay: undefined,
    });
  }

  forgetAll(): void {
    this.ages.clear();
  }
}
