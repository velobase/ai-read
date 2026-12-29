import { AdminSignIn } from '@/components/admin/admin-shell';
import { OrdersAdmin } from '@/components/admin/orders';
import { administrator } from '@/lib/server/admin';

export default async function OrdersPage() {
  const actor = await administrator();
  if (!actor) return <AdminSignIn />;
  return <OrdersAdmin actor={actor.id} />;
}
