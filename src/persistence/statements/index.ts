import { createQueryBuilder, type Queryable } from '../query.js';
import { agentStatements } from './agents.js';
import { eventStatements } from './events.js';
import { managedMcpStatements } from './managedMcp.js';
import { oauthStatements } from './oauth.js';
import { peopleStatements } from './people.js';
import { sessionStatements } from './sessions.js';
import { userStatements } from './users.js';

/**
 * All Nova queries, bound to one connection. Store builds one for the pool and
 * one per transaction; statement definitions never receive `db` themselves.
 */
export function createStatements(db: Queryable) {
  const q = createQueryBuilder(db);
  return {
    ...userStatements(q),
    ...peopleStatements(q),
    ...sessionStatements(q),
    ...agentStatements(q),
    ...oauthStatements(q),
    ...eventStatements(q),
    ...managedMcpStatements(q),
  };
}

export type Statements = ReturnType<typeof createStatements>;
