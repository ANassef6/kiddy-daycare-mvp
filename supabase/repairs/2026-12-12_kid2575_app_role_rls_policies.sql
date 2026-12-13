-- KID-2575: restore the production app role's permissive RLS policy on the
-- tables that were created after the original `kiddy_app_rw` provisioning.
--
-- Background
-- ----------
-- KID-1177 (supabase/migrations/0040...) enabled RLS on every app table and
-- relies on the app connection being the table OWNER, which is exempt from
-- RLS. Production, however, reaches Postgres through Hyperdrive as the
-- least-privilege role `kiddy_hyperdrive`, which is NOT the owner. Production
-- therefore carries one `kiddy_app_rw` policy per app table:
--
--     CREATE POLICY kiddy_app_rw ON public.<table>
--       FOR ALL TO kiddy_hyperdrive USING (true) WITH CHECK (true);
--
-- Those policies were provisioned out of band for the tables that existed at
-- the time. Tables added by later migrations enable RLS and revoke
-- anon/authenticated, but did not get the `kiddy_app_rw` policy. With RLS on
-- and no permissive policy, `kiddy_hyperdrive` reads zero rows and every
-- INSERT/UPDATE/DELETE fails with:
--
--     ERROR 42501: new row violates row-level security policy for table "<t>"
--
-- That is exactly the KID-2575 report: `role` (migration 0067) read as empty
-- and saving a custom role threw the app error page.
--
-- This repair is idempotent and scoped to projects that actually have the
-- `kiddy_hyperdrive` role, so it is a no-op on staging/local (where the app
-- connects as the DDL-capable owner) and on any Supabase project that does not
-- use the Hyperdrive role.
--
-- Run as the project owner (Supabase SQL editor runs as `postgres`). It is NOT
-- part of the embedded migration list, so no schema_migrations row is written
-- and there is no worker startup ordering risk. It only adds the missing
-- permissive policy; it does not change table grants or RLS enablement.

DO $$
DECLARE
  r RECORD;
  created_count integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kiddy_hyperdrive') THEN
    RAISE NOTICE 'KID-2575: role kiddy_hyperdrive not found here; nothing to repair.';
    RETURN;
  END IF;

  FOR r IN
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND c.relrowsecurity = true
       AND NOT EXISTS (
         SELECT 1
           FROM pg_policies p
          WHERE p.schemaname = 'public'
            AND p.tablename = c.relname
            AND p.policyname = 'kiddy_app_rw'
       )
     ORDER BY c.relname
  LOOP
    EXECUTE format(
      'CREATE POLICY kiddy_app_rw ON public.%I AS PERMISSIVE FOR ALL TO kiddy_hyperdrive USING (true) WITH CHECK (true)',
      r.table_name
    );
    created_count := created_count + 1;
    RAISE NOTICE 'KID-2575: created kiddy_app_rw on public.%', r.table_name;
  END LOOP;

  RAISE NOTICE 'KID-2575: done; % table(s) repaired.', created_count;
END $$;
