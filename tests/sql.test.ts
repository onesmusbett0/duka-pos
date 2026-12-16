import { describe, expect, it } from "vitest";
import { splitStatements } from "../db/statements.mjs";

/*
 * The migration sends one statement per query over Neon's HTTP driver, so the
 * splitter has to survive the awkward parts of a real schema: semicolons inside
 * strings, inside comments, and inside the dollar-quoted trigger body.
 */

describe("SQL statement splitter", () => {
  it("splits plain statements", () => {
    expect(splitStatements("create table a (x int);\ncreate table b (y int);")).toHaveLength(2);
  });

  it("ignores a semicolon inside a string", () => {
    const [one, two] = splitStatements("insert into t values ('a;b');\nselect 1;");
    expect(one).toBe("insert into t values ('a;b');");
    expect(two).toBe("select 1;");
  });

  it("ignores a semicolon inside a line comment", () => {
    const parts = splitStatements("-- drop everything; later\nselect 2;");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toContain("select 2");
  });

  it("ignores a semicolon inside a block comment", () => {
    expect(splitStatements("/* note; note */ select 3;")).toHaveLength(1);
  });

  it("keeps a dollar-quoted function body in one piece", () => {
    const sql = `create or replace function f() returns trigger as $$
      begin
        new.a := 1;
        return new;
      end;
    $$ language plpgsql;

    select 4;`;
    const parts = splitStatements(sql);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain("language plpgsql");
    expect(parts[0]).toContain("return new;");
    expect(parts[1]).toBe("select 4;");
  });

  it("handles a tagged dollar quote and doubled quotes", () => {
    const sql = "select $tag$ a; b $tag$; select 'it''s; fine';";
    const parts = splitStatements(sql);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe("select $tag$ a; b $tag$;");
    expect(parts[1]).toBe("select 'it''s; fine';");
  });

  it("reads the real schema file without losing a statement", async () => {
    const { readFile } = await import("node:fs/promises");
    const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
    const parts = splitStatements(schema);
    // Six tables, one sequence, six sequences worth of indexes, the trigger
    // function and the do block: enough that a silent drop would be obvious.
    expect(parts.length).toBeGreaterThan(20);
    expect(parts.some((s) => s.includes("create sequence"))).toBe(true);
    expect(parts.some((s) => s.includes("create table if not exists products"))).toBe(true);
    expect(parts.some((s) => s.includes("do $$"))).toBe(true);
    // Nothing may end up with two statements glued together.
    for (const part of parts.slice(0, -1)) {
      expect(part.trim().endsWith(";"), part.slice(0, 60)).toBe(true);
    }
  });
});
