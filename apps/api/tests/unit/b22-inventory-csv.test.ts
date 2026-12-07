/** Coverage batch 22: products-inventory-csv parser edge cases + Go result validation. */
jest.mock('../../src/config/prisma', () => ({ prisma: { product: { findMany: jest.fn() } } }));
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({ requireStoreAccessForProducts: jest.fn() }));
jest.mock('../../src/modules/commerce/products/products.service', () => ({ productsService: { updateProduct: jest.fn() } }));
const go: { opts: any; override?: (o: any) => Promise<unknown> } = { opts: null };
jest.mock('../../src/shared/go-worker/requestJsonWithFallback', () => ({
  requestJsonWithGoFallback: jest.fn(async (o: any) => { go.opts = o; return go.override ? go.override(o) : o.runExpressFallback(); }),
}));

import { prisma } from '../../src/config/prisma';
import { requireStoreAccessForProducts } from '../../src/modules/commerce/stores/store-members.service';
import { productsService } from '../../src/modules/commerce/products/products.service';
import { importProductInventoryCsv as imp, streamStoreProductsCsv as stream } from '../../src/modules/commerce/products/products-inventory-csv';
import { AppError } from '../../src/shared/errors/AppError';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';

const findMany = (prisma as any).product.findMany as jest.Mock;
const upd = (productsService as any).updateProduct as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks(); go.override = undefined;
  (requireStoreAccessForProducts as jest.Mock).mockResolvedValue({ id: 's1' });
  findMany.mockReset().mockImplementation(async (a: any) => (a.where.id?.in ?? []).map((id: string) => ({ id })));
  upd.mockReset().mockResolvedValue({});
});

const code = async (csv: string) => { const e: any = await imp('u1', 's1', csv).catch(x => x); return e?.code ?? e; };
const H = 'productId,price,stockQuantity\r\n';

describe('csv shape errors', () => {
  it.each([
    ['empty', '', 'PRODUCT_IMPORT_SIZE_LIMIT'],
    ['unterminated quote', 'productId\n"abc', 'PRODUCT_IMPORT_INVALID_CSV'],
    ['junk after closing quote', 'productId\n"abc"x', 'PRODUCT_IMPORT_INVALID_CSV'],
    ['quote inside unquoted field', 'productId\nab"c', 'PRODUCT_IMPORT_INVALID_CSV'],
    ['unsupported header', 'productId,secret\np1,1', 'PRODUCT_IMPORT_INVALID_HEADER'],
    ['duplicate header', 'productId,price,price\np1,1,1', 'PRODUCT_IMPORT_INVALID_HEADER'],
    ['blank header column', 'productId,\np1,', 'PRODUCT_IMPORT_INVALID_HEADER'],
    ['no productId column', 'price\n1', 'PRODUCT_IMPORT_PRODUCT_ID_REQUIRED'],
    ['too many columns', Array.from({ length: 17 }, (_, i) => 'c' + i).join(',') + '\n', 'PRODUCT_IMPORT_INVALID_CSV'],
    ['header only', 'productId,price\n', 'PRODUCT_IMPORT_EMPTY'],
    ['blank rows only', 'productId,price\n,\n  ,  \n', 'PRODUCT_IMPORT_EMPTY'],
    ['wrong column count', H + 'p1,1\r\n', 'PRODUCT_IMPORT_INVALID_ROW'],
    ['empty productId', 'productId,price\n ,5', 'PRODUCT_IMPORT_INVALID_PRODUCT_ID'],
    ['overlong productId', `productId,price\n${'x'.repeat(129)},5`, 'PRODUCT_IMPORT_INVALID_PRODUCT_ID'],
    ['duplicate productId', 'productId,price\np1,5\np1,6', 'PRODUCT_IMPORT_DUPLICATE_PRODUCT'],
    ['no editable values', 'productId,name\np1,Shoe', 'PRODUCT_IMPORT_NO_CHANGES'],
    ['price zero', 'productId,price\np1,0', 'PRODUCT_IMPORT_INVALID_AMOUNT'],
    ['price negative', 'productId,price\np1,-3', 'PRODUCT_IMPORT_INVALID_AMOUNT'],
    ['price not a number', 'productId,price\np1,abc', 'PRODUCT_IMPORT_INVALID_AMOUNT'],
    ['price too big', 'productId,price\np1,100000000', 'PRODUCT_IMPORT_INVALID_AMOUNT'],
    ['price 3 decimals', 'productId,price\np1,1.005', 'PRODUCT_IMPORT_INVALID_AMOUNT'],
    ['stock not integer', 'productId,stockQuantity\np1,1.5', 'PRODUCT_IMPORT_INVALID_QUANTITY'],
    ['stock negative', 'productId,stockQuantity\np1,-1', 'PRODUCT_IMPORT_INVALID_QUANTITY'],
    ['stock too big', 'productId,stockQuantity\np1,1000001', 'PRODUCT_IMPORT_INVALID_QUANTITY'],
    ['wholesale price without qty', 'productId,wholesalePrice\np1,5', 'PRODUCT_IMPORT_WHOLESALE_PAIR_REQUIRED'],
    ['wholesale qty without price', 'productId,wholesaleMinQty,price\np1,5,9', 'PRODUCT_IMPORT_WHOLESALE_PAIR_REQUIRED'],
    ['wholesale qty zero', 'productId,wholesalePrice,wholesaleMinQty\np1,5,0', 'PRODUCT_IMPORT_INVALID_QUANTITY'],
    ['discount >= price', 'productId,price,discountPrice\np1,10,10', 'PRODUCT_IMPORT_INVALID_DISCOUNT'],
  ])('%s', async (_n, csv, expected) => {
    expect(await code(csv)).toBe(expected);
    expect(upd).not.toHaveBeenCalled();
  });
  it('rejects a csv over 1MiB', async () => {
    expect(await code('a'.repeat((1 << 20) + 1))).toBe('PRODUCT_IMPORT_SIZE_LIMIT');
  });
  it('rejects NUL in productId', async () => {
    expect(await code('productId,price\np' + String.fromCharCode(0) + 'q,5')).toBe('PRODUCT_IMPORT_INVALID_PRODUCT_ID');
  });
  it('rejects more than 250 rows', async () => {
    const rows = Array.from({ length: 251 }, (_, i) => `p${i},5`).join('\n');
    expect(await code('productId,price\n' + rows)).toBe('PRODUCT_IMPORT_ROW_LIMIT');
  });
  it('accepts exactly 250 rows', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => `p${i},5`).join('\n');
    const r = await imp('u1', 's1', 'productId,price\n' + rows);
    expect(r.totalRows).toBe(250); expect(r.updatedRows).toBe(250);
  });
});

describe('csv parsing success paths', () => {
  it('handles BOM, header case/underscore/space variants, CRLF, quoted fields with commas/quotes/newlines', async () => {
    const csv = '\uFEFFProduct_ID, Discount Price ,PRICE,Wholesale-Price,wholesaleMinQty,Stock Quantity,name\r\n' +
      '"p,1",5,10,4,3,7,"Shoe ""X""\nline"\r\n';
    const r = await imp('u1', 's1', csv);
    expect(r.updatedRows).toBe(1);
    expect(upd).toHaveBeenCalledWith('u1', 'p,1', { price: 10, discountPrice: 5, wholesalePrice: 4, wholesaleMinQty: 3, stockQuantity: 7 });
  });
  it('allows spaces/tabs between a closing quote and the delimiter', async () => {
    const r = await imp('u1', 's1', 'productId,price\n"p1"  \t,5');
    expect(r.updatedRows).toBe(1);
  });
  it('last row without a trailing newline, and lone CR / LF row separators', async () => {
    const r = await imp('u1', 's1', 'productId,price\rp1,5\np2,6');
    expect(r.totalRows).toBe(2);
  });
  it('skips fully blank rows but keeps numbering for later rows', async () => {
    upd.mockRejectedValueOnce(new Error('x'));
    const r = await imp('u1', 's1', 'productId,price\np1,5\n,\np2,6');
    expect(r.failures[0].rowNumber).toBe(2);
    expect(r.updatedRows).toBe(1);
  });
  it('stock 0 is a valid editable value', async () => {
    await imp('u1', 's1', 'productId,stockQuantity\np1,0');
    expect(upd).toHaveBeenCalledWith('u1', 'p1', { stockQuantity: 0 });
  });
  it('accepts two-decimal prices', async () => {
    await imp('u1', 's1', 'productId,price\np1,12.34');
    expect(upd).toHaveBeenCalledWith('u1', 'p1', { price: 12.34 });
  });
});

describe('import orchestration', () => {
  it.each([[''], ['x'.repeat(129)]])('rejects invalid store ref %j', async ref => {
    const e: any = await imp('u1', ref, H + 'p1,1,1').catch(x => x);
    expect(e.code).toBe('PRODUCT_IMPORT_STORE_REQUIRED');
    expect(requireStoreAccessForProducts).not.toHaveBeenCalled();
  });
  it('checks manageProducts access for the given store ref', async () => {
    await imp('u1', 'my-slug', H + 'p1,1,1');
    expect(requireStoreAccessForProducts).toHaveBeenCalledWith('u1', 'manageProducts', 'my-slug');
  });
  it('rejects the whole file when any product is outside the store (nothing updated), listing row numbers', async () => {
    findMany.mockResolvedValue([{ id: 'p1' }]);
    const e: any = await imp('u1', 's1', H + 'p1,1,1\r\np2,1,1\r\np3,1,1').catch(x => x);
    expect(e).toBeInstanceOf(BadRequestError);
    expect(e.code).toBe('PRODUCT_IMPORT_PRODUCTS_OUTSIDE_STORE');
    expect(JSON.stringify(e.details ?? e.meta ?? e.data ?? {})).toContain('[3,4]');
    expect(upd).not.toHaveBeenCalled();
    expect(findMany.mock.calls[0][0].where).toMatchObject({ storeId: 's1', status: { not: 'DELETED' } });
  });
  it('collects per-row failures: operational errors keep their (truncated) message, others are generic', async () => {
    const op = new AppError('x'.repeat(300), 400, 'E');
    upd.mockRejectedValueOnce(op).mockRejectedValueOnce(new Error('secret db detail')).mockResolvedValueOnce({});
    const r = await imp('u1', 's1', H + 'p1,1,1\r\np2,1,1\r\np3,1,1');
    expect(r).toMatchObject({ storeId: 's1', totalRows: 3, updatedRows: 1, failedRows: 2 });
    expect(r.failures[0].message).toHaveLength(240);
    expect(r.failures[1]).toEqual({ rowNumber: 3, productId: 'p2', message: 'The product could not be updated. Check the product state and try again.' });
  });
  it('a non-operational AppError is not leaked', async () => {
    const e = new AppError('internal detail', 500, 'E'); (e as any).isOperational = false;
    upd.mockRejectedValueOnce(e);
    const r = await imp('u1', 's1', H + 'p1,1,1');
    expect(r.failures[0].message).toContain('could not be updated');
  });
});

describe('Go parse result validation', () => {
  const validate = async (value: unknown) => {
    go.override = async o => (o.validateResult(value) ? 'valid' : 'invalid');
    findMany.mockResolvedValue([]);
    await imp('u1', 's1', H + 'p1,1,1').catch(() => undefined);
    return (go.opts.validateResult as (v: unknown) => boolean)(value);
  };
  const row = (o: any = {}) => ({ rowNumber: 2, productId: 'p1', price: 5, ...o });
  const ok = (rows: any[]) => ({ totalRows: rows.length, rows });
  it('accepts a well-formed result and calls the right endpoint', async () => {
    expect(await validate(ok([row()]))).toBe(true);
    expect(go.opts).toMatchObject({ jobName: 'product-inventory-csv-parse', path: '/internal/imports/products/inventory/parse', timeoutMs: 8000 });
    expect(go.opts.body.csv).toContain('productId');
  });
  it.each([
    ['null', null], ['string', 'x'], ['non-integer total', { totalRows: 1.5, rows: [row()] }], ['rows not array', { totalRows: 1, rows: 'x' }],
    ['total mismatch', { totalRows: 2, rows: [row()] }], ['no rows', ok([])], ['too many rows', ok(Array.from({ length: 251 }, (_, i) => row({ productId: 'p' + i })))],
    ['null row', ok([null])], ['row number < 2', ok([row({ rowNumber: 1 })])], ['non-integer row number', ok([row({ rowNumber: 2.5 })])],
    ['non-string id', ok([row({ productId: 5 })])], ['empty id', ok([row({ productId: '' })])], ['long id', ok([row({ productId: 'x'.repeat(129) })])],
    ['duplicate ids', ok([row(), row({ rowNumber: 3 })])],
    ['zero price', ok([row({ price: 0 })])], ['NaN price', ok([row({ price: NaN })])], ['huge price', ok([row({ price: 1e9 })])], ['3-decimal price', ok([row({ discountPrice: 1.005, price: 9 })])],
    ['float stock', ok([row({ stockQuantity: 1.5 })])], ['negative stock', ok([row({ stockQuantity: -1 })])], ['wholesale qty 0', ok([row({ wholesalePrice: 5, wholesaleMinQty: 0 })])],
    ['huge qty', ok([row({ stockQuantity: 2_000_000 })])],
    ['discount >= price', ok([row({ price: 5, discountPrice: 5 })])],
    ['wholesale pair broken', ok([row({ wholesalePrice: 5 })])],
  ])('rejects %s', async (_n, v) => {
    expect(await validate(v)).toBe(false);
  });
  it('accepts stock 0 and a complete wholesale pair', async () => {
    expect(await validate(ok([row({ stockQuantity: 0, wholesalePrice: 4, wholesaleMinQty: 2 })]))).toBe(true);
  });
  it('uses the Go result when valid (express parser not run)', async () => {
    go.override = async () => ({ totalRows: 1, rows: [{ rowNumber: 2, productId: 'p1', stockQuantity: 3 }] });
    const r = await imp('u1', 's1', 'ignored not even csv');
    expect(upd).toHaveBeenCalledWith('u1', 'p1', { stockQuantity: 3 });
    expect(r.updatedRows).toBe(1);
  });
});

describe('streamStoreProductsCsv', () => {
  const prod = (id: string, o: any = {}) => ({ id, name: 'N', price: 1, discountPrice: null, wholesalePrice: null, wholesaleMinQty: null, availability: 'IN_STOCK', stockQuantity: 2, views: 3, createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-02T00:00:00Z'), category: { name: 'Cat', nameAr: 'فئة' }, ...o });
  const collect = async () => { const out: string[] = []; for await (const c of stream('s1')) out.push(c); return out; };
  it('yields BOM header then rows; empty store -> header only', async () => {
    findMany.mockResolvedValue([]);
    const out = await collect();
    expect(out).toHaveLength(1);
    expect(out[0].startsWith('\uFEFFproductId,name,category')).toBe(true);
  });
  it('prefers the Arabic category name, falls back to English, and formats ISO dates', async () => {
    findMany.mockResolvedValueOnce([prod('a'), prod('b', { category: { name: 'Eng', nameAr: '' } })]);
    const out = await collect();
    expect(out[1]).toBe('a,N,فئة,1,,,,IN_STOCK,2,3,2026-01-01T00:00:00.000Z,2026-01-02T00:00:00.000Z\r\n');
    expect(out[2]).toContain(',Eng,');
  });
  it('neutralises spreadsheet formula injection and quotes special characters', async () => {
    findMany.mockResolvedValueOnce([prod('a', { name: '=SUM(A1)' }), prod('b', { name: '+1' }), prod('c', { name: '@x' }), prod('d', { name: '-5' }), prod('e', { name: 'a,"b"\nc' }), prod('f', { name: '\tx' }), prod('g', { name: '  =x' })]);
    const out = (await collect()).slice(1);
    expect(out[0]).toContain(",'=SUM(A1),"); expect(out[1]).toContain(",'+1,"); expect(out[2]).toContain(",'@x,"); expect(out[3]).toContain(",'-5,");
    expect(out[4]).toContain('"a,""b""\nc"');
    expect(out[5]).toContain(",'\tx,");
    expect(out[6]).toContain(",'  =x,");
  });
  it('pages by cursor in batches of 500 until a short page', async () => {
    const page = Array.from({ length: 500 }, (_, i) => prod('p' + String(i).padStart(3, '0')));
    findMany.mockResolvedValueOnce(page).mockResolvedValueOnce([prod('zlast')]);
    const out = await collect();
    expect(out).toHaveLength(1 + 501);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0][0].cursor).toBeUndefined();
    expect(findMany.mock.calls[1][0]).toMatchObject({ cursor: { id: 'p499' }, skip: 1, take: 500 });
  });
  it('a full final page triggers one more (empty) fetch', async () => {
    const page = Array.from({ length: 500 }, (_, i) => prod('p' + i));
    findMany.mockResolvedValueOnce(page).mockResolvedValueOnce([]);
    expect((await collect()).length).toBe(501);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
