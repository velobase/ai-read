import { Prisma } from '@/prisma/generated/client';
import { pauseForErasure } from './pi/harness';

type Tx = Prisma.TransactionClient;
type Binding = { id: bigint; saveId: string; revisionId: string; reader: string };

// 仅限经二次验证的删号事务。读取 Pi 绑定也能发现创建过程中断、尚未写入 StorySave 的会话。
async function bindings(tx: Tx, userId: string) {
  const rows = await tx.$queryRaw<Binding[]>`
    SELECT split_part(d.namespace, ':', 2)::bigint AS id,
           r.content::jsonb->>'saveId' AS "saveId", r.content::jsonb->>'revisionId' AS "revisionId",
           r.content::jsonb->>'reader' AS reader
    FROM leaf_fiction.chord_documents d
    JOIN leaf_fiction.chord_revisions r ON r.document_id = d.id
    WHERE d.owner = 'stories' AND d.kind = 'leafread.save' AND d.retired_at IS NULL
      AND d.namespace LIKE 'conversation:%' AND r.kind = 'base'
      AND r.content::jsonb->>'reader' = ${'user:' + userId}`;
  return new Map(rows.map((row) => [row.id, row]));
}

export async function eraseAccountStories(tx: Tx, userId: string, signal: AbortSignal) {
  const saves = await tx.storySave.findMany({ where: { userId } });
  const [table] = await tx.$queryRaw<{ exists: boolean }[]>`
    SELECT to_regclass('leaf_fiction.chord_documents') IS NOT NULL AS "exists"`;
  if (!table.exists) {
    if (saves.length) throw new Error('缺少账号对应的 Pi 存储。');
    return;
  }
  const before = await bindings(tx, userId);
  if (!before.size && !saves.length) return;

  const release = await pauseForErasure(new Set(before.keys()), signal);
  try {
    // 与 chord-postgres 0.7 使用同一把排他锁。事务结束前任何进程都无法重新打开写连接。
    const [lock] = await tx.$queryRaw<{ owned: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended('chord-postgres-owner:leaf_fiction', 0)) AS owned`;
    if (!lock.owned) throw new Error('Pi 写连接尚未释放。');
    const bound = await bindings(tx, userId);
    if (
      !bound.size ||
      saves.some((save) => {
        const b = bound.get(save.conversationId);
        return b?.saveId !== save.id || b.revisionId !== save.revisionId;
      })
    )
      throw new Error('账号存档和 Pi 绑定不一致，已停止清理。');

    const ids = Prisma.join([...bound.keys()]);
    const saveIds = Prisma.join([...bound.values()].map((b) => b.saveId));
    const [check] = await tx.$queryRaw<{ safe: boolean }[]>`
      SELECT (SELECT version = 1 FROM leaf_fiction.chord_postgres_adapter)
        AND (SELECT version = 4 FROM leaf_fiction.chord_store_schema)
        AND (SELECT outbox = 0 FROM leaf_fiction.chord_meta)
        AND NOT EXISTS (SELECT 1 FROM leaf_fiction.chord_outbox)
        AND NOT EXISTS (SELECT 1 FROM "StorySave"
          WHERE "conversationId" IN (${ids}) AND "userId" IS DISTINCT FROM ${userId})
        AND NOT EXISTS (SELECT 1 FROM leaf_fiction."stories:conversations"
          WHERE id NOT IN (${ids}) AND (record::jsonb#>>'{parent,conversationId}')::bigint IN (${ids}))
        AS safe`;
    if (!check.safe) throw new Error('Pi 存储版本或分支归属不符合清理条件。');

    // 只处理本账号完整的分支集合，不改全局分配器和提交序号。任一步失败与账号删除一起回滚。
    await tx.$executeRaw`
      WITH task_ids AS (
        SELECT id FROM leaf_fiction."stories:tasks" WHERE conversation_id IN (${ids})
      ), document_ids AS (
        SELECT id FROM leaf_fiction.chord_documents WHERE owner = 'stories'
          AND (namespace IN (SELECT 'conversation:' || id FROM leaf_fiction."stories:conversations" WHERE id IN (${ids}))
            OR namespace IN (SELECT 'task:' || id FROM task_ids)
            OR (namespace = 'session' AND kind = 'leafread.creation' AND key IN (${saveIds})))
      ), vectors AS (
        DELETE FROM "StoryEmbedding" WHERE "turnId" IN (
          SELECT record::jsonb#>>'{data,turn,id}' FROM leaf_fiction."stories:entries"
          WHERE conversation_id IN (${ids}) AND record::jsonb->>'kind' = 'leafread.turn')
      ), revisions AS (
        DELETE FROM leaf_fiction.chord_revisions WHERE document_id IN (SELECT id FROM document_ids)
      ), documents AS (
        DELETE FROM leaf_fiction.chord_documents WHERE id IN (SELECT id FROM document_ids) RETURNING id
      ), heads AS (
        DELETE FROM leaf_fiction."stories:entry_heads" WHERE conversation_id IN (${ids})
      ), entries AS (
        DELETE FROM leaf_fiction."stories:entries" WHERE conversation_id IN (${ids}) RETURNING id
      ), tasks AS (
        DELETE FROM leaf_fiction."stories:tasks" WHERE id IN (SELECT id FROM task_ids) RETURNING id
      ), submissions AS (
        DELETE FROM leaf_fiction."stories:submissions" WHERE conversation_id IN (${ids}) RETURNING id
      ), conversations AS (
        DELETE FROM leaf_fiction."stories:conversations" WHERE id IN (${ids}) RETURNING id
      )
      DELETE FROM leaf_fiction."stories:record_ids" WHERE id IN (
        SELECT id FROM documents UNION ALL SELECT id FROM entries UNION ALL SELECT id FROM tasks
        UNION ALL SELECT id FROM submissions UNION ALL SELECT id FROM conversations)`;
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
