/*
 * Applies db/schema.sql to the Neon database.
 *
 *   node --env-file=.env.local db/migrate.mjs
 *
 * Every statement in the schema is written to be safe to run twice (create ...
 * if not exists, drop trigger if exists), so this doubles as a drift check: run
 * it again and nothing should change.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";
import { splitStatements } from "./statements.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const url = process.env.DATABASE_URL;

if (!url) {
  console.error("DATABASE_URL is not set. Run with: node --env-file=.env.local db/migrate.mjs");
  process.exit(1);
}

const schema = await readFile(join(here, "schema.sql"), "utf8");
const statements = splitStatements(schema);
const sql = neon(url);

console.log(`Applying ${statements.length} statements to ${new URL(url).host}`);
for (const statement of statements) {
  const label = statement.split("\n")[0].slice(0, 72);
  try {
    await sql.query(statement);
    console.log(`  ok  ${label}`);
  } catch (error) {
    console.error(`  FAILED  ${label}`);
    console.error(`  ${error.message}`);
    process.exit(1);
  }
}

const tables = await sql`
  select table_name from information_schema.tables
  where table_schema = 'public' order by table_name
`;
console.log("Tables now:", tables.map((row) => row.table_name).join(", "));
