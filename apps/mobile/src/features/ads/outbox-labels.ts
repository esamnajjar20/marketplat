import { OUTBOX_MAX_ATTEMPTS } from '@/storage/outbox';
import type { OutboxItem } from '@/storage/outbox-manager';

/** تسميات وعناوين عمليات الإعلانات المعلّقة دون اتصال (مفصولة عن app/offline-queue.tsx). */
export function operationLabel(operation: OutboxItem['operation']): string {
    if (operation === 'create-ad')
        return 'إنشاء إعلان';
    if (operation === 'update-ad')
        return 'تعديل إعلان';
    return 'حذف إعلان';
}
export function stateLabel(item: OutboxItem): string {
    if (item.state === 'processing')
        return 'قيد المعالجة';
    if (item.state === 'pending')
        return 'بانتظار المزامنة';
    if (item.state === 'failed') {
        if (item.attempts >= OUTBOX_MAX_ATTEMPTS)
            return 'توقفت المحاولات؛ يلزم تدخل';
        return 'فشلت مؤقتًا — ستُعاد المحاولة';
    }
    return item.state;
}
export function titleFromPayload(item: OutboxItem): string | null {
    try {
        const payload = JSON.parse(item.payloadJson) as {
            title?: unknown;
        };
        return typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : null;
    }
    catch {
        return null;
    }
}
