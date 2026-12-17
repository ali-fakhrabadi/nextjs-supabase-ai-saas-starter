-- Runs once, when the database volume is created (supabase/postgres init-scripts phase).
-- Gives the internal Supabase roles the generated password instead of the image defaults.
\set pgpass `echo "$POSTGRES_PASSWORD"`

alter user authenticator with password :'pgpass';
alter user pgbouncer with password :'pgpass';
alter user supabase_auth_admin with password :'pgpass';
alter user supabase_storage_admin with password :'pgpass';
