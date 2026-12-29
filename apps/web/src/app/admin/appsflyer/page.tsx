import { AdminSignIn } from '@/components/admin/admin-shell';
import { AppsFlyerAdmin } from '@/components/admin/appsflyer-admin';
import { administrator } from '@/lib/server/admin';
import { readAppsFlyerSettings, appsFlyerStoryOptions } from '@/lib/server/appsflyer-settings';

export default async function AppsFlyerPage() {
  if (!(await administrator())) return <AdminSignIn />;
  const [initial, stories] = await Promise.all([readAppsFlyerSettings(), appsFlyerStoryOptions()]);
  return <AppsFlyerAdmin initial={initial} stories={stories} />;
}
