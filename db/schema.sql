-- Builds the whole database from zero. Running it again wipes the old data,
-- so every setup ends in the same state.

drop table if exists public.review_notes, public.content_items, public.members, public.workspaces cascade;
drop function if exists public.my_workspace, public.check_item_change, public.remember_what_was_reviewed cascade;


-- ---------- Tables ----------

create table public.workspaces (
  id    uuid primary key default gen_random_uuid(),
  name  text not null
);

-- user_id is the primary key, so one person belongs to exactly one workspace.
create table public.members (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  name          text not null
);

create table public.content_items (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  title         text not null check (title ~ '\S' and length(title) <= 200),
  content_type  text not null check (content_type in ('video', 'audio', 'article')),
  source_url    text not null check (source_url ~* '^https?://\S+$' and length(source_url) <= 2000),
  status        text not null default 'draft'
                check (status in ('draft', 'in_review', 'changes_requested', 'approved')),
  status_by     uuid references public.members (user_id) on delete set null,  -- who made the last status change
  round         int not null default 1,  -- goes up each time the item is submitted again
  version       int not null default 1,  -- goes up on every change, used to catch stale tabs
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.review_notes (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references public.content_items (id) on delete cascade,
  author_id   uuid not null references public.members (user_id) on delete cascade,
  round       int not null,   -- the round this note was written in
  source_url  text not null,  -- the link at that moment, so old feedback still points to what it was about
  body        text not null check (body ~ '\S' and length(body) <= 2000),
  created_at  timestamptz not null default now()
);

create index on public.members (workspace_id);
create index on public.content_items (workspace_id);
create index on public.review_notes (item_id);


-- ---------- Rules for changing an item ----------

-- The server checks these too and gives friendlier errors.
-- This is the last guard, so no other path can skip the workflow.
-- Security definer only so it may call auth.uid(). It still returns the signed-in user.
create function public.check_item_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> old.status and (old.status, new.status) not in (
    ('draft', 'in_review'),
    ('changes_requested', 'in_review'),
    ('in_review', 'approved'),
    ('in_review', 'changes_requested')
  ) then
    raise exception 'An item cannot go from % to %', old.status, new.status using errcode = 'check_violation';
  end if;

  if old.status not in ('draft', 'changes_requested')
     and (new.title, new.content_type, new.source_url) is distinct from (old.title, old.content_type, old.source_url) then
    raise exception 'An item that is % cannot be edited', old.status using errcode = 'check_violation';
  end if;

  if new.status <> old.status then
    new.status_by := auth.uid();  -- taken from the session, so nobody can sign as someone else
  end if;
  if old.status = 'changes_requested' and new.status = 'in_review' then
    new.round := old.round + 1;
  end if;
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end $$;

create trigger check_item_change before update on public.content_items
for each row execute function public.check_item_change();

-- A note remembers the round and the link it was about. The user does not send these.
create function public.remember_what_was_reviewed() returns trigger
language plpgsql set search_path = '' as $$
begin
  select coalesce(new.round, item.round), coalesce(new.source_url, item.source_url)
    into new.round, new.source_url
    from public.content_items item
    where item.id = new.item_id;
  return new;
end $$;

create trigger remember_what_was_reviewed before insert on public.review_notes
for each row execute function public.remember_what_was_reviewed();


-- ---------- Workspace isolation ----------

-- Security definer lets it read members without going through the members policy,
-- which would otherwise call this function again and loop forever.
create function public.my_workspace() returns uuid
language sql stable security definer set search_path = '' as $$
  select workspace_id from public.members where user_id = auth.uid()
$$;

revoke execute on function public.my_workspace from public, anon;
grant execute on function public.my_workspace to authenticated;

alter table public.workspaces    enable row level security;
alter table public.members       enable row level security;
alter table public.content_items enable row level security;
alter table public.review_notes  enable row level security;

create policy "see own workspace" on public.workspaces for select to authenticated
  using (id = (select public.my_workspace()));

create policy "see own teammates" on public.members for select to authenticated
  using (workspace_id = (select public.my_workspace()));

create policy "see own items" on public.content_items for select to authenticated
  using (workspace_id = (select public.my_workspace()));

create policy "add own items" on public.content_items for insert to authenticated
  with check (workspace_id = (select public.my_workspace()));

create policy "change own items" on public.content_items for update to authenticated
  using (workspace_id = (select public.my_workspace()))
  with check (workspace_id = (select public.my_workspace()));

create policy "see notes on own items" on public.review_notes for select to authenticated
  using (item_id in (select id from public.content_items where workspace_id = (select public.my_workspace())));

create policy "add notes to own items" on public.review_notes for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and item_id in (select id from public.content_items where workspace_id = (select public.my_workspace()))
  );


-- ---------- What a signed-in user may touch ----------

-- Start from nothing, then open only the columns the app needs.
-- status is not in the insert list, so every new item has to start as a draft.
revoke all on public.workspaces, public.members, public.content_items, public.review_notes from anon, authenticated;

grant select on public.workspaces, public.members, public.content_items, public.review_notes to authenticated;
grant insert (workspace_id, title, content_type, source_url) on public.content_items to authenticated;
grant update (title, content_type, source_url, status) on public.content_items to authenticated;
grant insert (item_id, author_id, body) on public.review_notes to authenticated;

notify pgrst, 'reload schema';
