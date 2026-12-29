import { experimental_lock, getWorkflowMetadata, getWritable } from 'workflow';
import {
  generateTurn,
  failTurn,
  rememberTurn,
  type TurnKey,
  type Frame,
} from '@/fiction/generation';

async function write(key: TurnKey) {
  'use step';
  const writer = getWritable<Frame>().getWriter();
  try {
    return await generateTurn(key, getWorkflowMetadata().workflowRunId, (frame) =>
      writer.write(frame),
    );
  } finally {
    writer.releaseLock();
  }
}
write.maxRetries = 0;

async function release(key: TurnKey) {
  'use step';
  await failTurn(key, getWorkflowMetadata().workflowRunId);
}

async function endStream() {
  'use step';
  await getWritable<Frame>().close();
}

async function remember(key: TurnKey) {
  'use step';
  await rememberTurn(key, getWorkflowMetadata().workflowRunId);
}

export async function storyTurn(key: TurnKey) {
  'use workflow';
  try {
    if (!(await write(key))) return;
  } catch (error) {
    await release(key);
    throw error;
  } finally {
    await endStream();
  }
  const slot = await experimental_lock('memory:' + key.saveId);
  try {
    await remember(key);
  } finally {
    await slot.release();
  }
}
