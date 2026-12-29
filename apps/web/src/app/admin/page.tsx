import { CatalogAdmin } from '@/components/admin/catalog-admin';
import { administrator } from '@/lib/server/admin';
import { AdminSignIn } from '@/components/admin/admin-shell';
export default async function Page() {
  if (!(await administrator())) return <AdminSignIn />;
  return <CatalogAdmin />;
}
