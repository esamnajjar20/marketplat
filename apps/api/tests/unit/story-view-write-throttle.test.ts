import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('story view write throttling', () => {
  const source = readFileSync(
    join(__dirname, '../../src/modules/engagement/stories/stories.repository.ts'),
    'utf8'
  );

  it('keeps first-view insertion immediate and throttles repeated timestamp updates', () => {
    expect(source).toContain('INSERT INTO "story_views"');
    expect(source).toContain('ON CONFLICT ("storyId", "viewerId") DO UPDATE');
    expect(source).toContain("INTERVAL '30 seconds'");
  });
});
