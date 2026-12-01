package rediswire

import (
	"bufio"
	"context"
	"net"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPoolReusesConnectionAndClosesIdleConnections(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()

	var accepted atomic.Int32
	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		for {
			conn, acceptErr := listener.Accept()
			if acceptErr != nil {
				return
			}
			accepted.Add(1)
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				for {
					line, readErr := r.ReadString('\n')
					if readErr != nil {
						return
					}
					if !strings.HasPrefix(line, "*") {
						return
					}
					count, parseErr := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "*")))
					if parseErr != nil {
						return
					}
					for i := 0; i < count*2; i++ {
						if _, readErr = r.ReadString('\n'); readErr != nil {
							return
						}
					}
					_, _ = c.Write([]byte("+PONG\r\n"))
				}
			}(conn)
		}
	}()

	pool := NewPool(&Config{Addr: listener.Addr().String()}, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for i := 0; i < 2; i++ {
		conn, acquireErr := pool.Acquire(ctx)
		if acquireErr != nil {
			t.Fatal(acquireErr)
		}
		response, commandErr := conn.Do(ctx, "PING")
		pool.Release(conn, commandErr == nil)
		if commandErr != nil || response != "PONG" {
			t.Fatalf("PING = %v, %v; want PONG", response, commandErr)
		}
	}
	if got := accepted.Load(); got != 1 {
		t.Fatalf("accepted connections = %d, want 1", got)
	}
	pool.Close()
	_ = listener.Close()
	select {
	case <-serverDone:
	case <-time.After(time.Second):
		t.Fatal("Redis test server did not stop after pool close")
	}
}

func TestPoolRejectsAcquireWhenClosedOrUnconfigured(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := NewPool(nil, 1).Acquire(ctx); err == nil {
		t.Fatal("expected unconfigured pool error")
	}
	pool := NewPool(&Config{Addr: "127.0.0.1:1"}, 1)
	pool.Close()
	if _, err := pool.Acquire(ctx); err == nil {
		t.Fatal("expected closed pool error")
	}
}

// startPongServer runs a minimal RESP server that answers every command with
// +PONG and reports how many connections it accepted.
func startPongServer(t *testing.T) (string, *atomic.Int32) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	accepted := &atomic.Int32{}
	go func() {
		for {
			conn, acceptErr := listener.Accept()
			if acceptErr != nil {
				return
			}
			accepted.Add(1)
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				for {
					line, readErr := r.ReadString('\n')
					if readErr != nil || !strings.HasPrefix(line, "*") {
						return
					}
					count, parseErr := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "*")))
					if parseErr != nil {
						return
					}
					for i := 0; i < count*2; i++ {
						if _, readErr = r.ReadString('\n'); readErr != nil {
							return
						}
					}
					_, _ = c.Write([]byte("+PONG\r\n"))
				}
			}(conn)
		}
	}()
	return listener.Addr().String(), accepted
}

func TestPoolDiscardsConnectionsIdleLongerThanTimeout(t *testing.T) {
	addr, accepted := startPongServer(t)
	pool := NewPool(&Config{Addr: addr}, 1)
	defer pool.Close()
	pool.idleTimeout = 50 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	before := Snapshot().StaleDiscarded
	for i := 0; i < 2; i++ {
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Do(ctx, "PING"); err != nil {
			t.Fatal(err)
		}
		pool.Release(conn, true)
		time.Sleep(120 * time.Millisecond)
	}
	if got := accepted.Load(); got != 2 {
		t.Fatalf("accepted connections = %d, want 2 (stale connection must not be reused)", got)
	}
	if Snapshot().StaleDiscarded <= before {
		t.Fatal("StaleDiscarded counter did not increase")
	}
}

func TestDoReconnectsAfterWriteOnDeadConnection(t *testing.T) {
	addr, accepted := startPongServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, err := Dial(ctx, &Config{Addr: addr})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.Do(ctx, "PING"); err != nil {
		t.Fatal(err)
	}
	// Simulate the socket dying while idle: the next write fails.
	_ = conn.netConn.Close()
	before := Snapshot().Reconnects
	response, err := conn.Do(ctx, "PING")
	if err != nil || response != "PONG" {
		t.Fatalf("PING after dead socket = %v, %v; want PONG after transparent reconnect", response, err)
	}
	if got := accepted.Load(); got != 2 {
		t.Fatalf("accepted connections = %d, want 2", got)
	}
	if Snapshot().Reconnects != before+1 {
		t.Fatal("Reconnects counter did not increase by one")
	}
}

func TestPoolIdleTimeoutFromEnv(t *testing.T) {
	t.Setenv("GO_WORKER_REDIS_POOL_IDLE_SECONDS", "")
	if got := poolIdleTimeoutFromEnv(); got != defaultPoolIdleTimeout {
		t.Fatalf("default = %v", got)
	}
	t.Setenv("GO_WORKER_REDIS_POOL_IDLE_SECONDS", "90")
	if got := poolIdleTimeoutFromEnv(); got != 90*time.Second {
		t.Fatalf("90s = %v", got)
	}
	t.Setenv("GO_WORKER_REDIS_POOL_IDLE_SECONDS", "0")
	if got := poolIdleTimeoutFromEnv(); got != defaultPoolIdleTimeout {
		t.Fatalf("invalid should fall back, got %v", got)
	}
}
