import { ActivityEntityType } from '@prisma/client';
import { activityTemplates } from '../../src/modules/engagement/activity/activity.templates';

type Builder = (...args: unknown[]) => Record<string, unknown>;

describe('activityTemplates', () => {
  const builders = Object.entries(activityTemplates) as Array<[string, Builder]>;

  it('exposes the builders', () => {
    expect(builders.length).toBeGreaterThanOrEqual(20);
  });

  const argsFor = (name: string): unknown[] => {
    if (name.startsWith('favorite')) return [ActivityEntityType.AD, 'entity-1', 'Some Name'];
    if (name.startsWith('appointment')) return ['entity-1', new Date('2026-01-02T03:04:05Z')];
    return ['entity-1', 'Some Name', 'extra', 'more'];
  };

  it.each(builders)('%s returns a typed, titled entry without a userId', (name, build) => {
    const out = build(...argsFor(name));
    expect(typeof out.type).toBe('string');
    expect(typeof out.title).toBe('string');
    expect((out.title as string).length).toBeGreaterThan(0);
    expect(out).not.toHaveProperty('userId');
    if (out.entityType !== undefined) {
      expect(Object.values(ActivityEntityType)).toContain(out.entityType);
    }
  });

  it.each(builders)('%s is deterministic', (name, build) => {
    expect(build(...argsFor(name))).toEqual(build(...argsFor(name)));
  });

  it('favorite titles depend on the entity type', () => {
    const added = Object.values(ActivityEntityType).map((t) => activityTemplates.favoriteAdded(t, 'x', 'y').title);
    const removed = Object.values(ActivityEntityType).map((t) => activityTemplates.favoriteRemoved(t, 'x', 'y').title);
    expect(new Set(added).size).toBeGreaterThan(1);
    expect(new Set(removed).size).toBeGreaterThan(1);
    expect(activityTemplates.favoriteAdded(ActivityEntityType.STORE, 's', 'n').title).toBe('أضفت متجراً للمفضلة');
    expect(activityTemplates.favoriteRemoved(ActivityEntityType.AD, 'a', 'n').title).toBe('أزلت إعلاناً من المفضلة');
  });

  it('appointment builders use the ISO start as description', () => {
    expect(activityTemplates.appointmentBooked('ap1', new Date('2026-01-02T03:04:05Z'))).toMatchObject({
      entityType: ActivityEntityType.APPOINTMENT, entityId: 'ap1', description: '2026-01-02T03:04:05.000Z',
    });
    expect(activityTemplates.appointmentCancelled('ap1', new Date(0)).title).toBe('تم إلغاء موعد');
  });

  it('ad builders carry the ad id, title as description', () => {
    expect(activityTemplates.adCreated('ad1', 'T')).toMatchObject({
      entityType: ActivityEntityType.AD, entityId: 'ad1', description: 'T',
    });
    expect(activityTemplates.adDeleted('ad1', 'T').title).toBe('تم حذف إعلان');
  });

  it('product and service builders target their entity types', () => {
    expect(activityTemplates.productCreated('p', 'N').entityType).toBe(ActivityEntityType.PRODUCT);
    expect(activityTemplates.serviceCreated('s', 'N').entityType).toBe(ActivityEntityType.SERVICE_LISTING);
  });
});
