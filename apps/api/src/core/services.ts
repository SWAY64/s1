// Tiny service registry. A module publishes a named lookup (for example
// "contacts.names"); another module calls it by name. No imports between
// modules, and if the provider fails, the caller gets an empty result
// instead of crashing.
type Fn = (userId: string, arg: any) => Promise<any>;
const registry = new Map<string, Fn>();

export function provide(name: string, fn: Fn) { registry.set(name, fn); }

export async function call<T>(name: string, userId: string, arg: unknown, fallback: T): Promise<T> {
  const fn = registry.get(name);
  if (!fn) return fallback;
  try { return (await fn(userId, arg)) as T; } catch (err) {
    console.error(`[services] ${name} failed (contained)`, err);
    return fallback;
  }
}
