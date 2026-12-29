import { AdminSignIn } from '@/components/admin/admin-shell';
import { AuthenticationAdmin } from '@/components/admin/authentication-admin';
import { administrator } from '@/lib/server/admin';
import { readEmailSettings } from '@/lib/server/email-settings';

export default async function AuthenticationPage() {
  if (!(await administrator())) return <AdminSignIn />;
  return <AuthenticationAdmin initial={await readEmailSettings()} />;
}
