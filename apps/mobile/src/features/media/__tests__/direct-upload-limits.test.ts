import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));

vi.mock('@/api/client', () => ({
  apiRequest,
  getAdaptiveMobileTimeoutMs: () => 1000,
}));
vi.mock('@/lib/connectivity-state', () => ({ getMobileNetworkTier: () => 'normal' }));
vi.mock('expo-file-system/legacy', () => ({ getInfoAsync: vi.fn() }));

const makeAsset = () => ({
  uri: 'file:///img.jpg',
  fileName: 'img.jpg',
  mimeType: 'image/jpeg',
  fileSize: 1024,
});
const makeAssets = (count: number) => Array.from({ length: count }, makeAsset);

afterEach(() => {
  vi.clearAllMocks();
});

describe('uploadMobileImagesDirect image-count limits', () => {
  it('rejects 6 images for requests before any network call (server max is 5)', async () => {
    const { uploadMobileImagesDirect } = await import('../direct-upload.api');
    await expect(uploadMobileImagesDirect(makeAssets(6), 'requests', 'token')).rejects.toThrow('5');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('accepts exactly 5 images for requests (fails later at the mocked network)', async () => {
    apiRequest.mockRejectedValueOnce(new Error('sentinel-network'));
    const { uploadMobileImagesDirect } = await import('../direct-upload.api');
    await expect(uploadMobileImagesDirect(makeAssets(5), 'requests', 'token')).rejects.toThrow('sentinel-network');
  });

  it('accepts 10 images for ads', async () => {
    apiRequest.mockRejectedValueOnce(new Error('sentinel-network'));
    const { uploadMobileImagesDirect } = await import('../direct-upload.api');
    await expect(uploadMobileImagesDirect(makeAssets(10), 'ads', 'token')).rejects.toThrow('sentinel-network');
  });

  it('rejects 11 images for ads before any network call', async () => {
    const { uploadMobileImagesDirect } = await import('../direct-upload.api');
    await expect(uploadMobileImagesDirect(makeAssets(11), 'ads', 'token')).rejects.toThrow('10');
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
