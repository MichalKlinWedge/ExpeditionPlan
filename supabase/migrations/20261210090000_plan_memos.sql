-- Dopiski do planu: to, co uczestnicy dopisują sobie w terenie przy punkcie dnia albo przy noclegu —
-- PIN do drzwi, kod do skrzynki na klucze, dokładny adres, numer pokoju, telefon do gospodarza.
-- Poza dokumentem planu (jak `packing_carriers`), więc zapis planu, szkic AI i przeliczenia ich nie
-- ruszają: wiersz wskazuje id punktu, miejsca albo rezerwacji, a te zostają przy edycji planu.
-- Jeden wpis = jeden wiersz (etykieta + wartość + rodzaj): dwie osoby piszące offline nie nadpisują
-- sobie wpisów. Telefon dopisuje przez outbox (upsert po id z klienta).
-- Dodaje każdy członek wyjazdu (także widz — to on stoi pod drzwiami); zmienia i usuwa autor,
-- organizator i edytor. Bez `log_activity`: historia zmian trzymałaby kody po ich usunięciu.
-- Link publiczny nigdy (`public_trip` nie czyta tej tabeli), AI też nie (to nie jest część planu).

create table public.plan_memos (
  id uuid primary key,
  trip_id uuid not null references public.trips (id),
  item_id uuid references public.items (id),
  place_id uuid references public.places (id),
  booking_id uuid references public.bookings (id),
  kind text not null default 'text' check (kind in ('text', 'code', 'address', 'phone')),
  label text check (char_length(label) between 1 and 60),
  value text not null,
  created_by uuid default auth.uid(),
  check (num_nonnulls(item_id, place_id, booking_id) = 1)
);

alter table public.plan_memos
  add column row_version bigint not null default 0,
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now(),
  add column updated_by uuid default auth.uid(),
  add column deleted_at timestamptz;
-- Usunięty wpis traci treść (trigger niżej), więc pusta wartość tylko przy usuniętym.
alter table public.plan_memos add constraint plan_memos_value_check
  check (char_length(value) <= 2000 and (char_length(value) >= 1 or deleted_at is not null));
create index plan_memos_trip_version on public.plan_memos (trip_id, row_version);
alter table public.plan_memos enable row level security;
revoke all on public.plan_memos from anon;
revoke delete on public.plan_memos from authenticated;

-- Wyjazd zawsze z punktu, miejsca albo rezerwacji (inaczej dałoby się podpiąć dopisek pod cudzy wyjazd);
-- autor i cel wpisu się nie zmieniają; usunięty wpis traci treść. Nazwa „a_…”: przed `…_version`.
create function public.plan_memo_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.item_id := old.item_id;
    new.place_id := old.place_id;
    new.booking_id := old.booking_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  elsif auth.uid() is not null then
    new.created_by := auth.uid();
  end if;
  if new.item_id is not null then
    select i.trip_id into new.trip_id from public.items i where i.id = new.item_id;
  elsif new.place_id is not null then
    select p.trip_id into new.trip_id from public.places p where p.id = new.place_id;
  elsif new.booking_id is not null then
    select b.trip_id into new.trip_id from public.bookings b where b.id = new.booking_id;
  end if;
  if new.deleted_at is not null then
    new.value := '';
    new.label := null;
  end if;
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;

create trigger plan_memos_a_guard before insert or update on public.plan_memos
  for each row execute function public.plan_memo_guard();
create trigger plan_memos_version before insert or update on public.plan_memos
  for each row execute function public.stamp_row_version('trip');

create policy plan_memos_select on public.plan_memos for select to authenticated
  using (public.is_trip_member(trip_id));
create policy plan_memos_insert on public.plan_memos for insert to authenticated
  with check (public.is_trip_member(trip_id));
create policy plan_memos_update on public.plan_memos for update to authenticated
  using (public.can_edit_trip(trip_id) or (public.is_trip_member(trip_id) and created_by = auth.uid()))
  with check (public.is_trip_member(trip_id));

-- Telefon pobiera dopiski razem z resztą wyjazdu — widać je i dopisuje się offline.
create or replace function public.synced_tables() returns text[]
language sql immutable set search_path = '' as $$
  select array['trip_brief', 'travelers', 'places', 'variant_groups', 'variants', 'bookings', 'days', 'tracks', 'items', 'legs',
    'constraints', 'contacts', 'budget_lines', 'tasks', 'packing_items', 'notes', 'sources', 'vehicles', 'audio_guides',
    'schedule_events', 'documents', 'expenses', 'expense_splits', 'settlements', 'packing_checks', 'weather_snapshots',
    'journal_entries', 'packing_carriers', 'trip_votes', 'traveler_id_numbers', 'plan_memos']
$$;
