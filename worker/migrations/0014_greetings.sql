-- Voice greetings from listeners: sent to the bot, approved by an admin, aired between tracks.
create table if not exists greetings (
  track_id text primary key,
  tg_user_id integer not null,
  username text,
  status text not null default 'pending', -- pending | approved | rejected
  created_at text not null,
  decided_at text
);
create index if not exists greetings_user on greetings (tg_user_id, created_at);
