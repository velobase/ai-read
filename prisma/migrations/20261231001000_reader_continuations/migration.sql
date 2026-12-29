BEGIN;

-- Only the reader-owned save stores the book and paragraph anchor. The original
-- text belongs to the first Pi entry, never to a shared or published revision.
ALTER TABLE "StorySave" ADD COLUMN "source" JSONB;

INSERT INTO "Story" ("id", "sort", "cover", "published")
VALUES ('reader-continuation', 0, '', false);
INSERT INTO "StoryRevision" ("id", "storyId", "language", "definition", "published")
VALUES
  ('reader-continuation-zh', 'reader-continuation', 'zh', '{}', false),
  ('reader-continuation-en', 'reader-continuation', 'en', '{}', false);

COMMIT;
