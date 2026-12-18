-- Duka POS: the shop's shared store, on Neon Postgres.
--
-- The till keeps selling offline, so this database is the meeting point between
-- devices rather than the thing the screens read from. Every synced table
-- therefore carries four bookkeeping columns:
--
--   server_seq bigint      handed out by one shared sequence (below). A device
--                          pulls "everything with server_seq greater than the
--                          cursor I stored last time", which cannot miss a row
--                          the way comparing timestamps can.
--   client_at  timestamptz when the device made the change. Last write wins on
--                          this value, not on the server's clock, so a till with
--                          a skewed clock cannot quietly overwrite newer work.
--   device_id  text        which till made the change, so a conflict can be
--                          explained to the shop instead of guessed at.
--   deleted    boolean     a tombstone. A deleted row must travel to the other
--                          tills, and a row that simply never arrived looks
--                          exactly the same otherwise.
--
-- Pushing is an upsert that refuses to overwrite a row whose client_at is newer.
-- Pulling is one query per table, ordered by server_seq.

create sequence if not exists sync_seq;
create sequence if not exists till_receipt_code_seq;

-- Every till authenticates with its own token, so one lost phone can be revoked
-- without re-pairing the shop. Only the hash is stored.
create table if not exists devices (
  id            text primary key,
  name          text not null default 'Till',
  token_hash    text not null,
  receipt_code  bigint not null default nextval('till_receipt_code_seq'),
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz
);
alter table devices add column if not exists receipt_code bigint;
update devices set receipt_code = nextval('till_receipt_code_seq') where receipt_code is null;
alter table devices alter column receipt_code set default nextval('till_receipt_code_seq');
alter table devices alter column receipt_code set not null;
create unique index if not exists devices_receipt_code_idx on devices (receipt_code);

create table if not exists products (
  id          text primary key,
  name        text not null,
  price       numeric(12,2) not null default 0,
  cost        numeric(12,2) not null default 0,
  stock       numeric(12,3) not null default 0,
  low_at      numeric(12,3) not null default 0,
  barcode     text not null default '',
  category    text not null default 'Pantry',
  vat         boolean not null default true,
  expiry      text,
  -- Seed photography is a cell in a sheet shipped with the app; uploaded photos
  -- live in Vercel Blob and only their immutable URL and hash travel here.
  image_sheet text,
  image_index integer,
  photo_url   text,
  photo_hash  text,
  sort        integer not null default 0,
  server_seq  bigint not null default nextval('sync_seq'),
  client_at   timestamptz not null default now(),
  device_id   text,
  deleted     boolean not null default false
);
create index if not exists products_barcode_idx on products (barcode);
create index if not exists products_seq_idx on products (server_seq);

create table if not exists sales (
  id            text primary key,
  receipt_no    text not null,
  created_at    timestamptz not null,
  subtotal      numeric(12,2) not null default 0,
  discount      numeric(12,2) not null default 0,
  vat_included  numeric(12,2) not null default 0,
  total         numeric(12,2) not null default 0,
  payment       text not null,
  cash_part     numeric(12,2),
  mpesa_part    numeric(12,2),
  received      numeric(12,2),
  change_given  numeric(12,2),
  mpesa_code    text,
  phone         text,
  server_seq    bigint not null default nextval('sync_seq'),
  client_at     timestamptz not null default now(),
  device_id     text,
  deleted       boolean not null default false
);
create index if not exists sales_created_idx on sales (created_at desc);
create index if not exists sales_receipt_idx on sales (receipt_no);
create index if not exists sales_seq_idx on sales (server_seq);

-- Added after the first release. The online M-Pesa reference behind a sale (a
-- Daraja AccountReference starting with DK), so a sale can be found later even
-- though the phone shows a different M-Pesa code. Null whenever the shop was
-- not paid online.
alter table sales add column if not exists mpesa_ref text;

create table if not exists sale_items (
  id          text primary key,
  sale_id     text not null references sales (id),
  product_id  text not null,
  name        text not null,
  price       numeric(12,2) not null default 0,
  cost        numeric(12,2) not null default 0,
  qty         numeric(12,3) not null default 0,
  vat         boolean not null default true,
  server_seq  bigint not null default nextval('sync_seq'),
  client_at   timestamptz not null default now(),
  device_id   text,
  deleted     boolean not null default false
);
create index if not exists sale_items_sale_idx on sale_items (sale_id);
create index if not exists sale_items_seq_idx on sale_items (server_seq);

-- Stock changes are kept as movements, not just a number, so two tills selling
-- the same last packet can be reconciled instead of one write winning silently.
create table if not exists stock_movements (
  id          text primary key,
  product_id  text not null,
  created_at  timestamptz not null,
  change_qty  numeric(12,3) not null default 0,
  reason      text not null,
  server_seq  bigint not null default nextval('sync_seq'),
  client_at   timestamptz not null default now(),
  device_id   text,
  deleted     boolean not null default false
);
create index if not exists stock_movements_product_idx on stock_movements (product_id, created_at desc);
create index if not exists stock_movements_seq_idx on stock_movements (server_seq);

create table if not exists expenses (
  id          text primary key,
  created_at  timestamptz not null,
  label       text not null,
  amount      numeric(12,2) not null default 0,
  server_seq  bigint not null default nextval('sync_seq'),
  client_at   timestamptz not null default now(),
  device_id   text,
  deleted     boolean not null default false
);
create index if not exists expenses_created_idx on expenses (created_at desc);
create index if not exists expenses_seq_idx on expenses (server_seq);

-- Settings is one row ('shop') holding the shop-wide fields as JSON: name,
-- location, phone, KRA PIN, VAT toggle, receipt message, paper width. The
-- passcode hash stays on the till and is stripped before upload, so a stolen
-- database dump cannot be attacked offline for a four digit till code.
create table if not exists settings (
  id          text primary key,
  data        jsonb not null default '{}'::jsonb,
  server_seq  bigint not null default nextval('sync_seq'),
  client_at   timestamptz not null default now(),
  device_id   text,
  deleted     boolean not null default false
);
create index if not exists settings_seq_idx on settings (server_seq);

-- Safaricom Daraja keys the shop types in at onboarding or later in Settings.
-- This table is deliberately not part of the sync tables: keys are sent once
-- from the browser to the server, sealed with AES-256-GCM in server/secrets.ts,
-- and only the server ever opens them. They never reach IndexedDB, a backup
-- file, another till, or the health check.
create table if not exists payment_credentials (
  id              text primary key,
  provider        text not null default 'daraja',
  environment     text not null default 'sandbox',
  shortcode       text not null default '',
  till_number     text not null default '',
  consumer_key    text not null default '',
  consumer_secret text not null default '',
  passkey         text not null default '',
  updated_at      timestamptz not null default now(),
  updated_by      text
);

-- Every online M-Pesa attempt started through Safaricom Daraja. The row is
-- written before the STK prompt goes out, so both Safaricom's callback and the
-- till's status checks always have something to match against.
create table if not exists mpesa_charges (
  reference           text primary key,
  provider            text not null default 'daraja',
  environment         text not null default 'sandbox',
  shortcode           text not null default '',
  till_number         text not null default '',
  phone               text not null default '',
  amount              numeric(12,2) not null default 0,
  amount_paid         numeric(12,2),
  status              text not null default 'pending',
  merchant_request_id text,
  checkout_request_id text,
  request_timestamp   text,
  result_code         text,
  result_desc         text,
  mpesa_code          text,
  device_id           text,
  callback_payload    jsonb,
  callback_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists mpesa_charges_checkout_idx on mpesa_charges (checkout_request_id);
create index if not exists mpesa_charges_created_idx on mpesa_charges (created_at desc);

-- Added when live Buy Goods shops needed the separate Till number (PartyB)
-- from their Store / Head Office shortcode (BusinessShortCode).
alter table payment_credentials add column if not exists till_number text not null default '';
alter table mpesa_charges add column if not exists till_number text not null default '';

-- Every write takes the next number, so a pull cursor of "what I have seen" is
-- never ambiguous, whatever order two tills happen to commit in.
create or replace function touch_sync_seq() returns trigger as $$
begin
  new.server_seq := nextval('sync_seq');
  if tg_op = 'INSERT' then
    new.client_at := coalesce(new.client_at, now());
  end if;
  return new;
end;
$$ language plpgsql;

do $$
declare
  t text;
begin
  foreach t in array array['products', 'sales', 'sale_items', 'stock_movements', 'expenses', 'settings'] loop
    execute format('drop trigger if exists %I_seq on %I', t, t);
    execute format(
      'create trigger %I_seq before insert or update on %I for each row execute function touch_sync_seq()',
      t, t
    );
  end loop;
end $$;

-- A pull returns every row changed after the cursor, tombstones included.
-- Example: the products leg of one pull.
--   select * from products where server_seq > $1 order by server_seq limit 500;
