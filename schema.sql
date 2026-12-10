-- FIBER – סכמת מסד נתונים ל-Supabase. מריצים פעם אחת ב-SQL Editor.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '',
  role text not null check (role in ('manager','lead','worker'))
);
create table if not exists public.subs (key text primary key, j text not null);
create table if not exists public.meta (id text primary key, j text not null);
create table if not exists public.logs (id text primary key, ts bigint not null, type text, msg text);

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as
$$ select role from public.profiles where id = auth.uid() $$;

alter table public.profiles enable row level security;
alter table public.subs     enable row level security;
alter table public.meta     enable row level security;
alter table public.logs     enable row level security;

-- profiles: כל משתמש רואה את עצמו, מנהל רואה את כולם. אין כתיבה מהדפדפן.
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.my_role() = 'manager');

-- subs (המשימות): קריאה ועדכון לכל משתמש מורשה, יצירה לראש צוות ומנהל, מחיקה למנהל.
create policy subs_read   on public.subs for select to authenticated using (public.my_role() is not null);
create policy subs_update on public.subs for update to authenticated using (public.my_role() is not null) with check (public.my_role() is not null);
create policy subs_insert on public.subs for insert to authenticated with check (public.my_role() in ('manager','lead'));
create policy subs_delete on public.subs for delete to authenticated using (public.my_role() = 'manager');

-- meta (שמות צירים, אנשי צוות, הגדרות): קריאה לכולם, כתיבה למנהל וראש צוות.
create policy meta_read   on public.meta for select to authenticated using (public.my_role() is not null);
create policy meta_insert on public.meta for insert to authenticated with check (public.my_role() in ('manager','lead'));
create policy meta_update on public.meta for update to authenticated using (public.my_role() in ('manager','lead')) with check (public.my_role() in ('manager','lead'));

-- logs (יומן פעילות): קריאה והוספה בלבד.
create policy logs_read   on public.logs for select to authenticated using (public.my_role() is not null);
create policy logs_insert on public.logs for insert to authenticated with check (public.my_role() is not null);

-- הרשאות גישה ל-Data API (בפרויקטים חדשים טבלאות לא נחשפות אוטומטית)
grant usage on schema public to anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.subs, public.meta, public.logs to authenticated;
grant execute on function public.my_role() to authenticated;

-- עדכונים בזמן אמת
alter publication supabase_realtime add table public.subs, public.meta, public.logs;

-- הוספת משתמש: קודם יוצרים אותו ב-Authentication → Users (Add user, עם Auto Confirm),
-- ואז מריצים (תפקיד: manager / lead / worker):
create or replace function public.add_member(p_email text, p_name text, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, name, role)
  select id, p_name, p_role from auth.users where email = p_email
  on conflict (id) do update set name = excluded.name, role = excluded.role;
  if not found then raise exception 'משתמש % לא נמצא ב-Authentication', p_email; end if;
end $$;
revoke all on function public.add_member(text, text, text) from public, anon, authenticated;

-- דוגמה:
-- select public.add_member('lior@fiber.local', 'ליאור', 'manager');
