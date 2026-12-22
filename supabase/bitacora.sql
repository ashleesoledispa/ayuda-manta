-- Ayuda Manta · BITÁCORA de familias (módulo 2)
-- Pega TODO este archivo en Supabase > SQL Editor > New query > Run.
-- Es independiente de schema.sql: no toca la tabla de avisos.

create table if not exists public.cases (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  name        text not null check (char_length(trim(name)) between 2 and 80),
  members     int  not null check (members between 1 and 40),     -- personas en la familia
  needs       text[] not null default '{}',                        -- qué necesitan
  note        text check (char_length(note) <= 280),
  ref         text check (char_length(ref) <= 120),                -- calle, manzana o referencia
  place       text check (char_length(place) <= 160),              -- nombre del sector (OpenStreetMap)
  lat         double precision not null check (lat between -1.10 and -0.85),
  lng         double precision not null check (lng between -80.85 and -80.55),
  flags       int  not null default 0,                             -- reportes de "dato falso"
  attended_at timestamptz,                                         -- cuando alguien marca "ya fue atendida"
  constraint cases_items_valid check (
    cardinality(needs) > 0
    and needs <@ array['Comida','Agua','Colchones','Ropa','Limpieza','Medicinas']::text[]
  )
);

create index if not exists cases_created_at_idx on public.cases (created_at desc);

alter table public.cases enable row level security;

drop policy if exists "ver casos" on public.cases;
create policy "ver casos" on public.cases
  for select to anon, authenticated
  using (flags < 3);

drop policy if exists "enviar casos" on public.cases;
create policy "enviar casos" on public.cases
  for insert to anon, authenticated
  with check (flags = 0 and attended_at is null);

revoke all on public.cases from anon, authenticated;
grant select on public.cases to anon, authenticated;
grant insert (name, members, needs, note, ref, place, lat, lng) on public.cases to anon, authenticated;

-- Teléfono de contacto: se guarda APARTE y la página NO puede leerlo.
-- Solo lo ves tú en Supabase > Table Editor > case_contacts.
create table if not exists public.case_contacts (
  case_id uuid primary key references public.cases(id) on delete cascade,
  phone   text not null check (char_length(phone) between 6 and 20)
);
alter table public.case_contacts enable row level security;
drop policy if exists "guardar contacto" on public.case_contacts;
create policy "guardar contacto" on public.case_contacts
  for insert to anon, authenticated
  with check (true);
revoke all on public.case_contacts from anon, authenticated;
grant insert (case_id, phone) on public.case_contacts to anon, authenticated;

-- Botón "Ya fue atendida": el caso deja de mostrarse.
create or replace function public.attend_case(case_id uuid)
returns void language sql security definer set search_path = public as $$
  update public.cases set attended_at = now() where id = case_id and attended_at is null;
$$;
revoke all on function public.attend_case(uuid) from public;
grant execute on function public.attend_case(uuid) to anon, authenticated;

-- Botón "Reportar dato falso": con 3 reportes el caso deja de mostrarse.
create or replace function public.flag_case(case_id uuid)
returns void language sql security definer set search_path = public as $$
  update public.cases set flags = flags + 1 where id = case_id;
$$;
revoke all on function public.flag_case(uuid) from public;
grant execute on function public.flag_case(uuid) to anon, authenticated;

-- Actualización en vivo
do $$ begin
  alter publication supabase_realtime add table public.cases;
exception when duplicate_object then null;
end $$;
