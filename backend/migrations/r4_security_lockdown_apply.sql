-- =============================================================================
-- VEL Finance DL — R4 Database Security Lockdown (APPLY, Minimal & Verified)
-- Status: DRAFT ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL
-- Pre-change catalog audit: preserved from 2026-12-29 DL catalog export.
-- Scope: ONLY the verified live DL business objects:
--   - 6 tables (RLS already enabled): app_settings, cashbook, customers,
--     expenses, places, transactions
--   - 10 verified permissive public/anon RLS policies
--   - 5 sequences (including mixed-case quoted names)
--   - 2 reporting functions: get_profit_by_category(), get_profit_summary()
-- Explicitly preserved untouched:
--   - Existing RLS enabled state on all 6 tables
--   - Existing `service_role` grants (never grants ALL on R3 audit table)
--   - `ensure_rls` event trigger and `rls_auto_enable()` helper
--   - Existing default ACLs across owners (no broad cross-owner changes)
-- Note: Future migrations (including R3) must explicitly REVOKE ALL FROM
--   PUBLIC, anon, authenticated and grant only minimum required service_role
--   privileges (R3 already enforces SELECT, INSERT only on financial_operation_keys).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Drop ONLY the 10 verified permissive public/anon RLS policies
DROP POLICY IF EXISTS "allow to insert" ON public.cashbook;
DROP POLICY IF EXISTS "allow to read" ON public.cashbook;

DROP POLICY IF EXISTS "Allow Delete" ON public.customers;
DROP POLICY IF EXISTS "Allow insert for all" ON public.customers;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.customers;

DROP POLICY IF EXISTS "Select" ON public.expenses;
DROP POLICY IF EXISTS "insert" ON public.expenses;

DROP POLICY IF EXISTS "Allow Delete" ON public.transactions;
DROP POLICY IF EXISTS "Allow insert for all" ON public.transactions;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.transactions;

-- 2. Revoke direct PUBLIC/anon/authenticated table privileges on the 6 business tables
--    (Keeps existing RLS and existing service_role grants intact.)
REVOKE ALL ON TABLE public.app_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.cashbook     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.customers    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.expenses     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.places       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.transactions FROM PUBLIC, anon, authenticated;

-- 2b. Explicitly revoke any column-level privileges for PUBLIC/anon/authenticated
DO $$
DECLARE
    v_tbl  text;
    v_cols text;
    v_tables text[] := ARRAY[
        'app_settings',
        'cashbook',
        'customers',
        'expenses',
        'places',
        'transactions'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum)
          INTO v_cols
          FROM pg_attribute a
         WHERE a.attrelid = to_regclass('public.' || v_tbl)
           AND a.attnum > 0
           AND NOT a.attisdropped;

        IF v_cols IS NOT NULL THEN
            EXECUTE format(
                'REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated;',
                v_cols, v_tbl
            );
        END IF;
    END LOOP;
END;
$$;

-- 3. Revoke direct PUBLIC/anon/authenticated privileges on all 5 verified sequences
--    (Double-quoted exact case; keeps existing service_role sequence grants intact.)
REVOKE ALL ON SEQUENCE public."Customers_customer_id_seq" FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public."Transactions_id_seq"       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.cashbook_id_seq             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.expenses_id_seq             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.places_id_seq               FROM PUBLIC, anon, authenticated;

-- 4. Revoke direct PUBLIC/anon/authenticated EXECUTE on the 2 exposed reporting RPCs
--    (Leaves `ensure_rls` event trigger and `rls_auto_enable()` completely intact.)
REVOKE ALL ON FUNCTION public.get_profit_by_category() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_profit_summary()     FROM PUBLIC, anon, authenticated;

-- 5. Transactional post-change verification (aborts atomically on any unexpected access)
DO $$
DECLARE
    v_tbl        text;
    v_seq        text;
    v_role       text;
    v_priv       text;
    v_pol_count  integer;
    v_col_grants integer;
    v_ev_enabled text;
    v_tables text[] := ARRAY[
        'app_settings',
        'cashbook',
        'customers',
        'expenses',
        'places',
        'transactions'
    ];
    v_seqs text[] := ARRAY[
        'public."Customers_customer_id_seq"',
        'public."Transactions_id_seq"',
        'public.cashbook_id_seq',
        'public.expenses_id_seq',
        'public.places_id_seq'
    ];
BEGIN
    -- 5a. All 6 tables must still have RLS enabled & zero anon/authenticated/public policies
    FOREACH v_tbl IN ARRAY v_tables LOOP
        IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.' || v_tbl)) THEN
            RAISE EXCEPTION 'VERIFY_FAILED: RLS is not enabled on public.%', v_tbl;
        END IF;

        SELECT COUNT(*) INTO v_pol_count
          FROM pg_policies p
         WHERE p.schemaname = 'public'
           AND p.tablename = v_tbl
           AND (p.roles && ARRAY['anon', 'authenticated', 'public']::name[]);
        IF v_pol_count > 0 THEN
            RAISE EXCEPTION 'VERIFY_FAILED: % permissive public/anon/authenticated policies remain on public.%', v_pol_count, v_tbl;
        END IF;

        -- 5b. Untrusted roles must have ZERO effective table privileges
        FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
            FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
                IF has_table_privilege(v_role, to_regclass('public.' || v_tbl), v_priv) THEN
                    RAISE EXCEPTION 'VERIFY_FAILED: Role % still has % on public.%', v_role, v_priv, v_tbl;
                END IF;
            END LOOP;
        END LOOP;

        -- 5c. Untrusted roles must have ZERO column-level privileges
        SELECT COUNT(*) INTO v_col_grants
          FROM information_schema.column_privileges cp
         WHERE cp.table_schema = 'public'
           AND cp.table_name = v_tbl
           AND cp.grantee IN ('PUBLIC', 'anon', 'authenticated');
        IF v_col_grants > 0 THEN
            RAISE EXCEPTION 'VERIFY_FAILED: % column-level grants remain for untrusted roles on public.%', v_col_grants, v_tbl;
        END IF;

        -- 5d. Backend service_role must retain CRUD access
        FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
            IF NOT has_table_privilege('service_role', to_regclass('public.' || v_tbl), v_priv) THEN
                RAISE EXCEPTION 'VERIFY_FAILED: Backend service_role is missing % on public.%', v_priv, v_tbl;
            END IF;
        END LOOP;
    END LOOP;

    -- 5e. Sequences denied to untrusted roles and usable by service_role
    FOREACH v_seq IN ARRAY v_seqs LOOP
        FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
            FOREACH v_priv IN ARRAY ARRAY['USAGE', 'SELECT', 'UPDATE'] LOOP
                IF has_sequence_privilege(v_role, v_seq::regclass, v_priv) THEN
                    RAISE EXCEPTION 'VERIFY_FAILED: Role % still has % on sequence %', v_role, v_priv, v_seq;
                END IF;
            END LOOP;
        END LOOP;
        IF NOT has_sequence_privilege('service_role', v_seq::regclass, 'USAGE')
           OR NOT has_sequence_privilege('service_role', v_seq::regclass, 'SELECT') THEN
            RAISE EXCEPTION 'VERIFY_FAILED: Backend service_role missing USAGE/SELECT on sequence %', v_seq;
        END IF;
    END LOOP;

    -- 5f. Reporting RPCs denied to untrusted roles and executable by service_role
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF has_function_privilege(v_role, 'public.get_profit_by_category()', 'EXECUTE') THEN
            RAISE EXCEPTION 'VERIFY_FAILED: Role % still has EXECUTE on get_profit_by_category()', v_role;
        END IF;
        IF has_function_privilege(v_role, 'public.get_profit_summary()', 'EXECUTE') THEN
            RAISE EXCEPTION 'VERIFY_FAILED: Role % still has EXECUTE on get_profit_summary()', v_role;
        END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', 'public.get_profit_by_category()', 'EXECUTE')
       OR NOT has_function_privilege('service_role', 'public.get_profit_summary()', 'EXECUTE') THEN
        RAISE EXCEPTION 'VERIFY_FAILED: Backend service_role missing EXECUTE on reporting RPCs';
    END IF;

    -- 5g. Confirm ensure_rls event trigger remains enabled
    SELECT evtenabled::text INTO v_ev_enabled
      FROM pg_event_trigger
     WHERE evtname = 'ensure_rls';
    IF v_ev_enabled IS DISTINCT FROM 'O' THEN
        RAISE EXCEPTION 'VERIFY_FAILED: ensure_rls event trigger is not enabled (status=%)', v_ev_enabled;
    END IF;
END;
$$;

COMMIT;
