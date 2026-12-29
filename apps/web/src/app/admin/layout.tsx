import { cookies } from 'next/headers';
import { AdminShell } from '@/components/admin/admin-shell';
import './admin.css';

export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const preferences = await cookies();
  const appearance = preferences.get('admin-appearance')?.value;

  return (
    <AdminShell
      initialCollapsed={preferences.get('admin-sidebar')?.value === 'collapsed'}
      initialAppearance={appearance === 'light' || appearance === 'dark' ? appearance : 'system'}
    >
      {children}
    </AdminShell>
  );
}
