package rediswire

import "testing"

func TestScriptDigestMatchesRedisSHA1(t *testing.T) {
	// SHA-1 of "return 1", the digest Redis reports for that script.
	const want = "e0e1f9fabfc9d4800c877a703b823ac0578ff8db"
	if got := scriptDigest("return 1"); got != want {
		t.Fatalf("scriptDigest = %s, want %s", got, want)
	}
	if got := scriptDigest("return 1"); got != want {
		t.Fatalf("memoised scriptDigest = %s, want %s", got, want)
	}
}
