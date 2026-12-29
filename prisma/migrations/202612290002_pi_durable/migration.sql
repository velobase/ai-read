BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;
INSERT INTO "StoryModel" (id, "baseUrl", model, parameters)
VALUES ('fiction-embedding', 'https://openrouter.ai/api/v1', 'baai/bge-m3',
        '{"contextWindow":8194,"cost":{"input":0.01,"output":0}}'::jsonb);

-- Only the pre-release local preview had saves. Require its completed Pi import
-- before retiring the old turn table. On a fresh database there are no rows.
ALTER TABLE "StorySession" ADD COLUMN IF NOT EXISTS "conversationId" BIGINT;
ALTER TABLE "StorySession" ALTER COLUMN "conversationId" SET NOT NULL;
CREATE UNIQUE INDEX "StorySession_conversationId_key" ON "StorySession"("conversationId");
CREATE TABLE "StoryEmbedding" (
  "turnId" TEXT NOT NULL,
  model TEXT NOT NULL,
  embedding vector NOT NULL,
  CONSTRAINT "StoryEmbedding_pkey" PRIMARY KEY ("turnId", model)
);
ALTER TABLE "StorySession" DROP COLUMN "headId", DROP COLUMN generating, DROP COLUMN heartbeat;
DROP TABLE "StoryTurn";
COMMIT;
