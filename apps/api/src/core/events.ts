// In-process event bus. Modules talk to each other only through events,
// never by importing each other's code. If a listener fails, the error is
// logged and contained: it can't break the module that raised the event.
export type S1Event =
  | { type: 'pipeline.status_changed'; userId: string; recordId: string; contactId: string; from: { grp: string; status: string } | null; to: { grp: string; status: string } }
  | { type: 'contacts.created'; userId: string; contactId: string };

type Handler<E extends S1Event['type']> = (e: Extract<S1Event, { type: E }>) => Promise<void> | void;

const handlers = new Map<string, Handler<any>[]>();

export function on<E extends S1Event['type']>(type: E, h: Handler<E>) {
  handlers.set(type, [...(handlers.get(type) ?? []), h]);
}

export async function emit(e: S1Event, log: { error: (o: unknown, m: string) => void } = console) {
  for (const h of handlers.get(e.type) ?? []) {
    try {
      await h(e);
    } catch (err) {
      log.error({ err, event: e.type }, 'event handler failed (contained)');
    }
  }
}
