export type HomeIdentity = {
  handle: string;
  username: string;
  ensName: string;
};

const normalizeHandle = (value: string | null | undefined): string =>
  String(value || "")
    .trim()
    .toLowerCase();

export function applyVerifiedHomeHandle(
  current: HomeIdentity | null,
  value: string | null | undefined,
  ensParentDomain: string,
): HomeIdentity | null {
  const handle = normalizeHandle(value);
  if (!handle) return current;
  return {
    handle,
    // Shown as it is typed to pay: lowercase everywhere (#2051, replaces the
    // capitalized greeting of #1066).
    username: handle,
    ensName: `${handle}.${ensParentDomain}`,
  };
}
