// Package productexport streams a seller's existing catalog to a CSV file.
// Authorization is intentionally handled by Express before this internal
// worker endpoint is called; Go receives only the already-authorized store ID.
package productexport

import (
	"context"
	"database/sql"
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const BatchSize = 500

type queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func WriteCSV(ctx context.Context, db queryer, dst io.Writer, storeID string) error {
	if db == nil {
		return fmt.Errorf("product export database is required")
	}
	storeID = strings.TrimSpace(storeID)
	if storeID == "" || len(storeID) > 128 {
		return fmt.Errorf("valid store ID is required")
	}

	writer := csv.NewWriter(dst)
	writer.UseCRLF = true
	if err := writer.Write([]string{
		"\uFEFFproductId", "name", "category", "price", "discountPrice", "wholesalePrice",
		"wholesaleMinQty", "availability", "stockQuantity", "views", "createdAt", "updatedAt",
	}); err != nil {
		return err
	}

	lastID := ""
	for {
		rows, err := db.QueryContext(ctx, `
			SELECT
				p."id", p."name", COALESCE(pc."nameAr", pc."name", ''),
				p."price"::text, COALESCE(p."discountPrice"::text, ''),
				COALESCE(p."wholesalePrice"::text, ''),
				COALESCE(p."wholesaleMinQty"::text, ''), p."availability"::text,
				COALESCE(p."stockQuantity"::text, ''), p."views", p."createdAt", p."updatedAt"
			FROM "products" p
		LEFT JOIN "product_categories" pc ON pc."id" = p."categoryId"
		WHERE p."storeId" = $1
		  AND p."status" <> 'DELETED'::"ProductStatus"
		  AND p."id" > $2
		ORDER BY p."id" ASC
		LIMIT $3
		`, storeID, lastID, BatchSize)
		if err != nil {
			return fmt.Errorf("query product export batch: %w", err)
		}

		count := 0
		for rows.Next() {
			var id, name, category, price, availability string
			var discountPrice, wholesalePrice, wholesaleMinQty, stockQuantity sql.NullString
			var views int64
			var createdAt, updatedAt time.Time
			if err := rows.Scan(
				&id, &name, &category, &price, &discountPrice, &wholesalePrice,
				&wholesaleMinQty, &availability, &stockQuantity, &views, &createdAt, &updatedAt,
			); err != nil {
				rows.Close()
				return fmt.Errorf("scan product export row: %w", err)
			}

			record := []string{
				id, name, category, price, discountPrice.String, wholesalePrice.String,
				wholesaleMinQty.String, availability, stockQuantity.String,
				strconv.FormatInt(views, 10),
				createdAt.UTC().Format(time.RFC3339), updatedAt.UTC().Format(time.RFC3339),
			}
			for index := range record {
				record[index] = safeCSVCell(record[index])
			}
			if err := writer.Write(record); err != nil {
				rows.Close()
				return fmt.Errorf("write product export row: %w", err)
			}
			lastID = id
			count++
		}
		rowsErr := rows.Err()
		closeErr := rows.Close()
		if rowsErr != nil {
			return fmt.Errorf("iterate product export batch: %w", rowsErr)
		}
		if closeErr != nil {
			return fmt.Errorf("close product export batch: %w", closeErr)
		}
		if err := writer.Error(); err != nil {
			return err
		}
		if count < BatchSize {
			break
		}
	}
	writer.Flush()
	return writer.Error()
}

// CSV is commonly opened in spreadsheet applications. Prefix formula-like
// cells so product names/categories cannot execute as spreadsheet formulas.
func safeCSVCell(value string) string {
	if value == "" {
		return value
	}
	trimmed := strings.TrimLeftFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	})
	if trimmed == "" {
		return value
	}
	switch trimmed[0] {
	case '=', '+', '-', '@':
		return "'" + value
	default:
		return value
	}
}
