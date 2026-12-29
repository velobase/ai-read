import { AdminSignIn } from '@/components/admin/admin-shell';
import { OutreachAdmin } from '@/components/admin/outreach/outreach-admin';
import { administrator } from '@/lib/server/admin';
import './outreach.css';

export default async function OutreachPage() {
  const actor = await administrator();
  if (!actor) return <AdminSignIn />;
  return <OutreachAdmin />;
}
