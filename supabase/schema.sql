-- Ayuda Manta · esquema para Supabase
-- Pega TODO este archivo en Supabase > SQL Editor > New query > Run.

create extension if not exists pgcrypto;

create table if not exists public.reports (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),      -- la hora se guarda sola
  lat        double precision not null check (lat between -1.10 and -0.85),
  lng        double precision not null check (lng between -80.85 and -80.55),
  got        text[] not null default '{}',             -- qué llegó
  need       text[] not null default '{}',             -- qué falta
  note       text check (char_length(note) <= 280),
  ref        text check (char_length(ref) <= 120),     -- calle, manzana o referencia
  place      text check (char_length(place) <= 160),   -- nombre del sector (OpenStreetMap)
  flags      int  not null default 0,                  -- reportes de "aviso falso"
  constraint reports_items_valid check (
    got  <@ array['Comida','Agua','Colchones','Ropa','Limpieza','Medicinas']::text[]
    and need <@ array['Comida','Agua','Colchones','Ropa','Limpieza','Medicinas']::text[]
    and not (got && need)
  ),
  constraint reports_not_empty check (
    cardinality(got) + cardinality(need) > 0
    or coalesce(char_length(trim(note)), 0) > 0
  )
);

create index if not exists reports_created_at_idx on public.reports (created_at desc);

alter table public.reports enable row level security;

-- Cualquiera puede ver los avisos (excepto los que ya fueron marcados como falsos 3 veces).
drop policy if exists "ver avisos" on public.reports;
create policy "ver avisos" on public.reports
  for select to anon, authenticated
  using (flags < 3);

-- Cualquiera puede enviar un aviso nuevo. Nadie puede editar ni borrar desde la página.
drop policy if exists "enviar avisos" on public.reports;
create policy "enviar avisos" on public.reports
  for insert to anon, authenticated
  with check (flags = 0);

revoke all on public.reports from anon, authenticated;
grant select on public.reports to anon, authenticated;
grant insert (lat, lng, got, need, note, ref, place) on public.reports to anon, authenticated;

-- Botón "Reportar aviso falso": suma 1; con 3 reportes el aviso deja de mostrarse.
create or replace function public.flag_report(report_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.reports set flags = flags + 1 where id = report_id;
$$;
revoke all on function public.flag_report(uuid) from public;
grant execute on function public.flag_report(uuid) to anon, authenticated;

-- Actualización en vivo (Realtime)
alter publication supabase_realtime add table public.reports;
