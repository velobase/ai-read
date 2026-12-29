-- This sorts between the original preview and 002, whose checksum is already deployed locally.
-- Never retire unverified preview content just because numeric conversation IDs have been filled in.
DO $$
BEGIN
  IF to_regclass('public."StoryTurn"') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM "StoryTurn") OR EXISTS (SELECT 1 FROM "StorySession") THEN
    RAISE EXCEPTION 'Legacy fiction data requires an offline export and verified Pi import before retiring the preview tables';
  END IF;
END;
$$;
