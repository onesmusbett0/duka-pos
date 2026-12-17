/*
 * Is this deployment wired up?
 *
 * Answers three questions without ever printing a secret: is the database
 * reachable, are the tables there, and are the environment values the app needs
 * present. Meant for a browser check after deploying, and for the client to
 * notice a misconfigured server before it tries to sync a day of sales - or to
 * offer online M-Pesa only when the shop has somewhere to charge it.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { db } from "../server/db.js";
import { fail, send } from "../server/http.js";
import { paystackConfigured, paystackMode } from "../server/paystack.js";

export default async function handler(_req: IncomingMessage, res: ServerResponse) {
  try {
    const sql = db();
    const rows = (await sql`
      select table_name from information_schema.tables
      where table_schema = 'public' order by table_name
    `) as { table_name: string }[];

    const tables = rows.map((row) => row.table_name).filter((name) => name !== "sync_seq");
    const expected = ["devices", "expenses", "products", "sale_items", "sales", "settings", "stock_movements"];

    send(res, 200, {
      ok: expected.every((name) => tables.includes(name)),
      database: "connected",
      tables,
      missing: expected.filter((name) => !tables.includes(name)),
      // Booleans only: a health check must not echo credentials. The payment
      // mode is not a secret - it only says whether charges are test or live.
      env: {
        databaseUrl: Boolean(process.env.DATABASE_URL),
        setupCode: Boolean(process.env.SHOP_SETUP_CODE),
        blobToken: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
        paystack: paystackConfigured(),
        paystackMode: paystackMode(),
      },
    });
  } catch (error) {
    fail(res, error);
  }
}
