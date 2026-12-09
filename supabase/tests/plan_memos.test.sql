-- Dopiski do planu (migracja *_plan_memos): dopisuje każdy członek wyjazdu, zmienia i usuwa autor,
-- organizator i edytor; wyjazd wiersza z punktu/miejsca; usunięty wpis traci treść; link publiczny
-- bez dopisków. Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000e1', 'memo-owner@test.local'),
  ('00000000-0000-4000-8000-0000000000e2', 'memo-ania@test.local'),
  ('00000000-0000-4000-8000-0000000000e3', 'memo-bartek@test.local'),
  ('00000000-0000-4000-8000-0000000000e4', 'memo-obcy@test.local');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
           'app_metadata', json_build_object('trip_creator', true))::text, true)
$$;

select pg_temp.login('00000000-0000-4000-8000-0000000000e1');
insert into public.trips (id, title, start_date, end_date, primary_tz, base_currency) values
  ('1f000000-0000-4000-8000-00000000000a', 'A', '2027-01-01', '2027-01-05', 'Europe/Warsaw', 'PLN');
insert into public.places (id, trip_id, ref, name) values
  ('3f000000-0000-4000-8000-00000000000a', '1f000000-0000-4000-8000-00000000000a', 'dom', 'Apartament');
insert into public.days (id, trip_id, ref, date, tz) values
  ('4f000000-0000-4000-8000-00000000000a', '1f000000-0000-4000-8000-00000000000a', 'd1', '2027-01-01', 'Europe/Warsaw');
insert into public.items (id, trip_id, ref, day_id, sort_key, kind, title) values
  ('5f000000-0000-4000-8000-00000000000a', '1f000000-0000-4000-8000-00000000000a', 'i1', '4f000000-0000-4000-8000-00000000000a', '0010', 'visit', 'Muzeum');
-- Drugi wyjazd tego organizatora, do którego Ania nie należy.
insert into public.trips (id, title, start_date, end_date, primary_tz, base_currency) values
  ('1f000000-0000-4000-8000-00000000000b', 'B', '2027-02-01', '2027-02-05', 'Europe/Warsaw', 'PLN');
insert into public.places (id, trip_id, ref, name) values
  ('3f000000-0000-4000-8000-00000000000b', '1f000000-0000-4000-8000-00000000000b', 'dom', 'Inny dom');
reset role;
insert into public.trip_members (trip_id, user_id, role) values
  ('1f000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000e2', 'viewer'),
  ('1f000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000e3', 'viewer');
insert into public.public_shares (trip_id, token_hash) values ('1f000000-0000-4000-8000-00000000000a', public.token_digest('token-dopiski'));

-- Ania (widz) dopisuje PIN do noclegu i uwagę do punktu; wyjazd w wierszu z celu, nie z zapisu.
select pg_temp.login('00000000-0000-4000-8000-0000000000e2');
select lives_ok($$ insert into public.plan_memos (id, trip_id, place_id, kind, label, value) values
  ('6f000000-0000-4000-8000-00000000000a', '1f000000-0000-4000-8000-00000000000b', '3f000000-0000-4000-8000-00000000000a', 'code', 'PIN do drzwi', '4711') $$,
  'widz dopisuje PIN do noclegu');
select lives_ok($$ insert into public.plan_memos (id, trip_id, item_id, value) values
  ('6f000000-0000-4000-8000-00000000000b', '1f000000-0000-4000-8000-00000000000a', '5f000000-0000-4000-8000-00000000000a', 'wejście od podwórza') $$,
  'widz dopisuje uwagę do punktu');
select throws_ok($$ insert into public.plan_memos (id, trip_id, place_id, value) values
  ('6f000000-0000-4000-8000-00000000000c', '1f000000-0000-4000-8000-00000000000a', '3f000000-0000-4000-8000-00000000000b', 'x') $$,
  '42501', null, 'nie dopisze do miejsca z cudzego wyjazdu');
select throws_ok($$ insert into public.plan_memos (id, trip_id, place_id, item_id, value) values
  ('6f000000-0000-4000-8000-00000000000d', '1f000000-0000-4000-8000-00000000000a', '3f000000-0000-4000-8000-00000000000a', '5f000000-0000-4000-8000-00000000000a', 'x') $$,
  '23514', null, 'dopisek ma jeden cel');
reset role;
select is((select trip_id from public.plan_memos where id = '6f000000-0000-4000-8000-00000000000a'), '1f000000-0000-4000-8000-00000000000a'::uuid,
  'wyjazd wiersza wzięty z miejsca');
select is((select created_by from public.plan_memos where id = '6f000000-0000-4000-8000-00000000000a'), '00000000-0000-4000-8000-0000000000e2'::uuid,
  'autor z sesji');

-- Bartek (widz) widzi dopiski, ale cudzego nie zmieni; obcy ich nie widzi.
select pg_temp.login('00000000-0000-4000-8000-0000000000e3');
select is((select count(*) from jsonb_array_elements(public.pull_changes('1f000000-0000-4000-8000-00000000000a') -> 'tables' -> 'plan_memos')), 2::bigint,
  'inny uczestnik dostaje dopiski na telefon');
select throws_ok($$ insert into public.plan_memos (id, trip_id, place_id, value, created_by) values
  ('6f000000-0000-4000-8000-00000000000a', '1f000000-0000-4000-8000-00000000000a', '3f000000-0000-4000-8000-00000000000a', '0000', '00000000-0000-4000-8000-0000000000e3')
  on conflict (id) do update set value = excluded.value $$, '42501', null, 'cudzego dopisku widz nie nadpisze (upsert z telefonu)');
select pg_temp.login('00000000-0000-4000-8000-0000000000e4');
select is((select count(*) from public.plan_memos), 0::bigint, 'obcy nie widzi dopisków');

-- Ania poprawia swój wpis; cel i autor się nie zmieniają.
select pg_temp.login('00000000-0000-4000-8000-0000000000e2');
update public.plan_memos set value = '4712', item_id = '5f000000-0000-4000-8000-00000000000a', created_by = '00000000-0000-4000-8000-0000000000e3'
 where id = '6f000000-0000-4000-8000-00000000000a';
reset role;
select is((select value || '|' || (place_id is not null)::text || '|' || (item_id is null)::text || '|' || created_by::text from public.plan_memos where id = '6f000000-0000-4000-8000-00000000000a'),
  '4712|true|true|00000000-0000-4000-8000-0000000000e2', 'autor poprawia treść, cel i autor zostają');

-- Organizator usuwa dopisek Ani: wpis traci treść.
select pg_temp.login('00000000-0000-4000-8000-0000000000e1');
update public.plan_memos set deleted_at = now() where id = '6f000000-0000-4000-8000-00000000000b';
reset role;
select is((select value || '|' || coalesce(label, '-') from public.plan_memos where id = '6f000000-0000-4000-8000-00000000000b'), '|-', 'usunięty dopisek bez treści');
select is((select count(*) from public.activity_log where entity = 'plan_memos'), 0::bigint, 'bez historii zmian');

select set_config('role', 'anon', true);
select ok(public.public_trip('token-dopiski')::text not like '%4712%', 'link publiczny bez dopisków');
reset role;

select * from finish();
rollback;
