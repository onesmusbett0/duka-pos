/*
 * Is this deployment wired up?
 *
 * Answers three questions without ever printing a secret: is the database
 * reachable, are the tables there, and are the environment values the app needs
 * present. Meant for a browser check after deploying, and for the client to
 * notice a misconfigured server before it tries to sync a day of sales - or to
 * offer online M-Pesa only when the shop has somewhere to charge it.
 *
 * For Safaricom Daraja the keys live in the database (sealed), not in the
 * environment, so this reports whether a complete usable set is saved and in
 * which mode. It never reports the keys themselves.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { db } from "../server/db.js";
import { darajaStatus } from "../server/daraja.js";
import { fail, send } from "../server/http.js";

export default async function handler(_req: IncomingMessage, res: ServerResponse) {
  try {
    const sql = db();
    const rows = (await sql`
      select table_name from information_schema.tables
      where table_schema = 'public' order by table_name
    `) as { table_name: string }[];

    const tables = rows.map((row) => row.table_name).filter((name) => name !== "sync_seq");
    const deviceColumns = (await sql`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'devices'
    `) as { column_name: string }[];
    const expected = [
      "devices", "expenses", "mpesa_charges", "payment_credentials",
      "products", "sale_items", "sales", "settings", "stock_movements",
    ];
    const missing = expected.filter((name) => !tables.includes(name));
    if (!deviceColumns.some((column) => column.column_name === "receipt_code")) {
      missing.push("devices.receipt_code");
    }
    const daraja = await darajaStatus();

    send(res, 200, {
      ok: missing.length === 0,
      database: "connected",
      tables,
      missing,
      // Booleans only: a health check must not echo credentials. The payment
      // mode is not a secret - it only says whether charges are test or live.
      env: {
        databaseUrl: Boolean(process.env.DATABASE_URL),
        setupCode: Boolean(process.env.SHOP_SETUP_CODE),
        blobToken: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
        daraja: daraja.configured,
        darajaMode: daraja.configured ? (daraja.environment === "live" ? "live" : "test") : null,
        darajaCredentialsKey: daraja.credentialsKey,
      },
    });
  } catch (error) {
    fail(res, error);
  }
}
