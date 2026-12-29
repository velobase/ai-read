import 'server-only';
import { auth } from './auth';
import { database } from '@/prisma/database';

export async function administrator() {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await database.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, isAdmin: true },
  });
  return user?.isAdmin ? user : null;
}
