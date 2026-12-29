import { observedRoute } from '@/logger';
import { handle } from '@/lib/server/outreach/http';

export const POST = observedRoute('api.outreach', handle(false), '/api/outreach');
