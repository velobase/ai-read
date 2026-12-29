import { observedRoute } from '@/logger';
import { handlers } from '@/lib/server/auth';
import { authConfigured } from '@/lib/server/auth-config';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const unavailable = () => Response.json({ error: '登录服务尚未配置。' }, { status: 503 });
const handleGET = (request: NextRequest) =>
  authConfigured() ? handlers.GET(request) : unavailable();
const handlePOST = (request: NextRequest) =>
  authConfigured() ? handlers.POST(request) : unavailable();

export const GET = observedRoute('api.auth', handleGET, '/api/auth/[...nextauth]');
export const POST = observedRoute('api.auth', handlePOST, '/api/auth/[...nextauth]');
