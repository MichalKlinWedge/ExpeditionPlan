-- Numery paszportu, dowodu i karty EKUZ osoby (obok dat ważności w `travelers`). To dane wrażliwsze
-- niż daty, więc osobna tabela z własnym RLS: organizator i edytor widzą i zmieniają numery każdego,
-- a uczestnik połączony z kontem tylko swoje i swoich dzieci (`is_my_traveler`), także jako widz.
-- Pozostali członkowie wyjazdu ich nie dostają (`pull_changes` działa z RLS), link publiczny nigdy
-- (`public_trip` nie czyta tej tabeli). Jeden wiersz na osobę: `id` = id uczestnika.
-- Bez `log_activity`: historia zmian i „co nowego” widzą wszyscy członkowie, a różnice niosłyby numery.
-- Numery idą za kontem jak daty (*_shared_id_documents): wpisany uzupełnia PUSTE pola tej osoby w jej
-- innych wyjazdach, a uczestnik świeżo połączony z kontem dostaje brakujące numery.

create table public.traveler_id_numbers (
  id uuid primary key references public.travelers (id),
  trip_id uuid not null references public.trips (id),
  passport_no text check (char_length(passport_no) between 1 and 40),
  id_card_no text check (char_length(id_card_no) between 1 and 40),
  ekuz_no text check (char_length(ekuz_no) between 1 and 40)
);

alter table public.traveler_id_numbers
  add column row_version bigint not null default 0,
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now(),
  add column updated_by uuid default auth.uid(),
  add column deleted_at timestamptz;
create index traveler_id_numbers_trip_version on public.traveler_id_numbers (trip_id, row_version);
alter table public.traveler_id_numbers enable row level security;
revoke all on public.traveler_id_numbers from anon;
revoke delete on public.traveler_id_numbers from authenticated;

-- Wyjazd zawsze z wiersza uczestnika — inaczej widz mógłby podpiąć swojego uczestnika pod cudzy wyjazd.
-- Nazwa „a_…”: przed `…_version`, który liczy wersję w tym wyjeździe.
create function public.id_numbers_trip() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select t.trip_id into new.trip_id from public.travelers t where t.id = new.id;
  return new;
end $$;

create trigger traveler_id_numbers_a_trip before insert or update on public.traveler_id_numbers
  for each row execute function public.id_numbers_trip();
create trigger traveler_id_numbers_version before insert or update on public.traveler_id_numbers
  for each row execute function public.stamp_row_version('trip');

create policy traveler_id_numbers_select on public.traveler_id_numbers for select to authenticated
  using (public.can_edit_trip(trip_id) or (public.is_trip_member(trip_id) and public.is_my_traveler(id)));
create policy traveler_id_numbers_insert on public.traveler_id_numbers for insert to authenticated
  with check (public.can_edit_trip(trip_id) or (public.is_trip_member(trip_id) and public.is_my_traveler(id)));
create policy traveler_id_numbers_update on public.traveler_id_numbers for update to authenticated
  using (public.can_edit_trip(trip_id) or (public.is_trip_member(trip_id) and public.is_my_traveler(id)))
  with check (public.can_edit_trip(trip_id) or (public.is_trip_member(trip_id) and public.is_my_traveler(id)));

-- Numery osoby trafiają do pustych pól jej uczestników w innych wyjazdach (brakujący wiersz powstaje).
create function public.spread_id_numbers(p_traveler uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  src public.traveler_id_numbers;
  owner uuid;
begin
  select n.* into src from public.traveler_id_numbers n where n.id = p_traveler and n.deleted_at is null;
  if not found or coalesce(src.passport_no, src.id_card_no, src.ekuz_no) is null then
    return;
  end if;
  select t.user_id into owner from public.travelers t where t.id = p_traveler and t.deleted_at is null;
  if owner is null then
    return;
  end if;
  insert into public.traveler_id_numbers (id, trip_id, passport_no, id_card_no, ekuz_no)
  select t.id, t.trip_id, src.passport_no, src.id_card_no, src.ekuz_no
    from public.travelers t
   where t.user_id = owner and t.id <> p_traveler and t.deleted_at is null
  on conflict (id) do update set
    passport_no = coalesce(public.traveler_id_numbers.passport_no, excluded.passport_no),
    id_card_no = coalesce(public.traveler_id_numbers.id_card_no, excluded.id_card_no),
    ekuz_no = coalesce(public.traveler_id_numbers.ekuz_no, excluded.ekuz_no)
  where public.traveler_id_numbers.deleted_at is null
    and (public.traveler_id_numbers.passport_no is null and excluded.passport_no is not null
      or public.traveler_id_numbers.id_card_no is null and excluded.id_card_no is not null
      or public.traveler_id_numbers.ekuz_no is null and excluded.ekuz_no is not null);
end $$;

revoke all on function public.spread_id_numbers(uuid) from public, anon, authenticated;

-- Po zapisie numerów: rozesłanie do innych wyjazdów tej osoby. Tylko z pierwszego poziomu (zapisy
-- samego rozsyłania i uzupełniania przy połączeniu z kontem niczego dalej nie rozsyłają).
create function public.share_id_numbers() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 or new.deleted_at is not null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.passport_no is not distinct from old.passport_no and new.id_card_no is not distinct from old.id_card_no
     and new.ekuz_no is not distinct from old.ekuz_no then
    return null;
  end if;
  perform public.spread_id_numbers(new.id);
  return null;
end $$;

create trigger traveler_id_numbers_share after insert or update on public.traveler_id_numbers
  for each row execute function public.share_id_numbers();

-- Uczestnik połączony z kontem (nowy z kontem albo z nowym kontem): bierze brakujące numery z innych
-- wyjazdów tej osoby (najświeżej zmienione), a swoje oddaje do ich pustych pól.
create function public.link_id_numbers() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  passport text;
  id_card text;
  ekuz text;
begin
  if new.user_id is null or new.deleted_at is not null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.user_id is not distinct from old.user_id then
    return null;
  end if;
  select n.passport_no into passport from public.traveler_id_numbers n join public.travelers t on t.id = n.id
   where t.user_id = new.user_id and t.id <> new.id and t.deleted_at is null and n.deleted_at is null and n.passport_no is not null
   order by n.updated_at desc limit 1;
  select n.id_card_no into id_card from public.traveler_id_numbers n join public.travelers t on t.id = n.id
   where t.user_id = new.user_id and t.id <> new.id and t.deleted_at is null and n.deleted_at is null and n.id_card_no is not null
   order by n.updated_at desc limit 1;
  select n.ekuz_no into ekuz from public.traveler_id_numbers n join public.travelers t on t.id = n.id
   where t.user_id = new.user_id and t.id <> new.id and t.deleted_at is null and n.deleted_at is null and n.ekuz_no is not null
   order by n.updated_at desc limit 1;
  if coalesce(passport, id_card, ekuz) is not null then
    insert into public.traveler_id_numbers (id, trip_id, passport_no, id_card_no, ekuz_no)
    values (new.id, new.trip_id, passport, id_card, ekuz)
    on conflict (id) do update set
      passport_no = coalesce(public.traveler_id_numbers.passport_no, excluded.passport_no),
      id_card_no = coalesce(public.traveler_id_numbers.id_card_no, excluded.id_card_no),
      ekuz_no = coalesce(public.traveler_id_numbers.ekuz_no, excluded.ekuz_no)
    where public.traveler_id_numbers.deleted_at is null
      and (public.traveler_id_numbers.passport_no is null and excluded.passport_no is not null
        or public.traveler_id_numbers.id_card_no is null and excluded.id_card_no is not null
        or public.traveler_id_numbers.ekuz_no is null and excluded.ekuz_no is not null);
  end if;
  perform public.spread_id_numbers(new.id);
  return null;
end $$;

create trigger travelers_id_numbers_link after insert or update of user_id on public.travelers
  for each row execute function public.link_id_numbers();

-- Usunięty uczestnik (miękko) traci też numery: wiersz czyszczony i oznaczony jako usunięty.
create function public.drop_id_numbers() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update public.traveler_id_numbers set passport_no = null, id_card_no = null, ekuz_no = null, deleted_at = new.deleted_at
     where id = new.id and deleted_at is null;
  end if;
  return null;
end $$;

create trigger travelers_id_numbers_drop after update of deleted_at on public.travelers
  for each row execute function public.drop_id_numbers();

-- Telefon pobiera numery (te, które RLS pozwala zobaczyć) razem z resztą wyjazdu — offline w „Dokumentach podróży”.
create or replace function public.synced_tables() returns text[]
language sql immutable set search_path = '' as $$
  select array['trip_brief', 'travelers', 'places', 'variant_groups', 'variants', 'bookings', 'days', 'tracks', 'items', 'legs',
    'constraints', 'contacts', 'budget_lines', 'tasks', 'packing_items', 'notes', 'sources', 'vehicles', 'audio_guides',
    'schedule_events', 'documents', 'expenses', 'expense_splits', 'settlements', 'packing_checks', 'weather_snapshots',
    'journal_entries', 'packing_carriers', 'trip_votes', 'traveler_id_numbers']
$$;
