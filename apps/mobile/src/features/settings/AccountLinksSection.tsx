import type { Href } from 'expo-router';
import type { GlyphName } from '@/components/Icons';
import { pushOnce } from '@/lib/navigation';
import { SettingsGroup, SettingsRow, type SettingsTile } from './SettingsGroup';

type LinkItem = { label: string; description: string; href: Href; icon: GlyphName };

const ACCOUNT_LINKS: LinkItem[] = [
  { label: 'الأمان', description: 'كلمة المرور وحماية الحساب', href: '/security', icon: 'privacy' },
  { label: 'الجلسات', description: 'الأجهزة المسجّل دخولك عليها', href: '/sessions', icon: 'account' },
  { label: 'المستخدمون المحظورون', description: 'إدارة قائمة الحظر', href: '/blocked-users', icon: 'shield' },
  { label: 'إدارة المتجر', description: 'متجرك ومنتجاتك وطلباتك', href: '/my-store', icon: 'store' },
];

const OFFLINE_LINKS: LinkItem[] = [
  { label: 'المحتوى المحفوظ دون اتصال', description: 'الإعلانات والمنتجات والمتاجر التي حفظتها', href: '/saved-offline', icon: 'file' },
  { label: 'التخزين والعمل دون اتصال', description: 'البيانات المحفوظة على الجهاز', href: '/storage', icon: 'package' },
  { label: 'العمليات دون اتصال', description: 'ما ينتظر المزامنة عند عودة الإنترنت', href: '/offline-queue', icon: 'refresh' },
];

function SettingsLinks({ title, links, tile }: { title: string; links: LinkItem[]; tile: SettingsTile }) {
  return (
    <SettingsGroup title={title}>
      {links.map((item) => (
        <SettingsRow
          key={item.label}
          title={item.label}
          description={item.description}
          icon={item.icon}
          tile={tile}
          onPress={() => pushOnce(item.href)}
        />
      ))}
    </SettingsGroup>
  );
}

export function AccountLinksSection() {
  return (
    <>
      <SettingsLinks title="الأمان والحساب" links={ACCOUNT_LINKS} tile="account" />
      <SettingsLinks title="العمل دون اتصال" links={OFFLINE_LINKS} tile="storage" />
    </>
  );
}
