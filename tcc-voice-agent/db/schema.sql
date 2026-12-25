-- ============================================================
--  TCC Voice Agent v2 — Postgres / Supabase schema (reference)
--
--  You do NOT need to run this file. The service creates these
--  objects itself on first start (src/db/postgres.js), in the
--  schema named by DB_SCHEMA (default "voice").
--
--  It is here so a DBA can read what will be created, and for
--  the optional reporting views at the bottom, which you may
--  run by hand if you want to point a BI tool at the data.
-- ============================================================

create schema if not exists voice;

-- One table of JSON documents. "coll" is the kind of record:
--   clients, client_secrets, agents, calls, usage, leads, suppression, consent,
--   campaigns, campaign_contacts, invoices, invoice_claims, site_leads, alerts, jobs,
--   audit, settings, dial_slots, demo_slots, minute_holds, dial_claims, followup_marks
--   bookings      one appointment in a client's diary (a cancelled one is kept, under an id of its own)
--   diary_blocks  one closed time in a client's diary, such as a holiday or a day off
-- Three of these are short-lived markers that let two requests at the same moment agree:
-- minute_holds (the minutes a call may use, set aside before it is dialled), dial_claims
-- (one dial per campaign contact and attempt) and followup_marks (a follow-up is marked once).
-- A new kind of record needs no change to this table: it is one more value of "coll"
-- (lower-case letters, digits and "_" only). New fields - such as the markers the
-- scheduler and the call webhooks keep on records that already exist - are just more
-- keys inside "data". The app never stores U+0000 or half a surrogate pair (jsonb cannot
-- hold them): they are dropped or replaced on the way in, in ids, keys and values alike.
-- Lists are ordered by the TEXT of one field in plain code-point order (collate "C"),
-- records without that field last.
-- The month-end run keeps its own notes as rows of "jobs": invoice-run:<month> (that month is
-- done), invoice-open:<month> (its run ended with invoices waiting or failed, so it is tried
-- again every hour) and invoice-wait-gstin:<day> (the team was told that day). A client put
-- back on trial after it had paid carries trialAgainAt, and trials for such trials that ended.
create table if not exists voice.docs (
  coll        text        not null,
  id          text        not null,
  data        jsonb       not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (coll, id)
);
create index if not exists docs_data_gin on voice.docs using gin (data jsonb_path_ops);
create index if not exists docs_coll_at  on voice.docs (coll, (data->>'at'));

-- Atomic counters (invoice numbers per financial year).
create table if not exists voice.counters (
  name   text   primary key,
  value  bigint not null default 0
);

-- Row-level security is ON with NO policies: on Supabase nothing here is readable through the
-- public (anon / authenticated) API. The service connects as the database owner.
alter table voice.docs     enable row level security;
alter table voice.counters enable row level security;

-- ============================================================
--  Optional reporting views (run by hand; safe to drop)
-- ============================================================

create or replace view voice.v_calls as
select
  data->>'clientId'                    as client_id,
  data->>'engine'                      as engine,
  data->>'callId'                      as call_id,
  data->>'agentKey'                    as assistant,
  data->>'direction'                   as direction,
  data->>'status'                      as status,
  data->>'outcome'                     as outcome,
  (data->>'seconds')::numeric          as seconds,
  (data->>'score')::numeric            as lead_score,
  data->>'sentiment'                   as sentiment,
  data->>'followUp'                    as follow_up,
  data->>'campaignId'                  as campaign_id,
  (data->>'at')::timestamptz           as placed_at,
  nullif(data->>'endedAt','')::timestamptz as ended_at
from voice.docs where coll = 'calls';

create or replace view voice.v_invoices as
select
  data->>'number'                      as invoice_number,
  data->>'clientId'                    as client_id,
  data->>'month'                       as month,
  data->>'status'                      as status,
  (data->>'minutes')::numeric          as minutes,
  (data->>'subtotal')::numeric         as taxable_value,
  (data->>'cgst')::numeric             as cgst,
  (data->>'sgst')::numeric             as sgst,
  (data->>'igst')::numeric             as igst,
  (data->>'total')::numeric            as total,
  nullif(data->>'issuedAt','')::timestamptz as issued_at,
  nullif(data->>'paidAt','')::timestamptz   as paid_at
from voice.docs where coll = 'invoices';

create or replace view voice.v_clients as
select
  id                                   as client_id,
  data->>'name'                        as name,
  data->>'vertical'                    as trade,
  data->>'tier'                        as plan,
  data->>'status'                      as status,
  data->>'engine'                      as engine,
  (data->>'createdAt')::timestamptz    as created_at
from voice.docs where coll = 'clients';
