import { randomInt } from "node:crypto";
import type { Policy } from "./_policy.ts";

export type RandomInt = (maxExclusive: number) => number;

export const secureRandomInt: RandomInt = (max) => randomInt(max);

function pick(pool: readonly string[], used: ReadonlySet<string>, noRepeat: boolean, rng: RandomInt): string {
  const from = noRepeat ? pool.filter((c) => !used.has(c)) : pool;
  return from[rng(from.length)];
}

function shuffle(items: string[], rng: RandomInt): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
}

export function generateOne(policy: Policy, rng: RandomInt): string {
  const chosen: string[] = [];
  const used = new Set<string>();
  const take = (pool: readonly string[]) => {
    const c = pick(pool, used, policy.noRepeat, rng);
    used.add(c);
    chosen.push(c);
  };

  for (const cls of policy.classes) {
    for (let i = 0; i < cls.min; i++) take(cls.pool);
  }
  if (policy.extraLetterSlot) take([...policy.letters]);
  while (chosen.length < policy.length) take(policy.union);

  shuffle(chosen, rng);

  if (policy.startWithLetter && !policy.letters.has(chosen[0])) {
    const letterAt = chosen.flatMap((c, i) => (policy.letters.has(c) ? [i] : []));
    const j = letterAt[rng(letterAt.length)];
    [chosen[0], chosen[j]] = [chosen[j], chosen[0]];
  }
  return chosen.join("");
}

export function generateMany(policy: Policy, rng: RandomInt = secureRandomInt): string[] {
  return Array.from({ length: policy.count }, () => generateOne(policy, rng));
}
