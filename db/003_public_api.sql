-- The door for the game on Supabase. A visitor (role anon) can call three functions and nothing else.
-- New data stops here (300 MB). The free plan allows 500 MB; the margin keeps deleting possible.
create function app.max_bytes() returns bigint language sql as 'select 300000000::bigint';

alter table app.sources enable row level security;
alter table app.players enable row level security;
alter table app.events enable row level security;
alter table app.consent_counts enable row level security;
revoke execute on all functions in schema app from public;

-- Saves a batch of events. Wrong data is refused (status 400).
create function public.events(player_id uuid, source text, events jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
begin
  if jsonb_typeof(events) is distinct from 'array' or jsonb_array_length(events) not between 1 and 100 then
    raise exception 'events';
  end if;
  if exists (
    select 1 from jsonb_array_elements(events) as e(v)
    where jsonb_typeof(v) <> 'object'
      or jsonb_typeof(coalesce(v->'detail', '{}'::jsonb)) <> 'object'
      or octet_length(coalesce(v->>'detail', '')) > 2048
      or length(v->>'verb_key') > 200 or length(v->>'session_id') > 40
      or length(v->>'topic') > 20 or length(v->>'deck') > 20
      or length(v->>'lang') > 5 or length(v->>'game_version') > 20
      or (v->>'level')::numeric not between 0 and 9
  ) then
    raise exception 'event';
  end if;
  -- Anyone can send fake data to a public address. This keeps the free plan from filling up.
  if (select count(*) from app.events s where s.server_ts > now() - interval '1 day') >= 20000
    or pg_total_relation_size('app.events') + pg_total_relation_size('app.players') > app.max_bytes() then
    raise sqlstate 'PT429' using message = 'limit reached';
  end if;
  return app.ingest($1, $2, $3);
end;
$$;

create function public.consent(source text, accepted boolean) returns void
language sql security definer set search_path = '' as $$
  select app.count_consent($1, $2);
$$;

create function public.forget(player_id uuid) returns void
language sql security definer set search_path = '' as $$
  select app.forget($1);
$$;

revoke execute on function public.events(uuid, text, jsonb), public.consent(text, boolean), public.forget(uuid) from public;
grant execute on function public.events(uuid, text, jsonb), public.consent(text, boolean), public.forget(uuid) to anon;
