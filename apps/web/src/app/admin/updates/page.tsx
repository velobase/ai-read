import { UpdatesAdmin } from '@/components/admin/updates-admin';
import { headers } from 'next/headers';
import { AdminSignIn } from '@/components/admin/admin-shell';
import { administrator } from '@/lib/server/admin';
import { previewOperator } from '@/lib/server/preview-operator';

export default async function UpdatesPage() {
  if (!previewOperator(await headers()) && !(await administrator())) return <AdminSignIn />;
  return <UpdatesAdmin />;
}
