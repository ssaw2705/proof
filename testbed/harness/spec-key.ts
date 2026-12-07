import type { Spec } from "./run.js";

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}

export const specKey = (s: Spec) => canonicalJson([s.scenario, s.config, s.profile, s.seed, s.tag ?? "", s.params ?? {}, s.env ?? {}]);
