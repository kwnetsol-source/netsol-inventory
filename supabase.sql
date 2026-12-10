-- NETSOL Inventory Management System
-- Run this entire script in Supabase Dashboard > SQL Editor.
-- IMPORTANT: Create the first Auth user in Authentication > Users, then promote
-- that user's profile to admin using the final query below.

create extension if not exists pgcrypto;

do $$ begin
  create type public.app_role as enum ('admin','staff');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.stock_transaction_type as enum ('STOCK_IN','STOCK_OUT','ADJUSTMENT','TRANSFER');
exception when duplicate_object then null; end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  role public.app_role not null default 'staff',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  ref_id text not null unique,
  product_name text not null,
  part_number text,
  location text,
  system_name text,
  manufacturer text,
  quantity integer not null default 0 check (quantity >= 0),
  min_stock integer not null default 0 check (min_stock >= 0),
  unit_cost numeric(14,3) not null default 0 check (unit_cost >= 0),
  selling_price numeric(14,3) not null default 0 check (selling_price >= 0),
  remarks text,
  notes text,
  image_path text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.stock_transactions (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.products(id) on delete restrict,
  transaction_type public.stock_transaction_type not null,
  quantity integer not null check (quantity >= 0),
  from_location text,
  to_location text,
  reference_no text,
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists public.activity_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists products_name_idx on public.products using gin (to_tsvector('simple', product_name));
create index if not exists products_ref_idx on public.products(ref_id);
create index if not exists stock_transactions_product_date_idx on public.stock_transactions(product_id,created_at desc);
create index if not exists activity_logs_date_idx on public.activity_logs(created_at desc);

create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_active=true); $$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_active=true and p.role='admin'); $$;

-- New auth users receive a staff profile. Admin must approve/promote them.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
  insert into public.profiles(id,email,full_name,role,is_active)
  values(new.id,coalesce(new.email,''),coalesce(new.raw_user_meta_data->>'full_name',''),'staff',true)
  on conflict(id) do nothing;
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end; $$;
drop trigger if exists products_updated_at on public.products;
create trigger products_updated_at before update on public.products
for each row execute procedure public.set_updated_at();

-- Create product and opening stock atomically. p_product is JSON from the frontend.
create or replace function public.create_product_with_opening_stock(p_product jsonb)
returns uuid language plpgsql security definer set search_path=public
as $$
declare v_id uuid; v_qty integer; v_ref text;
begin
  if not public.is_admin() then raise exception 'Administrator access required'; end if;
  v_qty:=coalesce((p_product->>'opening_quantity')::integer,0);
  if v_qty<0 then raise exception 'Opening quantity cannot be negative'; end if;
  v_ref:='NS-'||to_char(now(),'YYMM')||'-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));
  insert into public.products(ref_id,product_name,part_number,location,system_name,manufacturer,quantity,min_stock,unit_cost,selling_price,remarks,notes,created_by)
  values(v_ref,trim(p_product->>'product_name'),nullif(p_product->>'part_number',''),nullif(p_product->>'location',''),nullif(p_product->>'system_name',''),nullif(p_product->>'manufacturer',''),v_qty,coalesce((p_product->>'min_stock')::integer,0),coalesce((p_product->>'unit_cost')::numeric,0),coalesce((p_product->>'selling_price')::numeric,0),nullif(p_product->>'remarks',''),nullif(p_product->>'notes',''),auth.uid())
  returning id into v_id;
  if v_qty>0 then
    insert into public.stock_transactions(product_id,transaction_type,quantity,to_location,reference_no,notes,created_by)
    values(v_id,'STOCK_IN',v_qty,nullif(p_product->>'location',''),'OPENING','Opening stock',auth.uid());
  end if;
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,details)
  values(auth.uid(),'CREATE','product',v_id::text,jsonb_build_object('ref_id',v_ref,'product_name',p_product->>'product_name'));
  return v_id;
end; $$;

-- All stock writes occur inside one database transaction and lock the product row.
-- STOCK_OUT cannot take stock below zero. ADJUSTMENT sets quantity to the given actual count.
create or replace function public.record_stock_transaction(
  p_product_id uuid,p_type public.stock_transaction_type,p_quantity integer,
  p_location text default null,p_reference text default null,p_notes text default null
) returns uuid language plpgsql security definer set search_path=public
as $$
declare v_product public.products%rowtype; v_tx uuid; v_new_qty integer;
begin
  if not public.is_active_user() then raise exception 'Active account required'; end if;
  if p_quantity<0 or (p_type<>'ADJUSTMENT' and p_quantity=0) then raise exception 'Invalid quantity'; end if;
  if p_type='ADJUSTMENT' and not public.is_admin() then raise exception 'Only an administrator can adjust stock'; end if;
  select * into v_product from public.products where id=p_product_id for update;
  if not found then raise exception 'Product not found'; end if;
  if p_type='STOCK_IN' then
    v_new_qty:=v_product.quantity+p_quantity;
    update public.products set quantity=v_new_qty,location=coalesce(p_location,location) where id=p_product_id;
    insert into public.stock_transactions(product_id,transaction_type,quantity,to_location,reference_no,notes,created_by)
    values(p_product_id,p_type,p_quantity,coalesce(p_location,v_product.location),p_reference,p_notes,auth.uid()) returning id into v_tx;
  elsif p_type='STOCK_OUT' then
    if v_product.quantity<p_quantity then raise exception 'Insufficient stock. Available: %',v_product.quantity; end if;
    v_new_qty:=v_product.quantity-p_quantity;
    update public.products set quantity=v_new_qty where id=p_product_id;
    insert into public.stock_transactions(product_id,transaction_type,quantity,from_location,reference_no,notes,created_by)
    values(p_product_id,p_type,p_quantity,v_product.location,p_reference,p_notes,auth.uid()) returning id into v_tx;
  elsif p_type='ADJUSTMENT' then
    v_new_qty:=p_quantity;
    update public.products set quantity=v_new_qty where id=p_product_id;
    insert into public.stock_transactions(product_id,transaction_type,quantity,from_location,to_location,reference_no,notes,created_by)
    values(p_product_id,p_type,abs(v_new_qty-v_product.quantity),v_product.location,coalesce(p_location,v_product.location),p_reference,coalesce(p_notes,'Physical stock adjustment'),auth.uid()) returning id into v_tx;
  elsif p_type='TRANSFER' then
    if v_product.quantity<p_quantity then raise exception 'Insufficient stock for transfer'; end if;
    if p_location is null or trim(p_location)='' then raise exception 'Destination location is required'; end if;
    -- This starter model tracks one quantity per product. Transfer is logged and
    -- updates the product's current location; it does not maintain per-location balances.
    update public.products set location=p_location where id=p_product_id;
    insert into public.stock_transactions(product_id,transaction_type,quantity,from_location,to_location,reference_no,notes,created_by)
    values(p_product_id,p_type,p_quantity,v_product.location,p_location,p_reference,p_notes,auth.uid()) returning id into v_tx;
  end if;
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,details)
  values(auth.uid(),p_type::text,'product',p_product_id::text,jsonb_build_object('quantity',p_quantity,'new_quantity',v_new_qty,'reference',p_reference));
  return v_tx;
end; $$;

-- Profile changes are admin-only; users can read their own profile.
alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.stock_transactions enable row level security;
alter table public.activity_logs enable row level security;

drop policy if exists "profile read self or admin" on public.profiles;
create policy "profile read self or admin" on public.profiles for select to authenticated
using (id=auth.uid() or public.is_admin());
drop policy if exists "profile admin update" on public.profiles;
create policy "profile admin update" on public.profiles for update to authenticated
using (public.is_admin()) with check (public.is_admin());

drop policy if exists "active users read products" on public.products;
create policy "active users read products" on public.products for select to authenticated using(public.is_active_user());
drop policy if exists "admin insert products" on public.products;
create policy "admin insert products" on public.products for insert to authenticated with check(public.is_admin());
drop policy if exists "admin update products" on public.products;
create policy "admin update products" on public.products for update to authenticated using(public.is_admin()) with check(public.is_admin());
drop policy if exists "admin delete products without history" on public.products;
create policy "admin delete products without history" on public.products for delete to authenticated
using(public.is_admin() and not exists(select 1 from public.stock_transactions t where t.product_id=products.id));

drop policy if exists "active users read transactions" on public.stock_transactions;
create policy "active users read transactions" on public.stock_transactions for select to authenticated using(public.is_active_user());
drop policy if exists "active users read activity" on public.activity_logs;
create policy "active users read activity" on public.activity_logs for select to authenticated using(public.is_admin());

revoke all on function public.create_product_with_opening_stock(jsonb) from public;
grant execute on function public.create_product_with_opening_stock(jsonb) to authenticated;
revoke all on function public.record_stock_transaction(uuid,public.stock_transaction_type,integer,text,text,text) from public;
grant execute on function public.record_stock_transaction(uuid,public.stock_transaction_type,integer,text,text,text) to authenticated;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- Product image bucket. Private by default; users can upload/read only if active.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('product-images','product-images',false,5242880,array['image/png','image/jpeg','image/webp'])
on conflict(id) do nothing;

drop policy if exists "active users read product images" on storage.objects;
create policy "active users read product images" on storage.objects for select to authenticated
using(bucket_id='product-images' and public.is_active_user());
drop policy if exists "admin upload product images" on storage.objects;
create policy "admin upload product images" on storage.objects for insert to authenticated
with check(bucket_id='product-images' and public.is_admin());
drop policy if exists "admin update product images" on storage.objects;
create policy "admin update product images" on storage.objects for update to authenticated
using(bucket_id='product-images' and public.is_admin()) with check(bucket_id='product-images' and public.is_admin());

-- FIRST ADMIN SETUP:
-- 1. Create a user in Supabase Dashboard > Authentication > Users > Add user.
-- 2. Copy that user's UUID and run the UPDATE below, replacing the UUID.
-- update public.profiles set role='admin', full_name='NETSOL Administrator', is_active=true
-- where id='PASTE-AUTH-USER-UUID-HERE';

-- Optional: disable public self-signup in Authentication > Settings if only admins
-- should create accounts. Create staff users in Auth dashboard; the trigger creates
-- their profiles as staff. Admin can then activate/change their role in the app.
