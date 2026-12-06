/**
 * __tests__/unit/lib/sendConversationMessage.test.ts
 * Covers path building per kind, headers (auth/CSRF/op-id), FormData vs JSON
 * bodies, the 202 OFFLINE_QUEUED contract, status-to-Arabic-message mapping
 * and network failure handling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/env', () => ({ getRawApiUrl: () => 'https://api.test' }));
const getCsrfToken = vi.hoisted(() => vi.fn());
vi.mock('@/lib/csrf', () => ({ getCsrfToken }));
const authState = vi.hoisted(() => ({ accessToken: 'tok-123' as string | null }));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: { getState: () => authState },
}));

import { sendConversationMessage } from '@/lib/sendConversationMessage';

const fetchMock = vi.fn();

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  getCsrfToken.mockReset().mockReturnValue('csrf-abc');
  authState.accessToken = 'tok-123';
});
afterEach(() => vi.unstubAllGlobals());

describe('sendConversationMessage request shape', () => {
  it('posts text as JSON to /messages with auth, CSRF and operation id headers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { id: 'm1' } }));
    const result = await sendConversationMessage(
      'conv 1',
      { kind: 'text', payload: { body: 'مرحبا' } as never },
      'op-1',
    );
    expect(result).toEqual({ id: 'm1' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/v1/conversations/conv%201/messages');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer tok-123');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-abc');
    expect(headers.get('X-Offline-Op-Id')).toBe('op-1');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({ body: 'مرحبا' });
  });

  it.each([
    ['image', 'image'],
    ['file', 'file'],
    ['audio', 'audio'],
  ] as const)('posts %s as FormData to /messages/%s with trimmed body and reply id', async (kind, field) => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { id: 'm2' } }));
    const file = new File(['x'], 'att.bin', { type: 'application/octet-stream' });
    await sendConversationMessage('c9', { kind, file, body: '  hi  ', replyToMessageId: 'r1' }, 'op-2');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.test/api/v1/conversations/c9/messages/${kind}`);
    const form = init.body as FormData;
    expect(form.get(field)).toBeInstanceOf(File);
    expect(form.get('body')).toBe('hi');
    expect(form.get('replyToMessageId')).toBe('r1');
    const headers = init.headers as Headers;
    expect(headers.get('Content-Type')).toBeNull();
  });

  it('omits body/replyTo fields when blank and skips auth header when signed out', async () => {
    authState.accessToken = null;
    getCsrfToken.mockReturnValue(null as never);
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { id: 'm3' } }));
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    await sendConversationMessage('c1', { kind: 'image', file, body: '   ' }, 'op-3');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const form = init.body as FormData;
    expect(form.get('body')).toBeNull();
    expect(form.get('replyToMessageId')).toBeNull();
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBeNull();
    expect(headers.get('X-CSRF-Token')).toBeNull();
  });
});

describe('sendConversationMessage responses', () => {
  it('throws OFFLINE_QUEUED with queued flag on 202 queued responses', async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, message: 'saved' }));
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toMatchObject({ statusCode: 202, code: 'OFFLINE_QUEUED', queued: true, message: 'saved' });
  });

  it('uses the default queued message when the server sends none', async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true }));
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toMatchObject({ code: 'OFFLINE_QUEUED', message: 'تم حفظ الرسالة للإرسال عند عودة الاتصال' });
  });

  it.each([
    [401, 'انتهت جلستك، يرجى تسجيل الدخول مجدداً'],
    [403, 'لا تملك صلاحية لهذا الإجراء'],
    [404, 'المحادثة أو الرسالة المطلوبة غير موجودة'],
    [409, 'يوجد تعارض في البيانات'],
    [422, 'تحقق من صحة البيانات المدخلة'],
    [429, 'طلبات كثيرة جداً، يرجى المحاولة لاحقاً'],
    [500, 'خطأ في الخادم، يرجى المحاولة لاحقاً'],
  ])('maps status %i to its Arabic message', async (status, message) => {
    fetchMock.mockResolvedValue(jsonResponse(status, {}));
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toMatchObject({ statusCode: status, message });
  });

  it('keeps a sanitized server message for 400 and forwards the error code', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { code: 'BAD_BODY', message: '<b>حقل مفقود</b>' }),
    );
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toMatchObject({ statusCode: 400, code: 'BAD_BODY', message: 'حقل مفقود' });
  });

  it('throws NETWORK_ERROR with statusCode 0 when fetch itself fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toMatchObject({ statusCode: 0, code: 'NETWORK_ERROR' });
  });

  it('throws when the success payload has no data object', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { something: true }));
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toThrow('استجابة إرسال الرسالة غير صالحة');
  });

  it('tolerates a non-JSON error body', async () => {
    fetchMock.mockResolvedValue(new Response('<html>oops</html>', { status: 502 }));
    await expect(
      sendConversationMessage('c1', { kind: 'text', payload: {} as never }, 'op'),
    ).rejects.toMatchObject({ statusCode: 502, message: 'خطأ في الخادم، يرجى المحاولة لاحقاً' });
  });
});
