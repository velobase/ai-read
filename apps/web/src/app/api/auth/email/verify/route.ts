import { emailRoute } from '@/lib/server/email-http';

export const runtime = 'nodejs';
export const POST = emailRoute('/api/auth/email/verify');
