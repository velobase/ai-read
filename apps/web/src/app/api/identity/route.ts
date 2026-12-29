import { observedRoute } from '@/logger';
import { auth } from '@/lib/server/auth';
import { authEnabled, authProviders } from '@/lib/server/auth-config';
import { emailAccess } from '@/lib/server/email-settings';
import { database } from '@/prisma/database';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handleGET() {
  const enabled = authEnabled();
  const [session, email] = await Promise.all([auth(), emailAccess()]);
  const user = session?.user?.id
    ? await database.user.findUnique({
        where: { id: session.user.id },
        select: {
          id: true,
          isAdmin: true,
          name: true,
          email: true,
          image: true,
          bio: true,
          color: true,
          createdAt: true,
        },
      })
    : null;
  return Response.json(
    {
      enabled,
      providers: authProviders(email.loginEnabled),
      emailBindingEnabled: email.bindingEnabled,
      user: user ? { ...user, name: user.name || '读书的人' } : null,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export const GET = observedRoute('api.identity', handleGET, '/api/identity');
