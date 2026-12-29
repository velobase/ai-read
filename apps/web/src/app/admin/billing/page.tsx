import { AdminSignIn } from '@/components/admin/admin-shell';
import { BillingAdmin } from '@/components/admin/billing';
import { administrator } from '@/lib/server/admin';
import './billing.css';

export default async function BillingPage() {
  const actor = await administrator();
  if (!actor) return <AdminSignIn />;
  return <BillingAdmin actor={actor.id} />;
}
