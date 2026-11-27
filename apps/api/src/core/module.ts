import type { FastifyInstance } from 'fastify';

// Every module describes itself with a manifest and plugs into the core.
// Modules never import each other; they share data through events and ids.
export type S1Module = {
  name: string;
  schema: string;          // its own Postgres schema
  dbUrl: string;           // its own database login
  sensitive?: string[];    // fields that are encrypted or audited on read
  register: (app: FastifyInstance) => Promise<void>;
};
