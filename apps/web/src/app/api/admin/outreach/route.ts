import { observedRoute } from '@/logger';
import { handle } from '@/lib/server/outreach/http';

export const POST = observedRoute('api.admin.outreach', handle(true), '/api/admin/outreach');
