// Package productcsv parses bounded seller inventory-update CSV files.
// It deliberately updates existing products only: product creation still
// goes through Express so image uploads, category rules, notifications,
// activity, fraud scoring and store capabilities remain authoritative.
package productcsv

import (
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	MaxCSVBytes = 1 << 20 // 1 MiB
	MaxRows     = 250
	MaxColumns  = 16
)

type Row struct {
	RowNumber       int      `json:"rowNumber"`
	ProductID       string   `json:"productId"`
	Price           *float64 `json:"price,omitempty"`
	DiscountPrice   *float64 `json:"discountPrice,omitempty"`
	WholesalePrice  *float64 `json:"wholesalePrice,omitempty"`
	WholesaleMinQty *int     `json:"wholesaleMinQty,omitempty"`
	StockQuantity   *int     `json:"stockQuantity,omitempty"`
}

type Result struct {
	TotalRows int   `json:"totalRows"`
	Rows      []Row `json:"rows"`
}

var allowedHeaders = map[string]struct{}{
	"productid": {}, "name": {}, "category": {}, "price": {},
	"discountprice": {}, "wholesaleprice": {}, "wholesaleminqty": {},
	"availability": {}, "stockquantity": {}, "views": {}, "createdat": {}, "updatedat": {},
}

// Parse reads a UTF-8 RFC 4180 CSV and validates every row before returning
// any data, so callers never apply a partially parsed document.
func Parse(input string) (Result, error) {
	if len(input) == 0 {
		return Result{}, errors.New("CSV is empty")
	}
	if len(input) > MaxCSVBytes {
		return Result{}, fmt.Errorf("CSV exceeds the %d-byte limit", MaxCSVBytes)
	}
	if !utf8.ValidString(input) {
		return Result{}, errors.New("CSV must be valid UTF-8")
	}
	input = strings.TrimPrefix(input, "\uFEFF")

	reader := csv.NewReader(strings.NewReader(input))
	reader.FieldsPerRecord = -1
	reader.TrimLeadingSpace = true
	reader.ReuseRecord = false
	reader.LazyQuotes = false

	header, err := reader.Read()
	if err != nil {
		if errors.Is(err, io.EOF) {
			return Result{}, errors.New("CSV header is missing")
		}
		return Result{}, fmt.Errorf("read CSV header: %w", err)
	}
	if len(header) == 0 || len(header) > MaxColumns {
		return Result{}, fmt.Errorf("CSV must contain between 1 and %d columns", MaxColumns)
	}

	columns := make(map[string]int, len(header))
	for index, raw := range header {
		name := normalizeHeader(raw)
		if name == "" {
			return Result{}, fmt.Errorf("CSV header column %d is empty", index+1)
		}
		if _, ok := allowedHeaders[name]; !ok {
			return Result{}, fmt.Errorf("unsupported CSV column %q", strings.TrimSpace(raw))
		}
		if _, duplicate := columns[name]; duplicate {
			return Result{}, fmt.Errorf("duplicate CSV column %q", strings.TrimSpace(raw))
		}
		columns[name] = index
	}
	idColumn, ok := columns["productid"]
	if !ok {
		return Result{}, errors.New("CSV must contain a productId column")
	}
	result := Result{Rows: make([]Row, 0, 32)}
	seen := make(map[string]struct{})
	lineNumber := 1
	for {
		record, readErr := reader.Read()
		if errors.Is(readErr, io.EOF) {
			break
		}
		lineNumber++
		if readErr != nil {
			return Result{}, fmt.Errorf("CSV row %d: %w", lineNumber, readErr)
		}
		if len(record) != len(header) {
			return Result{}, fmt.Errorf("CSV row %d has %d fields; expected %d", lineNumber, len(record), len(header))
		}
		if allBlank(record) {
			continue
		}
		if len(result.Rows) >= MaxRows {
			return Result{}, fmt.Errorf("CSV exceeds the %d-row limit", MaxRows)
		}

		row := Row{RowNumber: lineNumber, ProductID: strings.TrimSpace(record[idColumn])}
		if row.ProductID == "" || len(row.ProductID) > 128 || strings.ContainsRune(row.ProductID, '\x00') {
			return Result{}, fmt.Errorf("CSV row %d has an invalid productId", lineNumber)
		}
		if _, exists := seen[row.ProductID]; exists {
			return Result{}, fmt.Errorf("CSV row %d repeats productId %q", lineNumber, row.ProductID)
		}
		seen[row.ProductID] = struct{}{}

		if value, present := cell(record, columns, "price"); present && value != "" {
			parsed, parseErr := parseMoney(value, false)
			if parseErr != nil {
				return Result{}, fmt.Errorf("CSV row %d price: %w", lineNumber, parseErr)
			}
			row.Price = &parsed
		}
		if value, present := cell(record, columns, "discountprice"); present && value != "" {
			parsed, parseErr := parseMoney(value, false)
			if parseErr != nil {
				return Result{}, fmt.Errorf("CSV row %d discountPrice: %w", lineNumber, parseErr)
			}
			row.DiscountPrice = &parsed
		}
		if value, present := cell(record, columns, "wholesaleprice"); present && value != "" {
			parsed, parseErr := parseMoney(value, false)
			if parseErr != nil {
				return Result{}, fmt.Errorf("CSV row %d wholesalePrice: %w", lineNumber, parseErr)
			}
			row.WholesalePrice = &parsed
		}
		if value, present := cell(record, columns, "wholesaleminqty"); present && value != "" {
			parsed, parseErr := parseInteger(value, 1, 1_000_000)
			if parseErr != nil {
				return Result{}, fmt.Errorf("CSV row %d wholesaleMinQty: %w", lineNumber, parseErr)
			}
			row.WholesaleMinQty = &parsed
		}
		if value, present := cell(record, columns, "stockquantity"); present && value != "" {
			parsed, parseErr := parseInteger(value, 0, 1_000_000)
			if parseErr != nil {
				return Result{}, fmt.Errorf("CSV row %d stockQuantity: %w", lineNumber, parseErr)
			}
			row.StockQuantity = &parsed
		}

		if (row.WholesalePrice == nil) != (row.WholesaleMinQty == nil) {
			return Result{}, fmt.Errorf("CSV row %d must provide wholesalePrice and wholesaleMinQty together", lineNumber)
		}
		if row.Price != nil && row.DiscountPrice != nil && *row.DiscountPrice >= *row.Price {
			return Result{}, fmt.Errorf("CSV row %d discountPrice must be less than price", lineNumber)
		}
		if row.Price == nil && row.DiscountPrice == nil && row.WholesalePrice == nil && row.StockQuantity == nil {
			return Result{}, fmt.Errorf("CSV row %d does not contain any editable values", lineNumber)
		}
		result.Rows = append(result.Rows, row)
	}
	if len(result.Rows) == 0 {
		return Result{}, errors.New("CSV contains no product rows")
	}
	result.TotalRows = len(result.Rows)
	return result, nil
}

func normalizeHeader(value string) string {
	value = strings.TrimSpace(strings.TrimPrefix(value, "\uFEFF"))
	value = strings.ToLower(value)
	value = strings.NewReplacer("_", "", "-", "", " ", "").Replace(value)
	return value
}

func allBlank(record []string) bool {
	for _, value := range record {
		if strings.TrimSpace(value) != "" {
			return false
		}
	}
	return true
}

func cell(record []string, columns map[string]int, name string) (string, bool) {
	index, ok := columns[name]
	if !ok || index >= len(record) {
		return "", false
	}
	return strings.TrimSpace(record[index]), true
}

func parseMoney(value string, allowZero bool) (float64, error) {
	parsed, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return 0, errors.New("must be a finite number")
	}
	if (!allowZero && parsed <= 0) || (allowZero && parsed < 0) || parsed > 99_999_999.99 {
		return 0, errors.New("is outside the supported money range")
	}
	if math.Abs(parsed*100-math.Round(parsed*100)) > 0.000001 {
		return 0, errors.New("must have no more than 2 decimal places")
	}
	return parsed, nil
}

func parseInteger(value string, minimum, maximum int) (int, error) {
	parsed, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || parsed < minimum || parsed > maximum {
		return 0, fmt.Errorf("must be an integer between %d and %d", minimum, maximum)
	}
	return parsed, nil
}
