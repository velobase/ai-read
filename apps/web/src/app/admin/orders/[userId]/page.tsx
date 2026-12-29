import { AdminSignIn } from '@/components/admin/admin-shell';
import { OrdersAdmin } from '@/components/admin/orders';
import { administrator } from '@/lib/server/admin';

export default async function CustomerOrders({ params }: { params: Promise<{ userId: string }> }) {
  const actor = await administrator();
  if (!actor) return <AdminSignIn />;
  const { userId } = await params;
  return <OrdersAdmin actor={actor.id} userId={userId} />;
}
