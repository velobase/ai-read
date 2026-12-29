import { AdminSignIn } from '@/components/admin/admin-shell';
import { PublicAssets } from '@/components/admin/public-assets';
import { administrator } from '@/lib/server/admin';

export default async function AssetsPage() {
  if (!(await administrator())) return <AdminSignIn />;
  return <PublicAssets />;
}
