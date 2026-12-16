/*
 * The one place a database connection is created.
 *
 * Vercel's Neon integration writes DATABASE_URL into the project's environment,
 * so nothing here holds a credential of its own. The HTTP driver is used because
 * it needs no connection pool to keep alive between invocations: each query is
 * an ordinary HTTPS request, which suits short-lived serverless functions.
 */
import { neon } from "@neondatabase/serverless";

export type Sql = ReturnType<typeof neon>;

let cached: Sql | null = null;

export function db(): Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set on this deployment");
  // One client per warm instance: the driver is stateless, so reuse is free.
  cached ??= neon(url);
  return cached;
}
