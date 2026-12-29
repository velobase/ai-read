'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { disconnectPush } from '@/components/notifications/web-push';
import { signOut } from 'next-auth/react';
import { Dialog, DropdownMenu as Menu } from 'radix-ui';
import {
  ArrowUpRight, Bell, BookOpen, Check, ChevronDown, ChevronRight, ChevronsUpDown, Images, Languages,
  Leaf, LogOut, Menu as MenuIcon, Monitor, Moon, PanelLeft, ReceiptText, Settings2, Shield, WalletCards,
  Smartphone, Sun, X, BookOpenText, KeyRound, ChartNoAxesCombined,
} from 'lucide-react';
import { useIdentity } from '@/components/auth/identity-provider';
import { useI18n } from '@/lib/i18n/provider';
import { useAdminLanguage, type Translate } from './admin-language';

type Appearance = 'system' | 'light' | 'dark';

function navigation(t: Translate) {
  return [
    { href: '/admin', label: t('书城管理', 'Bookstore'), icon: BookOpen },
    { href: '/admin/stories', label: t('AI 续写故事', 'AI Story Continuations'), icon: BookOpenText },
    { href: '/admin/assets', label: t('公共素材', 'Public assets'), icon: Images },
    { href: '/admin/billing', label: t('商品与计费', 'Products & billing'), icon: WalletCards },
    { href: '/admin/orders', label: t('订单管理', 'Orders'), icon: ReceiptText },
    { href: '/admin/outreach', label: t('运营触达', 'Outreach'), icon: Bell },
    { href: '/admin/appsflyer', label: t('广告归因', 'Ad attribution'), icon: ChartNoAxesCombined },
    { href: '/admin/authentication', label: t('登录设置', 'Sign-in settings'), icon: KeyRound },
    { href: '/admin/updates', label: t('应用热更新', 'App updates'), icon: Smartphone },
  ];
}

function currentSection(path:string){
  return path.startsWith('/admin/orders/') ? '/admin/orders' : path;
}

function remember(name: string, value: string) {
  document.cookie = `${name}=${value}; Path=/admin; Max-Age=31536000; SameSite=Lax`;
}

function LanguageMenu() {
  const t = useAdminLanguage();
  const { setLocale, pending, failed, preference } = useI18n();
  const language = t('zh-CN', 'en');
  return (
    <div className="flex items-center gap-2">
      {failed && <span role="alert" className="admin-danger">{t('语言切换失败', 'Language unavailable')}</span>}
      <Menu.Root dir="ltr">
        <Menu.Trigger className="admin-button admin-ghost" disabled={pending} aria-label={t('切换语言', 'Change language')}>
          <Languages size={16} /> {t('简体中文', 'English')} <ChevronDown size={13} />
        </Menu.Trigger>
        <Menu.Content align="end" sideOffset={6} className="admin-menu">
          <Menu.RadioGroup
            value={preference === 'auto' ? 'auto' : language}
            onValueChange={(value) => {
              if (value === 'auto' || value === 'zh-CN' || value === 'en') void setLocale(value);
            }}
          >
            {([['auto', t('跟随系统', 'System default')], ['zh-CN', '简体中文'], ['en', 'English']] as const).map(([value, label]) => (
              <Menu.RadioItem key={value} value={value} lang={value === 'auto' ? language : value}>
                {label}
                <Menu.ItemIndicator className="ms-auto"><Check size={14} /></Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Root>
    </div>
  );
}

type Preferences = { appearance: Appearance; changeAppearance: (appearance: Appearance) => void };

function AccountMenu({ appearance, changeAppearance }: Preferences) {
  const t = useAdminLanguage();
  const { user } = useIdentity();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState(false);
  const name = user ? user.name || user.email : t('外观', 'Appearance');
  const themes = [
    ['light', t('浅色', 'Light'), Sun],
    ['dark', t('深色', 'Dark'), Moon],
    ['system', t('跟随系统', 'System'), Monitor],
  ] as const;
  const title = user ? t('账号与外观', 'Account and appearance') : name;

  async function logout() {
    setSigningOut(true);
    setError(false);
    try {
      await disconnectPush();
      await signOut({ redirectTo: '/me' });
    } catch (cause) {
      console.error('admin.signout', cause);
      setError(true);
      setSigningOut(false);
    }
  }

  return (
    <Menu.Root dir="ltr">
      <Menu.Trigger className="admin-account" aria-label={title} title={title} disabled={signingOut}>
        <span className="admin-avatar">
          {user ? Array.from(name.trim())[0]?.toLocaleUpperCase() : <Settings2 size={17} />}
        </span>
        <span className="admin-sidebar-label grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-medium">{name}</span>
          {user && <span className="admin-subtle truncate">{user.isAdmin ? t('管理员', 'Administrator') : user.email}</span>}
        </span>
        <ChevronsUpDown size={15} className="admin-sidebar-label admin-subtle" />
      </Menu.Trigger>
      <Menu.Content side="top" align="start" sideOffset={8} className="admin-menu">
        {user && <Menu.Label className="truncate">{user.email}</Menu.Label>}
        <Menu.Label>{t('外观', 'Appearance')}</Menu.Label>
        <Menu.RadioGroup value={appearance} onValueChange={(value) => changeAppearance(value as Appearance)}>
          {themes.map(([value, label, Icon]) => (
            <Menu.RadioItem key={value} value={value}>
              <Icon size={15} />{label}
              <Menu.ItemIndicator className="ms-auto"><Check size={14} /></Menu.ItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        {user && (
          <>
            <Menu.Separator />
            <Menu.Item onSelect={() => void logout()}>
              <LogOut size={15} />{t('退出登录', 'Sign out')}
            </Menu.Item>
          </>
        )}
      </Menu.Content>
      {error && <p role="alert" className="admin-danger">{t('退出失败，请重试。', 'Sign-out failed. Try again.')}</p>}
    </Menu.Root>
  );
}

function Sidebar({
  path, onNavigate, ...preferences
}: Preferences & { path: string; onNavigate?: () => void }) {
  const t = useAdminLanguage();
  const brand = t('叶子阅读', 'LeafRead');
  const admin = t('管理后台', 'Administration');
  const bookstore = t('查看书城', 'Open bookstore');
  return (
    <>
      <div className="admin-brand-row">
        <Link className="admin-brand" href="/admin" prefetch={false} onClick={onNavigate} aria-label={brand + ' · ' + admin} title={brand}>
          <span className="admin-mark"><Leaf size={19} /></span>
          <span className="admin-sidebar-label grid">
            <strong>{brand}</strong>
            <span className="admin-subtle">{admin}</span>
          </span>
        </Link>
        {onNavigate && (
          <Dialog.Close className="admin-button admin-ghost admin-icon" aria-label={t('关闭导航', 'Close navigation')}>
            <X size={18} />
          </Dialog.Close>
        )}
      </div>
      <nav aria-label={admin} className="admin-navigation">
        <span className="admin-sidebar-label admin-subtle">{t('工作区', 'Workspace')}</span>
        {navigation(t).map(({ href, label, icon: Icon }) => (
          <Link key={href} className="admin-nav-link" prefetch={false} href={href} onClick={onNavigate}
            aria-current={currentSection(path) === href ? 'page' : undefined} title={label} aria-label={label}>
            <Icon size={17} />
            <span className="admin-sidebar-label">{label}</span>
          </Link>
        ))}
      </nav>
      <footer className="admin-sidebar-footer">
        <Link href="/discover" target="_blank" rel="noreferrer" onClick={onNavigate} className="admin-nav-link"
          aria-label={bookstore} title={bookstore}>
          <ArrowUpRight size={17} /><span className="admin-sidebar-label">{bookstore}</span>
        </Link>
        <AccountMenu {...preferences} />
      </footer>
    </>
  );
}

export function AdminShell({
  children, initialCollapsed, initialAppearance,
}: {
  children: ReactNode;
  initialCollapsed: boolean;
  initialAppearance: Appearance;
}) {
  const path = usePathname();
  const t = useAdminLanguage();
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [appearance, setAppearance] = useState(initialAppearance);
  const [drawer, setDrawer] = useState(false);
  const current = navigation(t).find((item) => item.href === currentSection(path));
  const toggleLabel = collapsed ? t('展开侧栏', 'Expand sidebar') : t('收起侧栏', 'Collapse sidebar');
  const sidebar = {
    path,
    appearance,
    changeAppearance(value: Appearance) {
      setAppearance(value);
      remember('admin-appearance', value);
    },
  };

  useEffect(() => {
    if (!drawer) return;
    const desktop = window.matchMedia('(min-width: 768px)');
    const close = () => setDrawer(false);
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, [drawer]);
  useEffect(() => setDrawer(false), [path]);

  return (
    <div className="admin-shell" data-appearance={appearance} lang={t('zh-CN', 'en')} dir="ltr">
      <a className="admin-skip" href="#admin-main">{t('跳到正文', 'Skip to content')}</a>
      <aside id="admin-sidebar" className="admin-sidebar admin-desktop" data-collapsed={collapsed}>
        <Sidebar {...sidebar} />
      </aside>
      <div className="min-w-0 flex-1">
        <header className="admin-header">
          <button className="admin-button admin-icon admin-ghost admin-desktop" aria-label={toggleLabel} title={toggleLabel}
            aria-expanded={!collapsed} aria-controls="admin-sidebar"
            onClick={() => {
              setCollapsed(!collapsed);
              remember('admin-sidebar', collapsed ? 'expanded' : 'collapsed');
            }}>
            <PanelLeft size={17} />
          </button>
          <Dialog.Root open={drawer} onOpenChange={setDrawer}>
            <Dialog.Trigger className="admin-button admin-icon admin-ghost admin-mobile" aria-label={t('打开导航', 'Open navigation')}>
              <MenuIcon size={19} />
            </Dialog.Trigger>
            <Dialog.Overlay className="admin-overlay" />
            <Dialog.Content className="admin-sidebar admin-drawer" aria-describedby={undefined}>
              <Dialog.Title className="sr-only">{t('后台导航', 'Admin navigation')}</Dialog.Title>
              <Sidebar {...sidebar} onNavigate={() => setDrawer(false)} />
            </Dialog.Content>
          </Dialog.Root>
          <nav className="admin-breadcrumb" aria-label={t('当前位置', 'Breadcrumb')}>
            <span className="admin-desktop">{t('工作区', 'Workspace')}</span>
            <ChevronRight className="admin-desktop" size={13} />
            <span className="truncate" aria-current="page">{current?.label}</span>
          </nav>
          <LanguageMenu />
        </header>
        <main id="admin-main" tabIndex={-1} className="admin-main">{children}</main>
      </div>
    </div>
  );
}

export function AdminSignIn() {
  const t = useAdminLanguage();
  const current = usePathname();
  const path = navigation(t).some((item) => item.href === currentSection(current)) ? current : '/admin';
  return (
    <section className="admin-sign-in">
      <Shield size={26} />
      <h1>{t('需要管理员权限', 'Administrator access required')}</h1>
      <p className="admin-note">
        {t('请使用管理员账号登录叶子阅读。', 'Sign in with your administrator account to manage LeafRead.')}
      </p>
      <div className="admin-actions">
        <Link className="admin-button admin-primary" href={'/login?returnTo=' + encodeURIComponent(path)}>
          {t('登录', 'Sign in')}
        </Link>
        <Link className="admin-button" href="/">{t('返回阅读', 'Back to reading')}</Link>
      </div>
    </section>
  );
}
