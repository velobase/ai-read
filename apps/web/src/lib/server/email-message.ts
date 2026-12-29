import 'server-only';
import { localeForTag, type Locale } from '@/lib/i18n/config';
import { sendResend } from './delivery-transport';

const messages: Record<Locale, [string, string, string]> = {
  en: [
    'Your sign-in code',
    'Verify your email to enable email sign-in',
    'This code expires in 10 minutes. Never share it. If you did not request it, ignore this email.',
  ],
  'zh-CN': [
    '你的登录验证码',
    '验证邮箱，开启邮箱登录',
    '验证码 10 分钟内有效，请勿告诉他人。如果不是你本人操作，请忽略此邮件。',
  ],
  'zh-TW': [
    '你的登入驗證碼',
    '驗證電子郵件地址以啟用信箱登入',
    '驗證碼 10 分鐘內有效，請勿提供給他人。若非本人操作，請忽略此信。',
  ],
  ja: [
    'ログイン認証コード',
    'メールアドレスを確認してメールログインを有効にする',
    '有効期限は10分です。コードを他人に教えないでください。心当たりがない場合はこのメールを破棄してください。',
  ],
  ko: [
    '로그인 인증 코드',
    '이메일 로그인 설정을 위한 인증 코드',
    '코드는 10분간 유효합니다. 다른 사람에게 알려 주지 마세요. 직접 요청하지 않았다면 이 메일을 무시하세요.',
  ],
  es: [
    'Tu código de acceso',
    'Verifica tu correo para activar el acceso por correo electrónico',
    'El código caduca en 10 minutos. No lo compartas. Si no lo solicitaste, ignora este mensaje.',
  ],
  fr: [
    'Votre code de connexion',
    'Confirmez votre adresse pour activer la connexion par e-mail',
    'Ce code expire dans 10 minutes. Ne le partagez pas. Si vous ne l’avez pas demandé, ignorez ce message.',
  ],
  de: [
    'Dein Anmeldecode',
    'Bestätige deine Adresse für die Anmeldung per E-Mail',
    'Dieser Code ist 10 Minuten gültig. Gib ihn nicht weiter. Falls du ihn nicht angefordert hast, ignoriere diese E-Mail.',
  ],
  pt: [
    'Seu código de acesso',
    'Confirme seu endereço para ativar o acesso por e-mail',
    'O código expira em 10 minutos. Não o compartilhe. Se não o solicitou, ignore este e-mail.',
  ],
  ar: [
    'رمز تسجيل الدخول',
    'أكّد عنوان بريدك لتفعيل تسجيل الدخول بالبريد الإلكتروني',
    'تنتهي صلاحية الرمز خلال 10 دقائق. لا تشاركه مع أحد. إذا لم تطلب الرمز، فتجاهل هذه الرسالة.',
  ],
};

export async function sendEmailCode(
  email: string,
  code: string,
  id: string,
  locale: string,
  bind: boolean,
) {
  const language = localeForTag(locale) ?? 'en';
  const [login, link, note] = messages[language];
  const title = bind ? link : login;
  // Only localized constants and a server-generated number are interpolated into the HTML.
  return sendResend(`bypage-auth/${id}`, {
    from: process.env.AUTH_EMAIL_FROM!,
    to: [email],
    subject: `LIF · ${title}`,
    text: `LIF\n\n${title}\n\n${code}\n\n${note}`,
    html: `<div lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}" style="max-width:440px;margin:auto;padding:32px 24px;color:#233832;font:16px/1.6 system-ui,sans-serif">
      <div style="font:600 24px Georgia,serif">LIF</div>
      <h1 style="font-size:18px;margin:32px 0 12px">${title}</h1>
      <div dir="ltr" style="font-size:34px;font-weight:600;letter-spacing:6px;padding:14px;background:#f1f5f2;border-radius:12px;text-align:center">${code}</div>
      <p style="color:#54645d;font-size:14px">${note}</p></div>`,
  });
}
