package productexport

import "testing"

func TestSafeCSVCellPreventsFormulaInjection(t *testing.T) {
	cases := map[string]string{
		"=1+1":             "'=1+1",
		"+SUM(A1:A2)":      "'+SUM(A1:A2)",
		"-10":              "'-10",
		"@cmd":             "'@cmd",
		" =1+1":            "' =1+1",
		"ordinary product": "ordinary product",
		"":                 "",
	}
	for input, want := range cases {
		if got := safeCSVCell(input); got != want {
			t.Errorf("safeCSVCell(%q) = %q, want %q", input, got, want)
		}
	}
}
