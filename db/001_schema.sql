-- Präpo Trío: anonymous game events.
-- The API never touches the tables. It only calls the functions below.
create schema app;

-- Where a player came from. counts = true: used for the main metric.
create table app.sources (
  source text primary key,
  counts boolean not null
);
insert into app.sources (source, counts) values
  ('curso', true),     -- people learning German for B1 or B2
  ('directo', false),  -- link without a channel
  ('amigos', false),
  ('hhl', false),
  ('kev', false);

create table app.players (
  player_id  uuid primary key,          -- random code created in the browser
  source     text not null references app.sources,
  first_seen timestamptz not null default now()
);

create table app.events (
  event_id     uuid primary key,        -- a resent batch cannot create duplicates
  player_id    uuid not null references app.players on delete cascade,
  visit_id     uuid,
  session_id   text,                    -- one round of the game
  type         text not null check (type in ('visit', 'study_start', 'study_end', 'session_start', 'answer', 'session_end', 'page_hidden')),
  client_ts    timestamptz not null,    -- clock of the player's device
  server_ts    timestamptz not null default now(),
  topic        text,
  level        smallint,
  deck         text,
  lang         text,
  verb_key     text,
  game_version text,
  imported     boolean not null default false,
  detail       jsonb not null default '{}'
);
create index events_player_ts on app.events (player_id, client_ts);
create index events_server_ts on app.events (server_ts);

create table app.consent_counts (
  day    date not null,
  source text not null references app.sources,
  yes    integer not null default 0,
  no     integer not null default 0,
  primary key (day, source)
);

create function app.known_source(p_source text) returns text
language sql stable set search_path = '' as $$
  select coalesce((select s.source from app.sources s where s.source = p_source), 'directo');
$$;

-- Stores a batch and returns how many events were new.
-- Events from a device with a wrong clock are skipped; the rest are kept.
create function app.ingest(p_player uuid, p_source text, p_events jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  stored integer;
begin
  insert into app.players (player_id, source)
  values (p_player, app.known_source(p_source))
  on conflict (player_id) do nothing;

  insert into app.events (event_id, player_id, visit_id, session_id, type, client_ts, topic, level, deck, lang, verb_key, game_version, imported, detail)
  select e.event_id, p_player, e.visit_id, e.session_id, e.type, e.client_ts, e.topic, e.level, e.deck, e.lang, e.verb_key, e.game_version,
         coalesce(e.imported, false), coalesce(e.detail, '{}'::jsonb)
  from jsonb_to_recordset(p_events) as e(
    event_id uuid, visit_id uuid, session_id text, type text, client_ts timestamptz, topic text, level smallint,
    deck text, lang text, verb_key text, game_version text, imported boolean, detail jsonb)
  where e.client_ts between timestamptz '2026-10-01 00:00:00+00' and now() + interval '1 day'
  on conflict (event_id) do nothing;

  get diagnostics stored = row_count;
  return stored;
end;
$$;

create function app.count_consent(p_source text, p_accepted boolean) returns void
language sql security definer set search_path = '' as $$
  insert into app.consent_counts as c (day, source, yes, no)
  values ((now() at time zone 'Europe/Berlin')::date, app.known_source(p_source), p_accepted::int, (not p_accepted)::int)
  on conflict (day, source) do update set yes = c.yes + excluded.yes, no = c.no + excluded.no;
$$;

create function app.forget(p_player uuid) returns void
language sql security definer set search_path = '' as $$
  delete from app.players where player_id = p_player;
$$;

-- Deletes events older than 12 months, and players left without events.
create function app.purge_old() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  delete from app.events where server_ts < now() - interval '12 months';
  get diagnostics removed = row_count;
  delete from app.players p
  where p.first_seen < now() - interval '12 months'
    and not exists (select 1 from app.events e where e.player_id = p.player_id);
  return removed;
end;
$$;
