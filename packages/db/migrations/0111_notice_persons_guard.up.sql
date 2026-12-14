-- Rule 1 of docs/signals.md, held by the database at the moment a row is written. Until now only the two notice views
-- judged a stored row by the current cause map: a notice parser of an older build on this schema stored IRIS 13 and 67
-- with the code and the plain message id, hidden by the views but kept in the base table, and a map row added by hand
-- could send a neutral value back to a harmless cause for every row not parsed again.
-- (1) notice_source_persons says of a row's own source values what the board view says of them: a HIM category or a
-- code the current map sends to the neutral class, a HIM category the map does not hold as a cause that involves no
-- person, a delay or quality code the map does not hold (deny by default).
-- (2) A trigger on train_notice refuses such a row unless it is of the neutral kind, on INSERT and on an UPDATE of
-- kind, code or category. An update of other columns (the link pass, a closing time) does not fire it, so rows an older
-- build stored stay as they are, hidden by the views, until their day is parsed again. No stored row is read or
-- changed and no chunk leaves the columnstore. A CHECK constraint cannot do this: on a hypertable with the columnstore
-- TimescaleDB 2.31 checks it against every chunk even when it is added NOT VALID, cannot validate it later, and a
-- CHECK cannot read the map.
-- (3) A trigger on cause_map lets the map only get stricter: no row is updated, deleted or truncated (a changed
-- mapping is a new version), a new version of a value is above every stored one, and a value the current map holds in
-- the persons class (the neutral cause, or for a HIM category no cause) stays in it. A value the map never held may
-- still be added with any cause: that is how the list of causes known to involve no person grows, by a migration.
-- (4) A trigger on cause_code holds the neutral class itself, which every view knows the persons causes by: the row
-- of the neutral cause is never changed or removed and the table is never truncated. The unique index of 0100
-- already lets no second code be neutral.
-- The triggers on cause_map and cause_code fire always, also under session_replication_role = replica. The trigger
-- on train_notice is in the default mode: TimescaleDB 2.31 gives a chunk created later the trigger in that mode
-- whatever the hypertable says, so ENABLE ALWAYS would hold for the chunks of today only. A session in the replica
-- role (a superuser, or a role granted SET on that setting) therefore writes past it, as past every foreign key.
-- Every guard function names its tables with their schema and runs with a search path of its own that puts a
-- session's temporary objects last, so a temporary view or table of the same name cannot stand in for the map. Two
-- writers of one cause map value wait for each other (an advisory lock for the transaction), and a cause map row is
-- taken only at READ COMMITTED, where the second writer sees what the first committed.
-- Every notice parser of an older build is stopped before this migration runs: the database now refuses what such a
-- parser would store.
CREATE FUNCTION notice_source_persons(notice_kind text, iris_code smallint, him_category text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(
    (him_category IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.cause_map_current m JOIN public.cause_code c ON c.cause_code = m.cause_code
        WHERE m.scheme = 'iris_him_category' AND m.source_value = him_category AND NOT c.neutral))
    OR (iris_code IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.cause_map_current m JOIN public.cause_code c ON c.cause_code = m.cause_code
                WHERE m.scheme = 'iris_code' AND m.source_value = iris_code::text AND c.neutral)
       OR (notice_kind IN ('delay_cause', 'quality') AND NOT EXISTS (
             SELECT 1 FROM public.cause_map_current m
              WHERE m.scheme = 'iris_code' AND m.source_value = iris_code::text)))),
    true)
$$;

COMMENT ON FUNCTION notice_source_persons(text, smallint, text) IS 'Whether the current cause map holds a notice with '
  'this kind, IRIS code and HIM category to the neutral class of rule 1 (docs/signals.md), judged as the board view '
  'judges a stored row: a neutral code or category, a category the map does not hold as a cause that involves no '
  'person, a delay or quality code the map does not hold. It reads the map only, never a notice.';

CREATE FUNCTION notice_persons_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM 'neutral' AND public.notice_source_persons(NEW.kind, NEW.code, NEW.category) THEN
    RAISE EXCEPTION 'a notice whose code or HIM category the current cause map does not hold as a cause that involves no person is stored in the neutral class only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notice_persons_guard',
            HINT = 'A notice parser of the current build stores it so; an older build is stopped before migration 0111.';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER notice_persons_guard BEFORE INSERT OR UPDATE OF kind, code, category ON train_notice
  FOR EACH ROW EXECUTE FUNCTION notice_persons_guard();

CREATE FUNCTION cause_map_only_stricter() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  stored_version smallint;
  stored_persons boolean;
  new_persons boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a cause map row is never changed or removed: a changed mapping is a new version of its value'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cause_map_only_stricter';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a cause map row is written at READ COMMITTED only, where a writer sees what the one before it committed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cause_map_only_stricter';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('cause_map'), pg_catalog.hashtext(NEW.scheme || ':' || NEW.source_value));
  SELECT m.map_version, coalesce(c.neutral, m.scheme = 'iris_him_category')
    INTO stored_version, stored_persons
    FROM public.cause_map m LEFT JOIN public.cause_code c ON c.cause_code = m.cause_code
   WHERE m.scheme = NEW.scheme AND m.source_value = NEW.source_value
   ORDER BY m.map_version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NEW.map_version <= stored_version THEN
    RAISE EXCEPTION 'a new version of a cause map value is above every stored one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cause_map_only_stricter';
  END IF;
  SELECT coalesce((SELECT c.neutral FROM public.cause_code c WHERE c.cause_code = NEW.cause_code),
                  NEW.scheme = 'iris_him_category')
    INTO new_persons;
  IF stored_persons AND NOT new_persons THEN
    RAISE EXCEPTION 'a value the cause map holds in the neutral class stays in it in every later version'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cause_map_only_stricter';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER cause_map_only_stricter BEFORE INSERT OR UPDATE OR DELETE ON cause_map
  FOR EACH ROW EXECUTE FUNCTION cause_map_only_stricter();

CREATE TRIGGER cause_map_only_stricter_truncate BEFORE TRUNCATE ON cause_map
  FOR EACH STATEMENT EXECUTE FUNCTION cause_map_only_stricter();

ALTER TABLE cause_map ENABLE ALWAYS TRIGGER cause_map_only_stricter;
ALTER TABLE cause_map ENABLE ALWAYS TRIGGER cause_map_only_stricter_truncate;

CREATE FUNCTION cause_code_neutral_fixed() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'the cause codes are never emptied: every reader of notices knows the persons class by the neutral one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cause_code_neutral_fixed';
  END IF;
  IF OLD.neutral THEN
    RAISE EXCEPTION 'the neutral cause code is never changed or removed: every reader of notices knows the persons class by it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cause_code_neutral_fixed';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER cause_code_neutral_fixed BEFORE UPDATE OR DELETE ON cause_code
  FOR EACH ROW EXECUTE FUNCTION cause_code_neutral_fixed();

CREATE TRIGGER cause_code_neutral_fixed_truncate BEFORE TRUNCATE ON cause_code
  FOR EACH STATEMENT EXECUTE FUNCTION cause_code_neutral_fixed();

ALTER TABLE cause_code ENABLE ALWAYS TRIGGER cause_code_neutral_fixed;
ALTER TABLE cause_code ENABLE ALWAYS TRIGGER cause_code_neutral_fixed_truncate;
