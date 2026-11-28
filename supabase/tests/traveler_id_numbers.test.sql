-- Numery dokumentów osoby (migracja *_traveler_id_numbers): widzą je organizator, edytor i sama osoba
-- (oraz opiekun), nie inni widzowie ani link publiczny; idą za kontem do pustych pól w innych
-- wyjazdach; usunięcie uczestnika je czyści. Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000d1', 'nr-owner@test.local'),
  ('00000000-0000-4000-8000-0000000000d2', 'nr-ania@test.local'),
  ('00000000-0000-4000-8000-0000000000d3', 'nr-bartek@test.local'),
  ('00000000-0000-4000-8000-0000000000d4', 'nr-inny-owner@test.local');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
           'app_metadata', json_build_object('trip_creator', true))::text, true)
$$;

-- Wyjazd A: Ania (widz, z kontem), jej dziecko Zosia, Bartek (widz, z kontem). Wyjazd C innego organizatora: Ania.
select pg_temp.login('00000000-0000-4000-8000-0000000000d1');
insert into public.trips (id, title, start_date, end_date, primary_tz, base_currency) values
  ('1d000000-0000-4000-8000-00000000000a', 'A', '2027-01-01', '2027-01-05', 'Europe/Warsaw', 'PLN');
insert into public.travelers (id, trip_id, name) values
  ('7d000000-0000-4000-8000-00000000000a', '1d000000-0000-4000-8000-00000000000a', 'Ania'),
  ('7d000000-0000-4000-8000-00000000000b', '1d000000-0000-4000-8000-00000000000a', 'Bartek');
insert into public.travelers (id, trip_id, name, guardian_id) values
  ('7d000000-0000-4000-8000-00000000000d', '1d000000-0000-4000-8000-00000000000a', 'Zosia', '7d000000-0000-4000-8000-00000000000a');
select pg_temp.login('00000000-0000-4000-8000-0000000000d4');
insert into public.trips (id, title, start_date, end_date, primary_tz, base_currency) values
  ('1d000000-0000-4000-8000-00000000000c', 'C', '2027-03-01', '2027-03-05', 'Europe/Warsaw', 'PLN');
insert into public.travelers (id, trip_id, name) values
  ('7d000000-0000-4000-8000-00000000000c', '1d000000-0000-4000-8000-00000000000c', 'Ania');
reset role;
insert into public.trip_members (trip_id, user_id, role) values
  ('1d000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000d2', 'viewer'),
  ('1d000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000d3', 'viewer'),
  ('1d000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-0000000000d2', 'viewer');
update public.travelers set user_id = '00000000-0000-4000-8000-0000000000d2'
 where id in ('7d000000-0000-4000-8000-00000000000a', '7d000000-0000-4000-8000-00000000000c');
update public.travelers set user_id = '00000000-0000-4000-8000-0000000000d3' where id = '7d000000-0000-4000-8000-00000000000b';
insert into public.public_shares (trip_id, token_hash) values ('1d000000-0000-4000-8000-00000000000a', public.token_digest('token-numery'));

-- Ania jako widz wpisuje swoje numery i dziecka; wyjazd w wierszu poprawiany z uczestnika.
select pg_temp.login('00000000-0000-4000-8000-0000000000d2');
select lives_ok($$ insert into public.traveler_id_numbers (id, trip_id, passport_no, id_card_no) values
  ('7d000000-0000-4000-8000-00000000000a', '1d000000-0000-4000-8000-00000000000c', 'EA1234567', 'ABC123456') $$, 'widz wpisuje swoje numery');
select lives_ok($$ insert into public.traveler_id_numbers (id, trip_id, passport_no) values
  ('7d000000-0000-4000-8000-00000000000d', '1d000000-0000-4000-8000-00000000000a', 'EZ7654321') $$, 'opiekun wpisuje numery dziecka');
select throws_ok($$ insert into public.traveler_id_numbers (id, trip_id, passport_no) values
  ('7d000000-0000-4000-8000-00000000000b', '1d000000-0000-4000-8000-00000000000a', 'XX0000000') $$, '42501', null, 'cudzych numerów widz nie wpisze');
select is((select count(*) from public.traveler_id_numbers), 3::bigint, 'Ania widzi swoje (w A i rozesłane do C) i dziecka');
reset role;
select is((select trip_id from public.traveler_id_numbers where id = '7d000000-0000-4000-8000-00000000000a'), '1d000000-0000-4000-8000-00000000000a'::uuid,
  'wyjazd wiersza wzięty z uczestnika, nie z zapisu');
select is((select passport_no from public.traveler_id_numbers where id = '7d000000-0000-4000-8000-00000000000c'), 'EA1234567',
  'numer paszportu trafia do wyjazdu innego organizatora');

-- Bartek (widz) nie widzi niczyich numerów; organizator widzi wszystkie w swoim wyjeździe.
select pg_temp.login('00000000-0000-4000-8000-0000000000d3');
select is((select count(*) from public.traveler_id_numbers), 0::bigint, 'inny widz nie widzi cudzych numerów');
select is((select count(*) from jsonb_array_elements(public.pull_changes('1d000000-0000-4000-8000-00000000000a') -> 'tables' -> 'traveler_id_numbers')), 0::bigint,
  'ani w pobieraniu na telefon');
select pg_temp.login('00000000-0000-4000-8000-0000000000d1');
select is((select count(*) from public.traveler_id_numbers), 2::bigint, 'organizator widzi numery uczestników swojego wyjazdu');

-- Organizator C zmienia numer u siebie: wpisanego w A nie nadpisuje.
select pg_temp.login('00000000-0000-4000-8000-0000000000d4');
update public.traveler_id_numbers set passport_no = 'EA9999999', ekuz_no = '80616000' where id = '7d000000-0000-4000-8000-00000000000c';
reset role;
select is((select passport_no || '|' || ekuz_no from public.traveler_id_numbers where id = '7d000000-0000-4000-8000-00000000000a'), 'EA1234567|80616000',
  'wpisanego numeru nie nadpisuje, puste pole uzupełnia');

select set_config('role', 'anon', true);
select ok(public.public_trip('token-numery')::text not like '%EA1234567%', 'link publiczny bez numerów');
reset role;

-- Usunięty uczestnik traci numery.
update public.travelers set deleted_at = now() where id = '7d000000-0000-4000-8000-00000000000d';
select is((select passport_no from public.traveler_id_numbers where id = '7d000000-0000-4000-8000-00000000000d'), null, 'usunięcie uczestnika czyści numery');

select * from finish();
rollback;
