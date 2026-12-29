BEGIN;
LOCK TABLE "Story", "StorySession" IN ACCESS EXCLUSIVE MODE;

CREATE TABLE "StoryRevision" (
    "id" TEXT PRIMARY KEY,
    "storyId" TEXT NOT NULL REFERENCES "Story"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "language" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX "StoryRevision_storyId_language_key"
    ON "StoryRevision" ("storyId", "language") WHERE "published" = true;

-- 同一部作品、同一语言、完全相同的设定才共用版本。旧存档独有的版本仍然可读。
WITH definitions AS (
    SELECT s."id" AS "storyId", e.key AS "language", e.value AS "definition", true AS "published"
    FROM "Story" s CROSS JOIN LATERAL jsonb_each(s."editions") e
    UNION ALL
    SELECT "storyId", "language", "definition", false FROM "StorySession"
)
INSERT INTO "StoryRevision" ("id", "storyId", "language", "definition", "published")
SELECT gen_random_uuid()::text, "storyId", "language", "definition", bool_or("published")
FROM definitions GROUP BY "storyId", "language", "definition";

-- 发布只切换当前版本，已有版本的内容和归属永久固定。
CREATE FUNCTION "rejectStoryRevisionEdit"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'StoryRevision % is immutable. Publish a new revision instead.', OLD."id";
END;
$$;
CREATE TRIGGER "StoryRevision_immutable"
BEFORE UPDATE ON "StoryRevision" FOR EACH ROW
WHEN ((OLD."id", OLD."storyId", OLD."language", OLD."definition")
      IS DISTINCT FROM (NEW."id", NEW."storyId", NEW."language", NEW."definition"))
EXECUTE FUNCTION "rejectStoryRevisionEdit"();

ALTER TABLE "StorySession" RENAME TO "StorySave";
ALTER TABLE "StorySave" ADD COLUMN "revisionId" TEXT;
UPDATE "StorySave" s SET "revisionId" = r."id"
FROM "StoryRevision" r
WHERE r."storyId" = s."storyId" AND r."language" = s."language" AND r."definition" = s."definition";

-- 任何未匹配的存档都会中止整个事务，原定义不会被删除。
ALTER TABLE "StorySave" ALTER COLUMN "revisionId" SET NOT NULL;
ALTER TABLE "StorySave" ADD CONSTRAINT "StorySave_revisionId_fkey"
    FOREIGN KEY ("revisionId") REFERENCES "StoryRevision"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "StorySave_revisionId_idx" ON "StorySave" ("revisionId");
ALTER TABLE "StorySave" RENAME CONSTRAINT "StorySession_pkey" TO "StorySave_pkey";
ALTER TABLE "StorySave" RENAME CONSTRAINT "StorySession_userId_fkey" TO "StorySave_userId_fkey";
ALTER TABLE "StorySave" RENAME CONSTRAINT "StorySession_owner_check" TO "StorySave_owner_check";
ALTER INDEX "StorySession_conversationId_key" RENAME TO "StorySave_conversationId_key";
ALTER INDEX "StorySession_userId_updatedAt_idx" RENAME TO "StorySave_userId_updatedAt_idx";
ALTER INDEX "StorySession_guestHash_updatedAt_idx" RENAME TO "StorySave_guestHash_updatedAt_idx";
ALTER TABLE "StorySave" DROP COLUMN "storyId", DROP COLUMN "language", DROP COLUMN "definition";
ALTER TABLE "Story" DROP COLUMN "editions";
COMMIT;
