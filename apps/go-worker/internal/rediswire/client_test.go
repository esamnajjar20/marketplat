package rediswire

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestReadReplyParsesNestedScanResponse(t *testing.T) {
	input := "*2\r\n$1\r\n0\r\n*2\r\n$9\r\nviews:a-1\r\n$9\r\nviews:a-2\r\n"
	value, err := readReply(bufio.NewReader(strings.NewReader(input)), 0)
	if err != nil {
		t.Fatal(err)
	}
	outer, ok := value.([]any)
	if !ok || len(outer) != 2 || outer[0] != "0" {
		t.Fatalf("unexpected reply: %#v", value)
	}
	keys, ok := outer[1].([]any)
	if !ok || len(keys) != 2 || keys[0] != "views:a-1" || keys[1] != "views:a-2" {
		t.Fatalf("unexpected keys: %#v", outer[1])
	}
}

func TestReadReplyRejectsOversizedBulkReply(t *testing.T) {
	_, err := readReply(bufio.NewReader(strings.NewReader("$16777217\r\n")), 0)
	if err == nil {
		t.Fatal("expected oversized Redis reply to fail")
	}
}

func TestCacheConfigUsesDedicatedTLSURL(t *testing.T) {
	t.Setenv("GO_WORKER_CACHE_REDIS_URL", "rediss://cache-user:cache-pass@cache.example:6380/2")
	cfg, err := CacheConfigFromEnv(&Config{Addr: "primary.example:6379"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.Addr != "cache.example:6380" || !cfg.TLS || cfg.Username != "cache-user" || cfg.Password != "cache-pass" || cfg.DB != 2 {
		t.Fatalf("unexpected cache Redis config: %#v", cfg)
	}
}

func TestCacheConfigFallsBackToPrimaryRedisWhenNoDedicatedHostExists(t *testing.T) {
	for _, key := range []string{
		"GO_WORKER_CACHE_REDIS_URL", "GO_WORKER_CACHE_REDIS_HOST", "REDIS_CACHE_HOST",
		"REDIS_CACHE_URL",
		"GO_WORKER_CACHE_REDIS_PORT", "REDIS_CACHE_PORT", "REDIS_PORT",
		"GO_WORKER_CACHE_REDIS_USERNAME", "REDIS_CACHE_USERNAME",
		"GO_WORKER_CACHE_REDIS_PASSWORD", "REDIS_CACHE_PASSWORD",
		"GO_WORKER_CACHE_REDIS_TLS", "REDIS_CACHE_TLS", "GO_WORKER_REDIS_TLS", "REDIS_TLS",
	} {
		t.Setenv(key, "")
	}
	primary := &Config{Addr: "primary.example:6379", Username: "app", Password: "secret", TLS: true}
	cfg, err := CacheConfigFromEnv(primary)
	if err != nil {
		t.Fatal(err)
	}
	if cfg != primary {
		t.Fatalf("expected primary config pointer, got %#v", cfg)
	}
}

func TestConfigFromEnvUsesDedicatedBufferRedisURL(t *testing.T) {
	for _, key := range []string{
		"GO_WORKER_REDIS_URL", "REDIS_URL", "REDIS_BUFFER_URL", "GO_WORKER_REDIS_HOST", "REDIS_HOST",
		"GO_WORKER_BUFFER_REDIS_HOST", "GO_WORKER_BUFFER_REDIS_PORT",
		"GO_WORKER_BUFFER_REDIS_USERNAME", "GO_WORKER_BUFFER_REDIS_PASSWORD",
		"GO_WORKER_BUFFER_REDIS_TLS", "GO_WORKER_BUFFER_REDIS_DB",
	} {
		t.Setenv(key, "")
	}
	t.Setenv("GO_WORKER_BUFFER_REDIS_URL", "rediss://buffer-user:buffer-pass@buffer.example:6380/3")

	cfg, err := ConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.Addr != "buffer.example:6380" || !cfg.TLS || cfg.Username != "buffer-user" || cfg.Password != "buffer-pass" || cfg.DB != 3 {
		t.Fatalf("unexpected buffer Redis config: %#v", cfg)
	}
}

func TestConfigFromEnvUsesSharedBufferRedisURL(t *testing.T) {
	for _, key := range []string{
		"GO_WORKER_BUFFER_REDIS_URL", "GO_WORKER_REDIS_URL", "REDIS_URL",
		"GO_WORKER_REDIS_HOST", "GO_WORKER_BUFFER_REDIS_HOST", "REDIS_HOST",
	} {
		t.Setenv(key, "")
	}
	t.Setenv("REDIS_BUFFER_URL", "rediss://shared-user:shared-pass@shared-buffer.example:6380/5")

	cfg, err := ConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.Addr != "shared-buffer.example:6380" || !cfg.TLS || cfg.Username != "shared-user" || cfg.Password != "shared-pass" || cfg.DB != 5 {
		t.Fatalf("unexpected shared buffer Redis config: %#v", cfg)
	}
}

func TestCacheConfigAcceptsSharedRedisCacheURL(t *testing.T) {
	t.Setenv("GO_WORKER_CACHE_REDIS_URL", "")
	t.Setenv("REDIS_CACHE_URL", "rediss://cache-user:cache-pass@cache.example:6380/4")
	cfg, err := CacheConfigFromEnv(&Config{Addr: "primary.example:6379"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg == nil || cfg.Addr != "cache.example:6380" || !cfg.TLS || cfg.Username != "cache-user" || cfg.Password != "cache-pass" || cfg.DB != 4 {
		t.Fatalf("unexpected shared cache Redis config: %#v", cfg)
	}
}

func TestConnDoInterruptsNetworkReadWhenContextIsCancelled(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()

	commandReceived := make(chan struct{})
	go func() {
		buffer := make([]byte, 1024)
		_, _ = server.Read(buffer)
		close(commandReceived)
		// Keep the peer open without replying so Conn.Do blocks on its read.
		_, _ = server.Read(buffer)
	}()

	conn := &Conn{
		netConn: client,
		reader:  bufio.NewReader(client),
		writer:  bufio.NewWriter(client),
	}
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		_, err := conn.Do(ctx, "PING")
		result <- err
	}()

	select {
	case <-commandReceived:
	case <-time.After(time.Second):
		t.Fatal("Redis command was not written")
	}
	cancel()

	select {
	case err := <-result:
		if err != context.Canceled {
			t.Fatalf("Conn.Do error = %v, want context.Canceled", err)
		}
	case <-time.After(250 * time.Millisecond):
		t.Fatal("Conn.Do did not stop promptly after context cancellation")
	}
}

func TestConnDoWritesUTF8BulkLengthInBytes(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()

	serverResult := make(chan error, 1)
	go func() {
		defer close(serverResult)
		reader := bufio.NewReader(server)
		want := "*2\r\n$4\r\nECHO\r\n$10\r\nمرحبا\r\n"
		got := make([]byte, len(want))
		if _, err := io.ReadFull(reader, got); err != nil {
			serverResult <- err
			return
		}
		if string(got) != want {
			serverResult <- fmt.Errorf("RESP request = %q, want %q", got, want)
			return
		}
		_, writeErr := server.Write([]byte("+OK\r\n"))
		serverResult <- writeErr
	}()

	conn := &Conn{netConn: client, reader: bufio.NewReader(client), writer: bufio.NewWriter(client)}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	value, err := conn.Do(ctx, "ECHO", "مرحبا")
	if err != nil || value != "OK" {
		t.Fatalf("Conn.Do() = (%v, %v), want (OK, nil)", value, err)
	}
	if err := <-serverResult; err != nil {
		t.Fatal(err)
	}
}
