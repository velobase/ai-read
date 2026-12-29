import type { Prisma } from '@/prisma/generated/client';
import { eraseStoryRuns } from './turns';

// 注销事务已锁定用户，锁定其所有分支，避免后台任务在注销后写回记忆或向量。
export async function eraseAccountStories(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM "StorySave" WHERE "userId" = ${userId} ORDER BY id FOR UPDATE`;
  await eraseStoryRuns(tx, userId);
  // 同一读者所有分支一起删除。回合、行动与建议随后由存档外键级联删除。
  await tx.$executeRaw`
    WITH owned AS (
      SELECT DISTINCT t.id FROM "StoryTurn" t JOIN "StorySave" s ON s.id = t."saveId"
      WHERE s."userId" = ${userId}
    ), vectors AS (
      DELETE FROM "StoryEmbedding" WHERE "turnId" IN (SELECT id FROM owned)
    )
    DELETE FROM "StoryMemory" WHERE "turnId" IN (SELECT id FROM owned)`;
}
