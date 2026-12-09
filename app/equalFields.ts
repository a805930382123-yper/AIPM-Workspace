// Fields use immutable updates. Walk only changed branches, including edits reverted to the saved value.
export function equalFields(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a).filter((key) => Reflect.get(a, key) !== undefined);
  return (
    keys.length === Object.keys(b).filter((key) => Reflect.get(b, key) !== undefined).length &&
    keys.every((key) => Object.hasOwn(b, key) && equalFields(Reflect.get(a, key), Reflect.get(b, key)))
  );
}
