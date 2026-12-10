import * as WebBrowser from 'expo-web-browser';
import { SettingsGroup, SettingsRow } from './SettingsGroup';
import { showToast } from '@/lib/toast';
import { getConfiguredWebUrl } from '@/lib/web-links';
import { pushOnce } from '@/lib/navigation';

/** صفحات المنصة العامة تُفتح من الويب نفسه لتبقى نسخة واحدة. */
const INFO_PAGES = [
  { title: 'سياسة الخصوصية', description: 'كيف نجمع بياناتك ونحميها', path: '/privacy', glyph: 'privacy' },
  { title: 'الشروط والأحكام', description: 'شروط استخدام المنصة', path: '/terms', glyph: 'file' },
  { title: 'عن المنصة', description: 'تعرّف على سوق غزة', path: '/about', glyph: 'info' },
] as const;

function openInfoPage(path: string) {
  void WebBrowser.openBrowserAsync(getConfiguredWebUrl(path)).catch(() => {
    showToast('تعذر فتح الصفحة', 'تحقق من الاتصال وحاول مرة أخرى.', 'error');
  });
}

export function HelpSection() {
  return (
    <>
      <SettingsGroup title="المساعدة والدعم">
        <SettingsRow title="اتصل بنا" description="تواصل مع فريق الدعم" icon="messages" tile="help" onPress={() => openInfoPage('/contact')} />
        <SettingsRow title="بلاغاتي" description="متابعة البلاغات التي أرسلتها" icon="help" tile="help" onPress={() => pushOnce('/my-reports')} />
      </SettingsGroup>
      <SettingsGroup title="معلومات المنصة">
        {INFO_PAGES.map((page) => (
          <SettingsRow
            key={page.path}
            title={page.title}
            description={page.description}
            icon={page.glyph}
            onPress={() => openInfoPage(page.path)}
          />
        ))}
      </SettingsGroup>
    </>
  );
}
