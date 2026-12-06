/**
 * Unit tests for the conversation message sender.
 * Place under: frontend/__tests__/lib/sendConversationMessage.test.ts
 * Run: npx vitest run __tests__/lib/sendConversationMessage.test.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockToken = vi.hoisted(() => ({ value: 'tok-abc' as string | null }));

vi.mock('@/lib/csrf', () => ({ getCsrfToken: () => 'csrf-123' }));
vi.mock('@/lib/env', () => ({ getRawApiUrl: () => 'https://api.test' }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: { getState: () => ({ accessToken: mockToken.value }) },
}));

import { sendConversationMessage } from '@/lib/sendConversationMessage';

const okMessage = { id: 'm1', body: 'hi' };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  mockToken.value = 'tok-abc';
});

describe('request shape', () => {
  it('POSTs text messages as JSON with auth, CSRF and the operation id header', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(201, { data: okMessage }));
    const result = await sendConversationMessage('conv 1', { kind: 'text', payload: { body: 'مرحبا' } as never }, 'op-1');
    expect(result).toEqual(okMessage);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.test/api/v1/conversations/conv%201/messages');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('include');
    const headers = init?.headers as Headers;
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Authorization')).toBe('Bearer tok-abc');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-123');
    expect(headers.get('x-offline-op-id')).toBe('op-1');
    expect(init?.body).toBe(JSON.stringify({ body: 'مرحبا' }));
  });

  it('omits the Authorization header when signed out', async () => {
    mockToken.value = null;
    vi.mocked(fetch).mockResolvedValue(jsonResponse(201, { data: okMessage }));
    await sendConversationMessage('c1', { kind: 'text', payload: { body: 'x' } as never });
    const headers = vi.mocked(fetch).mock.calls[0][1]?.headers as Headers;
    expect(headers.get('Authorization')).toBeNull();
  });

  it('POSTs image uploads as FormData to the /image suffix', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(201, { data: okMessage }));
    const file = new File(['img'], 'a.jpg', { type: 'image/jpeg' });
    await sendConversationMessage('c1', { kind: 'image', file, body: ' كابشن ', replyToMessageId: 'm0' });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.test/api/v1/conversations/c1/messages/image');
    const form = init?.body as FormData;
    expect(form.get('image')).toBeInstanceOf(File);
    expect(form.get('body')).toBe('كابشن');
    expect(form.get('replyToMessageId')).toBe('m0');
  });

  it('POSTs audio to /audio and file to /file without a blank body field', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(201, { data: okMessage }));
    const file = new File(['x'], 'a.ogg');
    await sendConversationMessage('c1', { kind: 'audio', file });
    expect(vi.mocked(fetch).mock.calls[0][0]).toContain('/messages/audio');
    let form = vi.mocked(fetch).mock.calls[0][1]?.body as FormData;
    expect(form.get('audio')).toBeInstanceOf(File);
    expect(form.get('body')).toBeNull();

    vi.mocked(fetch).mockResolvedValue(jsonResponse(201, { data: okMessage }));
    await sendConversationMessage('c1', { kind: 'file', file });
    expect(vi.mocked(fetch).mock.calls[1][0]).toContain('/messages/file');
    form = vi.mocked(fetch).mock.calls[1][1]?.body as FormData;
    expect(form.get('file')).toBeInstanceOf(File);
  });
});

describe('response handling', () => {
  it('returns the data payload on success', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(200, { data: okMessage }));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).resolves.toEqual(okMessage);
  });

  it('throws OFFLINE_QUEUED on a 202 queued response', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(202, { queued: true, message: 'سيتم الإرسال لاحقًا' }));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).rejects.toMatchObject({
      statusCode: 202,
      code: 'OFFLINE_QUEUED',
      queued: true,
      message: 'سيتم الإرسال لاحقًا',
    });
  });

  it('maps HTTP errors to Arabic status messages and strips HTML', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(401, { message: '<b>unauthorized</b>' }));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).rejects.toMatchObject({
      statusCode: 401,
      message: 'انتهت جلستك، يرجى تسجيل الدخول مجدداً',
    });
  });

  it('keeps the server message and code for unmapped statuses', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(418, { message: '<i>teapot</i>', code: 'TEAPOT' }));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).rejects.toMatchObject({
      statusCode: 418,
      message: 'teapot',
      code: 'TEAPOT',
    });
  });

  it('uses a generic server message for 5xx', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(500, { message: 'db exploded' }));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).rejects.toMatchObject({
      statusCode: 500,
      message: 'خطأ في الخادم، يرجى المحاولة لاحقاً',
    });
  });

  it('throws NETWORK_ERROR when fetch rejects', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('failed to fetch'));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).rejects.toMatchObject({
      statusCode: 0,
      code: 'NETWORK_ERROR',
    });
  });

  it('throws when the success body has no data object', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(200, { nope: true }));
    await expect(sendConversationMessage('c1', { kind: 'text', payload: {} as never })).rejects.toThrow('استجابة إرسال الرسالة غير صالحة');
  });
});
