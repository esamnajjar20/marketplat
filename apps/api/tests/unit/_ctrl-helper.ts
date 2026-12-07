export const DEF: any = { items: [], meta: {}, data: [], total: 0 };
const inner = () => {
  const cache: Record<string, jest.Mock> = {};
  return new Proxy({}, {
    get: (_t, k: string) => {
      if (k === '__esModule') return false;
      if (k === 'then') return undefined;
      if (k === '__fns') return cache;
      return (cache[k] ??= jest.fn(() => DEF));
    },
  }) as any;
};
export const schemaMock = () => {
  const cache: Record<string, any> = {};
  return new Proxy({}, {
    get: (_t, k: string) => {
      if (k === '__esModule') return false;
      return (cache[k] ??= { parse: jest.fn((x: any) => x) });
    },
  }) as any;
};
export const mkRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  res.send = jest.fn(() => res);
  res.end = jest.fn(() => res);
  res.setHeader = jest.fn(() => res);
  res.set = jest.fn(() => res);
  return res;
};

export const lazyMock = () => {
  const top: Record<string, any> = {};
  return new Proxy({}, {
    get: (_t, k: string) => {
      if (k === '__esModule') return false;
      if (k === '__top') return top;
      return (top[k] ??= inner());
    },
  }) as any;
};
