import type { QueryBuilder } from '../query.js';
import { TABLES } from '../schema.js';
import type { EventInput, EventRow } from '../types.js';

export function eventStatements(q: QueryBuilder) {
  return {
    insertEvent(event: EventInput) {
      return q.insert<EventRow>(TABLES.events, {
        user_id: event.userId ?? null,
        agent_session_id: event.agentSessionId ?? null,
        session_id: event.sessionId ?? null,
        event_type: event.eventType,
        outcome: event.outcome ?? 'ok',
        ip_hash: event.ipHash ?? null,
        user_agent: event.userAgent ?? null,
        detail: event.detail ?? {},
      });
    },
  };
}
