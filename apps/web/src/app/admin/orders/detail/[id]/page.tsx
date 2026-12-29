import { AdminSignIn } from '@/components/admin/admin-shell';
import { OrderDetails } from '@/components/admin/orders';
import { administrator } from '@/lib/server/admin';

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await administrator();
  if (!actor) return <AdminSignIn />;
  const { id } = await params;
  return <OrderDetails actor={actor.id} id={id} />;
}
