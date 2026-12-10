type InboxFilter = 'all' | 'unread' | 'archived';

export function getInboxEmptyCopy(search: string, filter: InboxFilter, sourceFiltered: boolean) {
  if (search.length > 0 && search.length < 3) {
    return { title: 'اكتب ثلاثة أحرف على الأقل', description: 'يبدأ البحث عند كتابة ثلاثة أحرف.' };
  }
  if (search || sourceFiltered) {
    return { title: 'لا توجد محادثات مطابقة', description: 'جرّب عبارة بحث أو مصدرًا آخر.' };
  }
  if (filter === 'unread') return { title: 'لا توجد محادثات غير مقروءة' };
  if (filter === 'archived') return { title: 'لا توجد محادثات في الأرشيف' };
  return { title: 'لا توجد محادثات', description: 'ابدأ مراسلة بائع من صفحة الإعلان أو المنتج.' };
}
