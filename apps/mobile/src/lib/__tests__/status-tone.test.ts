import { describe, expect, it } from 'vitest';
import { statusTone } from '../status-tone';
import { DOMAIN_STATUS_LABELS } from '@marketplat/contracts';
import type { LabelDomain } from '../status-labels';

describe('statusTone', () => {
  it('يصنف الحالات النهائية الإيجابية success', () => {
    expect(statusTone('appointment', 'COMPLETED')).toBe('success');
    expect(statusTone('order', 'DELIVERED')).toBe('success');
    expect(statusTone('request', 'ACCEPTED')).toBe('success');
    expect(statusTone('installment', 'PAID')).toBe('success');
  });

  it('يصنف الإلغاء والرفض والإيقاف danger', () => {
    expect(statusTone('appointment', 'CANCELLED')).toBe('danger');
    expect(statusTone('appointment', 'NO_SHOW')).toBe('danger');
    expect(statusTone('offer', 'DECLINED')).toBe('danger');
    expect(statusTone('store', 'SUSPENDED')).toBe('danger');
    expect(statusTone('store', 'BLOCKED')).toBe('danger');
    expect(statusTone('productAvailability', 'OUT_OF_STOCK')).toBe('danger');
  });

  it('يُبقي الحالات الجارية الفعّالة brand في نطاقات الطلبات والمواعيد', () => {
    expect(statusTone('request', 'OPEN')).toBe('brand');
    expect(statusTone('appointment', 'SCHEDULED')).toBe('brand');
    expect(statusTone('order', 'SHIPPED')).toBe('brand');
    expect(statusTone('serviceRequest', 'IN_PROGRESS')).toBe('brand');
  });

  it('يلوّن ما يحتاج انتباهًا accent ويبقي PENDING هادئًا', () => {
    expect(statusTone('productAvailability', 'LIMITED')).toBe('accent');
    expect(statusTone('installment', 'PARTIAL')).toBe('accent');
    expect(statusTone('request', 'PENDING')).toBe('muted');
  });

  it('يعيد muted للحالات الخاملة والفارغة وغير المعروفة', () => {
    expect(statusTone('request', 'EXPIRED')).toBe('muted');
    expect(statusTone('offer', 'WITHDRAWN')).toBe('muted');
    expect(statusTone('productAvailability', 'IN_STOCK')).toBe('muted');
    expect(statusTone('request', null)).toBe('muted');
    expect(statusTone('request', 'SOME_FUTURE_STATUS')).toBe('muted');
  });

  it('يتعامل مع أحرف صغيرة ويغطي نطاقات العقود دون رمي أخطاء', () => {
    expect(statusTone('request', 'open')).toBe('brand');
    for (const [domain, labels] of Object.entries(DOMAIN_STATUS_LABELS)) {
      for (const key of Object.keys(labels)) {
        expect(['brand', 'success', 'danger', 'muted', 'accent']).toContain(
          statusTone(domain as LabelDomain, key),
        );
      }
    }
  });
});
