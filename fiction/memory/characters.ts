import { z } from 'zod';

const field = z.string().trim().min(1).nullable();
export const identity = z.object({
  name: field,
  gender: field,
  address: field,
  role: field,
});

export type Profile = Partial<Record<keyof z.infer<typeof identity>, string>>;

export function updateProfile(current: Profile | undefined, next: z.infer<typeof identity>) {
  // 身份只填补明确的空位。临时伪装、传闻和其他名字留在普通记录里。
  const profile = { ...current };
  for (const key of identity.keyof().options) {
    const value = next[key];
    if (value) profile[key] ??= value;
  }
  return profile;
}
