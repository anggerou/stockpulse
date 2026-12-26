-- ============================================================
-- STOCKPULSE — SUPABASE DATABASE SCHEMA & RLS POLICIES
-- Jalankan script ini di Supabase Dashboard -> SQL Editor
-- ============================================================

-- 1. Tabel Sesi Opname
create table if not exists public.opname_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Stock Opname Gudang Utama',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Tabel Barang / SKU per Sesi
create table if not exists public.opname_items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.opname_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  sku text not null,
  name text not null,
  category text not null default 'Umum',
  location text not null default '-',
  system_qty integer not null default 0,
  physical_qty integer,
  price numeric not null default 0,
  note text not null default '',
  item_date text not null default '',
  monthly jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.opname_items add column if not exists item_date text not null default '';
alter table public.opname_items add column if not exists note text not null default '';
alter table public.opname_items add column if not exists monthly jsonb not null default '[]'::jsonb;
alter table public.opname_items add column if not exists updated_at timestamptz not null default now();
alter table public.opname_sessions add column if not exists updated_at timestamptz not null default now();

-- 3. Index untuk performa query per user & per sesi
create index if not exists idx_opname_sessions_user_id on public.opname_sessions(user_id);
create index if not exists idx_opname_items_session_id on public.opname_items(session_id);
create index if not exists idx_opname_items_user_id on public.opname_items(user_id);

-- 4. Aktifkan Row Level Security (RLS)
alter table public.opname_sessions enable row level security;
alter table public.opname_items enable row level security;

-- 5. Policy RLS: User hanya bisa mengakses & mengubah datanya sendiri
drop policy if exists "Users can view own sessions" on public.opname_sessions;
create policy "Users can view own sessions"
  on public.opname_sessions for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own sessions" on public.opname_sessions;
create policy "Users can insert own sessions"
  on public.opname_sessions for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own sessions" on public.opname_sessions;
create policy "Users can update own sessions"
  on public.opname_sessions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own sessions" on public.opname_sessions;
create policy "Users can delete own sessions"
  on public.opname_sessions for delete
  using (auth.uid() = user_id);

drop policy if exists "Users can view own items" on public.opname_items;
create policy "Users can view own items"
  on public.opname_items for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own items" on public.opname_items;
create policy "Users can insert own items"
  on public.opname_items for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own items" on public.opname_items;
create policy "Users can update own items"
  on public.opname_items for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own items" on public.opname_items;
create policy "Users can delete own items"
  on public.opname_items for delete
  using (auth.uid() = user_id);

-- 6. Muat ulang schema cache PostgREST agar kolom baru langsung dikenali
notify pgrst, 'reload schema';
