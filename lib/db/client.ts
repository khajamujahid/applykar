import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";
import { e2ePreview } from "@/lib/e2e";

type Database = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { applykarPool?: Pool };

export function getPool(): Pool {
  // e2e previews run against a throwaway Neon branch, never the production database.
  const connectionString = (e2ePreview() && process.env.E2E_DATABASE_URL) || process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  if (!globalForDb.applykarPool) {
    if (process.env.DB_WS === "1") {
      // Local dev on networks where Postgres TCP is blocked: Neon's pg-compatible Pool over WebSockets (443).
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const neon = require("@neondatabase/serverless") as typeof import("@neondatabase/serverless");
      neon.neonConfig.webSocketConstructor = WebSocket;
      globalForDb.applykarPool = new neon.Pool({ connectionString, max: 5 }) as unknown as Pool;
    } else {
      // Neon computes suspend when idle; the first connect after that can take several seconds. Give up on a dead
      // connect after 20s instead of hanging, and retry transient connect errors (see withWakeRetry).
      globalForDb.applykarPool = new Pool({ connectionString, max: 5, connectionTimeoutMillis: 20_000, keepAlive: true });
    }
    withWakeRetry(globalForDb.applykarPool);
    // An idle client dropped by Neon (compute suspend) must not crash the process.
    globalForDb.applykarPool.on("error", () => undefined);
  }
  return globalForDb.applykarPool;
}

const TRANSIENT = /timeout exceeded when trying to connect|Connection terminated|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|terminating connection due to administrator command|Couldn't connect to compute node|compute is starting|endpoint is disabled/i;

/** Retry a query up to twice when the failure is the connection (compute waking), never on SQL errors. */
function withWakeRetry(pool: Pool): void {
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  (pool as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
    if (typeof args[args.length - 1] === "function") return query(...args);
    return (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await query(...args);
        } catch (error) {
          if (attempt >= 2 || !TRANSIENT.test(String((error as Error)?.message ?? error))) throw error;
          await new Promise((r) => setTimeout(r, 1_500 * (attempt + 1)));
        }
      }
    })();
  };
}

export function getDb(): Database {
  return drizzle(getPool(), { schema });
}

export async function closeDb(): Promise<void> {
  if (globalForDb.applykarPool) {
    await globalForDb.applykarPool.end();
    globalForDb.applykarPool = undefined;
  }
}
