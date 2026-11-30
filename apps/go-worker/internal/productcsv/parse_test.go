package productcsv

import "testing"

func TestParseInventoryCSV(t *testing.T) {
	input := "\uFEFFproductId,name,price,discountPrice,wholesalePrice,wholesaleMinQty,stockQuantity\r\n" +
		`prod-1,"Arabic, product",120,99,80,5,12` + "\r\n" +
		"prod-2,second,,,,,0\r\n"
	result, err := Parse(input)
	if err != nil {
		t.Fatalf("Parse returned error: %v", err)
	}
	if result.TotalRows != 2 || len(result.Rows) != 2 {
		t.Fatalf("unexpected row count: %+v", result)
	}
	if result.Rows[0].Price == nil || *result.Rows[0].Price != 120 {
		t.Fatalf("price was not parsed: %+v", result.Rows[0])
	}
	if result.Rows[1].StockQuantity == nil || *result.Rows[1].StockQuantity != 0 {
		t.Fatalf("zero stock quantity was not preserved: %+v", result.Rows[1])
	}
}

func TestParseRejectsInvalidRowsAtomically(t *testing.T) {
	cases := []struct {
		name string
		csv  string
	}{
		{"duplicate product", "productId,price\np1,10\np1,11"},
		{"invalid discount", "productId,price,discountPrice\np1,10,10"},
		{"unpaired wholesale", "productId,wholesalePrice\np1,5"},
		{"invalid stock", "productId,stockQuantity\np1,-1"},
		{"unknown header", "productId,unexpected\np1,x"},
		{"no editable values", "productId,price\np1,"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if _, err := Parse(testCase.csv); err == nil {
				t.Fatal("expected CSV validation error")
			}
		})
	}
}

func TestParseRejectsOversizedCSV(t *testing.T) {
	input := "productId,price\np1," + string(make([]byte, MaxCSVBytes))
	if _, err := Parse(input); err == nil {
		t.Fatal("expected size validation error")
	}
}
