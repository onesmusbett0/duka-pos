/*
 * Splits a .sql file into statements.
 *
 * The migration runs each statement as its own query over Neon's HTTP driver,
 * so the split has to be correct rather than clever: a semicolon inside a string,
 * a quoted identifier, a comment or a dollar-quoted block (the trigger function
 * in db/schema.sql) must not end a statement.
 */

/** Removes leading comments and whitespace, returning the first real line. */
function isEmpty(statement) {
  return statement.replace(/--[^\n]*\n/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim() === "";
}

export function splitStatements(input) {
  const statements = [];
  let current = "";
  let i = 0;

  while (i < input.length) {
    const char = input[i];
    const two = input.slice(i, i + 2);

    if (two === "--") {
      const end = input.indexOf("\n", i);
      current += input.slice(i, end === -1 ? input.length : end);
      i = end === -1 ? input.length : end;
      continue;
    }

    if (two === "/*") {
      const end = input.indexOf("*/", i + 2);
      current += input.slice(i, end === -1 ? input.length : end + 2);
      i = end === -1 ? input.length : end + 2;
      continue;
    }

    if (char === "'" || char === '"') {
      // A run of the same quote inside a string is an escaped quote ('' and ""),
      // so skip the whole run rather than stopping at the first one.
      const start = i;
      i += 1;
      while (i < input.length) {
        if (input[i] === char) {
          if (input[i + 1] === char) { i += 2; continue; }
          i += 1;
          break;
        }
        if (input[i] === "\\" && char === "'") { i += 2; continue; }
        i += 1;
      }
      current += input.slice(start, i);
      continue;
    }

    if (char === "$") {
      // Dollar quoting: $$ ... $$ or $tag$ ... $tag$ (used by the trigger body).
      const tag = /^\$[A-Za-z_]*\$/.exec(input.slice(i))?.[0];
      if (tag) {
        const end = input.indexOf(tag, i + tag.length);
        const stop = end === -1 ? input.length : end + tag.length;
        current += input.slice(i, stop);
        i = stop;
        continue;
      }
    }

    if (char === ";") {
      if (!isEmpty(current)) statements.push(current.trim());
      current = "";
      i += 1;
      continue;
    }

    current += char;
    i += 1;
  }

  if (!isEmpty(current)) statements.push(current.trim());
  return statements.map((statement) => `${statement};`);
}
