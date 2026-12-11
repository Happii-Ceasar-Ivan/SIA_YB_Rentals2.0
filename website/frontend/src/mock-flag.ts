/**
 * Fail closed: a production build ships mocks only when the flag is exactly "true".
 * With the flag unset, mocks are on only outside production (dev server, tests).
 */
export function mocksOn(
  flag: string | undefined,
  nodeEnv: string | undefined,
): boolean {
  return flag === "true" || (flag === undefined && nodeEnv !== "production");
}
