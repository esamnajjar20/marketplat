package rediswire

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"strings"
	"sync"
)

// scriptDigests memoises the SHA-1 of each Lua script (scripts are package
// constants, so the map stays tiny).
var scriptDigests sync.Map // map[string]string

func scriptDigest(script string) string {
	if cached, ok := scriptDigests.Load(script); ok {
		return cached.(string)
	}
	sum := sha1.Sum([]byte(script))
	digest := hex.EncodeToString(sum[:])
	scriptDigests.Store(script, digest)
	return digest
}

// EvalScript runs a Lua script with EVALSHA so the script body (often ~1 KB)
// is not re-sent on every call; Render bills every byte this service sends.
// args are the EVAL arguments after the script: numkeys, keys..., argv...
//
// When Redis does not have the script cached (first call, restart, failover,
// SCRIPT FLUSH) it answers NOSCRIPT and we retry once with EVAL, which both
// runs the script and populates Redis's script cache for later EVALSHA calls.
func (c *Conn) EvalScript(ctx context.Context, script string, args ...string) (any, error) {
	withDigest := make([]string, 0, len(args)+2)
	withDigest = append(withDigest, "EVALSHA", scriptDigest(script))
	withDigest = append(withDigest, args...)
	value, err := c.Do(ctx, withDigest...)
	if err == nil || !strings.Contains(err.Error(), "NOSCRIPT") {
		return value, err
	}
	full := make([]string, 0, len(args)+2)
	full = append(full, "EVAL", script)
	full = append(full, args...)
	return c.Do(ctx, full...)
}
