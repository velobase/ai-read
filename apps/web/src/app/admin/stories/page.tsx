import { AdminSignIn } from '@/components/admin/admin-shell';
import { StoriesAdmin } from '@/components/admin/stories-admin';
import { administrator } from '@/lib/server/admin';
import { listStories } from '@/lib/server/admin-stories';

export default async function StoriesPage() {
  if (!(await administrator())) return <AdminSignIn />;
  return <StoriesAdmin initial={await listStories()} />;
}
