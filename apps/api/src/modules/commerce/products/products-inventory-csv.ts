import type { Product } from '@prisma/client';
import { prisma } from '../../../config/prisma';
import { AppError } from '../../../shared/errors/AppError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { requireStoreAccessForProducts } from '../stores/store-members.service';
import { productsService } from './products.service';
import type { UpdateProductInput } from './products.validation';
import { requestJsonWithGoFallback } from '../../../shared/go-worker/requestJsonWithFallback';

const MAX_CSV_BYTES = 1 << 20;
const MAX_ROWS = 250;
const MAX_COLUMNS = 16;
const ALLOWED_HEADERS = new Set([
  'productid',
  'name',
  'category',
  'price',
  'discountprice',
  'wholesaleprice',
  'wholesaleminqty',
  'availability',
  'stockquantity',
  'views',
  'createdat',
  'updatedat',
]);

export type ProductInventoryImportRow = {
  rowNumber: number;
  productId: string;
  price?: number;
  discountPrice?: number;
  wholesalePrice?: number;
  wholesaleMinQty?: number;
  stockQuantity?: number;
};

type ProductInventoryParseResult = {
  totalRows: number;
  rows: ProductInventoryImportRow[];
};

function normalizeHeader(value: string): string {
  return value
    .trim()
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[_\- ]/g, '');
}

/** Small RFC-4180 parser; document size and row count are bounded below. */
function parseCsvRecords(input: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false;
  let fieldStarted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (inQuotes) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (afterQuote) {
      if (char === ' ' || char === '\t') continue;
      if (char !== ',' && char !== '\r' && char !== '\n') {
        throw new BadRequestError(
          'CSV contains invalid characters after a quoted field.',
          'PRODUCT_IMPORT_INVALID_CSV'
        );
      }
      afterQuote = false;
    }

    if (char === '"') {
      if (fieldStarted || field.length > 0) {
        throw new BadRequestError(
          'CSV contains an unexpected quote inside an unquoted field.',
          'PRODUCT_IMPORT_INVALID_CSV'
        );
      }
      inQuotes = true;
      fieldStarted = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
      fieldStarted = false;
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
      fieldStarted = false;
    } else {
      field += char;
      if (char !== ' ' && char !== '\t') fieldStarted = true;
    }
  }

  if (inQuotes)
    throw new BadRequestError(
      'CSV contains an unterminated quoted field.',
      'PRODUCT_IMPORT_INVALID_CSV'
    );
  if (field.length > 0 || record.length > 0 || fieldStarted || afterQuote) {
    record.push(field);
    records.push(record);
  }
  return records;
}

function parseMoney(value: string, label: string, rowNumber: number): number {
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 99_999_999.99) {
    throw new BadRequestError(
      `CSV row ${rowNumber} ${label} must be a positive supported amount.`,
      'PRODUCT_IMPORT_INVALID_AMOUNT'
    );
  }
  if (Math.abs(parsed * 100 - Math.round(parsed * 100)) > 0.000001) {
    throw new BadRequestError(
      `CSV row ${rowNumber} ${label} must have no more than 2 decimal places.`,
      'PRODUCT_IMPORT_INVALID_AMOUNT'
    );
  }
  return parsed;
}

function parseInteger(
  value: string,
  label: string,
  rowNumber: number,
  minimum: number,
  maximum: number
): number {
  if (!/^-?\d+$/.test(value.trim())) {
    throw new BadRequestError(
      `CSV row ${rowNumber} ${label} must be an integer.`,
      'PRODUCT_IMPORT_INVALID_QUANTITY'
    );
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new BadRequestError(
      `CSV row ${rowNumber} ${label} must be between ${minimum} and ${maximum}.`,
      'PRODUCT_IMPORT_INVALID_QUANTITY'
    );
  }
  return parsed;
}

function parseProductInventoryCsvFallback(csv: string): ProductInventoryParseResult {
  if (!csv || Buffer.byteLength(csv, 'utf8') > MAX_CSV_BYTES) {
    throw new BadRequestError('CSV must be between 1 byte and 1 MiB.', 'PRODUCT_IMPORT_SIZE_LIMIT');
  }
  const content = csv.replace(/^\uFEFF/, '');
  const records = parseCsvRecords(content);
  const [rawHeader, ...dataRows] = records;
  if (!rawHeader || rawHeader.length === 0 || rawHeader.length > MAX_COLUMNS) {
    throw new BadRequestError(
      'CSV header is missing or has too many columns.',
      'PRODUCT_IMPORT_INVALID_CSV'
    );
  }

  const columns = new Map<string, number>();
  rawHeader.forEach((raw, index) => {
    const name = normalizeHeader(raw);
    if (!name || !ALLOWED_HEADERS.has(name) || columns.has(name)) {
      throw new BadRequestError(
        `CSV header column ${index + 1} is unsupported or duplicated.`,
        'PRODUCT_IMPORT_INVALID_HEADER'
      );
    }
    columns.set(name, index);
  });
  const productIdColumn = columns.get('productid');
  if (productIdColumn === undefined) {
    throw new BadRequestError(
      'CSV must contain a productId column.',
      'PRODUCT_IMPORT_PRODUCT_ID_REQUIRED'
    );
  }

  const rows: ProductInventoryImportRow[] = [];
  const seen = new Set<string>();
  dataRows.forEach((record, index) => {
    const rowNumber = index + 2;
    if (record.every(value => value.trim() === '')) return;
    if (rows.length >= MAX_ROWS) {
      throw new BadRequestError(
        `CSV cannot contain more than ${MAX_ROWS} product rows.`,
        'PRODUCT_IMPORT_ROW_LIMIT'
      );
    }
    if (record.length !== rawHeader.length) {
      throw new BadRequestError(
        `CSV row ${rowNumber} has an unexpected number of columns.`,
        'PRODUCT_IMPORT_INVALID_ROW'
      );
    }

    const productId = record[productIdColumn].trim();
    if (!productId || productId.length > 128 || productId.includes('\0')) {
      throw new BadRequestError(
        `CSV row ${rowNumber} has an invalid productId.`,
        'PRODUCT_IMPORT_INVALID_PRODUCT_ID'
      );
    }
    if (seen.has(productId)) {
      throw new BadRequestError(
        `CSV row ${rowNumber} repeats productId ${productId}.`,
        'PRODUCT_IMPORT_DUPLICATE_PRODUCT'
      );
    }
    seen.add(productId);

    const value = (header: string): string => {
      const position = columns.get(header);
      return position === undefined ? '' : (record[position] ?? '').trim();
    };
    const row: ProductInventoryImportRow = { rowNumber, productId };
    if (value('price')) row.price = parseMoney(value('price'), 'price', rowNumber);
    if (value('discountprice'))
      row.discountPrice = parseMoney(value('discountprice'), 'discountPrice', rowNumber);
    if (value('wholesaleprice'))
      row.wholesalePrice = parseMoney(value('wholesaleprice'), 'wholesalePrice', rowNumber);
    if (value('wholesaleminqty'))
      row.wholesaleMinQty = parseInteger(
        value('wholesaleminqty'),
        'wholesaleMinQty',
        rowNumber,
        1,
        1_000_000
      );
    if (value('stockquantity'))
      row.stockQuantity = parseInteger(
        value('stockquantity'),
        'stockQuantity',
        rowNumber,
        0,
        1_000_000
      );

    if ((row.wholesalePrice === undefined) !== (row.wholesaleMinQty === undefined)) {
      throw new BadRequestError(
        `CSV row ${rowNumber} must provide wholesalePrice and wholesaleMinQty together.`,
        'PRODUCT_IMPORT_WHOLESALE_PAIR_REQUIRED'
      );
    }
    if (
      row.price !== undefined &&
      row.discountPrice !== undefined &&
      row.discountPrice >= row.price
    ) {
      throw new BadRequestError(
        `CSV row ${rowNumber} discountPrice must be less than price.`,
        'PRODUCT_IMPORT_INVALID_DISCOUNT'
      );
    }
    if (
      row.price === undefined &&
      row.discountPrice === undefined &&
      row.wholesalePrice === undefined &&
      row.stockQuantity === undefined
    ) {
      throw new BadRequestError(
        `CSV row ${rowNumber} contains no editable values.`,
        'PRODUCT_IMPORT_NO_CHANGES'
      );
    }
    rows.push(row);
  });

  if (rows.length === 0) {
    throw new BadRequestError('CSV contains no product rows.', 'PRODUCT_IMPORT_EMPTY');
  }
  return { totalRows: rows.length, rows };
}

function isProductInventoryParseResult(value: unknown): value is ProductInventoryParseResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as ProductInventoryParseResult;
  if (!Number.isInteger(candidate.totalRows) || !Array.isArray(candidate.rows)) return false;
  if (
    candidate.totalRows !== candidate.rows.length ||
    candidate.rows.length < 1 ||
    candidate.rows.length > MAX_ROWS
  )
    return false;
  const ids = new Set<string>();
  return candidate.rows.every(row => {
    if (
      !row ||
      !Number.isInteger(row.rowNumber) ||
      row.rowNumber < 2 ||
      typeof row.productId !== 'string' ||
      !row.productId ||
      row.productId.length > 128 ||
      ids.has(row.productId)
    )
      return false;
    ids.add(row.productId);
    for (const key of ['price', 'discountPrice', 'wholesalePrice'] as const) {
      const amount = row[key];
      if (
        amount !== undefined &&
        (!Number.isFinite(amount) ||
          amount <= 0 ||
          amount > 99_999_999.99 ||
          Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001)
      )
        return false;
    }
    for (const key of ['wholesaleMinQty', 'stockQuantity'] as const) {
      const quantity = row[key];
      if (
        quantity !== undefined &&
        (!Number.isSafeInteger(quantity) ||
          quantity < (key === 'stockQuantity' ? 0 : 1) ||
          quantity > 1_000_000)
      )
        return false;
    }
    if (
      row.price !== undefined &&
      row.discountPrice !== undefined &&
      row.discountPrice >= row.price
    )
      return false;
    return (row.wholesalePrice === undefined) === (row.wholesaleMinQty === undefined);
  });
}

async function parseProductInventoryCsv(csv: string): Promise<ProductInventoryParseResult> {
  return requestJsonWithGoFallback({
    jobName: 'product-inventory-csv-parse',
    path: '/internal/imports/products/inventory/parse',
    body: { csv },
    validateResult: isProductInventoryParseResult,
    runExpressFallback: async () => parseProductInventoryCsvFallback(csv),
    timeoutMs: 8_000,
  });
}

export type ProductInventoryImportResult = {
  storeId: string;
  totalRows: number;
  updatedRows: number;
  failedRows: number;
  failures: Array<{ rowNumber: number; productId: string; message: string }>;
};

export async function importProductInventoryCsv(
  userId: string,
  storeIdOrSlug: string,
  csv: string
): Promise<ProductInventoryImportResult> {
  if (!storeIdOrSlug || storeIdOrSlug.length > 128) {
    throw new BadRequestError('A valid storeId is required.', 'PRODUCT_IMPORT_STORE_REQUIRED');
  }
  // Authorize before asking Go to parse the document, preventing an
  // unauthenticated or unauthorized caller from consuming worker capacity.
  const store = await requireStoreAccessForProducts(userId, 'manageProducts', storeIdOrSlug);
  const parsed = await parseProductInventoryCsv(csv);
  const ids = parsed.rows.map(row => row.productId);
  const ownedProducts = await prisma.product.findMany({
    where: { storeId: store.id, id: { in: ids }, status: { not: 'DELETED' } },
    select: { id: true },
  });
  const ownedIds = new Set(ownedProducts.map(product => product.id));
  const invalidRows = parsed.rows.filter(row => !ownedIds.has(row.productId));
  if (invalidRows.length > 0) {
    throw new BadRequestError(
      'Every productId must refer to an existing, non-deleted product in the selected store. No rows were changed.',
      'PRODUCT_IMPORT_PRODUCTS_OUTSIDE_STORE',
      { rowNumbers: invalidRows.map(row => row.rowNumber) }
    );
  }

  let updatedRows = 0;
  const failures: ProductInventoryImportResult['failures'] = [];
  for (const row of parsed.rows) {
    const patch: UpdateProductInput = {};
    if (row.price !== undefined) patch.price = row.price;
    if (row.discountPrice !== undefined) patch.discountPrice = row.discountPrice;
    if (row.wholesalePrice !== undefined) patch.wholesalePrice = row.wholesalePrice;
    if (row.wholesaleMinQty !== undefined) patch.wholesaleMinQty = row.wholesaleMinQty;
    if (row.stockQuantity !== undefined) patch.stockQuantity = row.stockQuantity;

    try {
      await productsService.updateProduct(userId, row.productId, patch);
      updatedRows += 1;
    } catch (error) {
      failures.push({
        rowNumber: row.rowNumber,
        productId: row.productId,
        message:
          error instanceof AppError && error.isOperational
            ? error.message.slice(0, 240)
            : 'The product could not be updated. Check the product state and try again.',
      });
    }
  }

  return {
    storeId: store.id,
    totalRows: parsed.totalRows,
    updatedRows,
    failedRows: failures.length,
    failures,
  };
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\u0000-\u001f]*[=+@\-]/.test(text) || /^[\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function productToCsvRow(
  product: Pick<
    Product,
    | 'id'
    | 'name'
    | 'price'
    | 'discountPrice'
    | 'wholesalePrice'
    | 'wholesaleMinQty'
    | 'availability'
    | 'stockQuantity'
    | 'views'
    | 'createdAt'
    | 'updatedAt'
  > & { category: { name: string; nameAr: string } }
): string {
  return [
    product.id,
    product.name,
    product.category.nameAr || product.category.name,
    product.price,
    product.discountPrice,
    product.wholesalePrice,
    product.wholesaleMinQty,
    product.availability,
    product.stockQuantity,
    product.views,
    product.createdAt.toISOString(),
    product.updatedAt.toISOString(),
  ]
    .map(csvCell)
    .join(',');
}

export async function* streamStoreProductsCsv(storeId: string): AsyncGenerator<string> {
  const batchSize = 500;
  let cursor: string | undefined;
  yield '\uFEFFproductId,name,category,price,discountPrice,wholesalePrice,wholesaleMinQty,availability,stockQuantity,views,createdAt,updatedAt\r\n';

  while (true) {
    const products = await prisma.product.findMany({
      where: { storeId, status: { not: 'DELETED' } },
      select: {
        id: true,
        name: true,
        price: true,
        discountPrice: true,
        wholesalePrice: true,
        wholesaleMinQty: true,
        availability: true,
        stockQuantity: true,
        views: true,
        createdAt: true,
        updatedAt: true,
        category: { select: { name: true, nameAr: true } },
      },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (products.length === 0) break;
    for (const product of products) yield `${productToCsvRow(product)}\r\n`;
    cursor = products[products.length - 1].id;
    if (products.length < batchSize) break;
  }
}
