import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { dataDir, env, isProduction, serverRoot } from "../env";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
type Handle = { db: Db; migrate: () => Promise<void>; close: () => Promise<void> };

const migrationsFolder = join(serverRoot, "drizzle");

/** Embedded Postgres. Pass no folder for a throwaway in-memory database. */
export function openEmbedded(folder?: string): Handle {
  if (folder) mkdirSync(folder, { recursive: true });
  const client = new PGlite({ dataDir: folder, extensions: { vector } });
  const db = drizzlePglite({ client, schema });
  return {
    db: db as unknown as Db,
    migrate: () => migratePglite(db, { migrationsFolder }),
    close: () => client.close(),
  };
}

function openServer(url: string): Handle {
  const client = postgres(url, { max: 10 });
  const db = drizzlePostgres({ client, schema });
  return {
    db: db as unknown as Db,
    migrate: () => migratePostgres(db, { migrationsFolder }),
    close: () => client.end(),
  };
}

let current: Handle | undefined;

export function database(): Handle {
  if (!current) {
    const url = env().DATABASE_URL;
    if (!url && isProduction) throw new Error("Set DATABASE_URL before running in production.");
    current = url ? openServer(url) : openEmbedded(join(dataDir, "postgres"));
  }
  return current;
}

/** Lets tests run the whole app against a throwaway database. */
export const useDatabase = (handle: Handle) => {
  current = handle;
};
export const getDb = () => database().db;
export const usesEmbeddedDatabase = () => !env().DATABASE_URL;
