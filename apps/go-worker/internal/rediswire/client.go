package rediswire

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxReplyBytes = 16 << 20

type Config struct {
	Addr     string
	Username string
	Password string
	TLS      bool
	DB       int
}

type Conn struct {
	netConn net.Conn
	reader  *bufio.Reader
	writer  *bufio.Writer
	// lastUsed is when the connection was dialed or last returned to the pool.
	// The pool uses it to discard connections the server has likely closed.
	lastUsed time.Time
}

// ConfigFromEnv resolves the Go Worker buffer/core Redis service. The service-specific
// GO_WORKER_BUFFER_REDIS_* names take precedence; REDIS_BUFFER_URL is the shared
// API/Go endpoint, while GO_WORKER_REDIS_* and REDIS_* remain legacy fallbacks. Missing Redis
// configuration is not fatal: Express can still perform its DB-backed fallback.
func ConfigFromEnv() (*Config, error) {
	rawURL := strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_URL", "REDIS_BUFFER_URL", "GO_WORKER_REDIS_URL", "REDIS_URL"))
	if rawURL != "" {
		parsed, err := url.Parse(rawURL)
		if err != nil || (parsed.Scheme != "redis" && parsed.Scheme != "rediss") || parsed.Hostname() == "" {
			return nil, errors.New("invalid Redis URL")
		}
		port := parsed.Port()
		if port == "" {
			port = "6379"
		}
		portNumber, err := strconv.Atoi(port)
		if err != nil || portNumber < 1 || portNumber > 65535 {
			return nil, errors.New("invalid Redis URL port")
		}
		cfg := &Config{Addr: net.JoinHostPort(parsed.Hostname(), port), TLS: parsed.Scheme == "rediss"}
		if parsed.User != nil {
			cfg.Username = parsed.User.Username()
			cfg.Password, _ = parsed.User.Password()
		}
		if path := strings.TrimPrefix(parsed.Path, "/"); path != "" {
			cfg.DB, err = strconv.Atoi(path)
			if err != nil || cfg.DB < 0 {
				return nil, errors.New("invalid Redis database number")
			}
		}
		if cfg.Username == "" && cfg.Password != "" {
			cfg.Username = strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_USERNAME", "GO_WORKER_REDIS_USERNAME", "REDIS_USERNAME"))
		}
		return cfg, nil
	}

	host := strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_HOST", "GO_WORKER_REDIS_HOST", "REDIS_HOST"))
	if host == "" {
		return nil, nil
	}
	port := strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_PORT", "GO_WORKER_REDIS_PORT", "REDIS_PORT"))
	if port == "" {
		port = "6379"
	}
	portNumber, err := strconv.Atoi(port)
	if err != nil || portNumber < 1 || portNumber > 65535 {
		return nil, errors.New("invalid Redis port")
	}
	db := 0
	if value := strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_DB", "GO_WORKER_REDIS_DB")); value != "" {
		db, err = strconv.Atoi(value)
		if err != nil || db < 0 {
			return nil, errors.New("invalid Redis database number")
		}
	}
	tlsEnabled := strings.EqualFold(strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_TLS", "GO_WORKER_REDIS_TLS", "REDIS_TLS")), "true")
	return &Config{
		Addr:     net.JoinHostPort(host, port),
		Username: strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_USERNAME", "GO_WORKER_REDIS_USERNAME", "REDIS_USERNAME")),
		Password: strings.TrimSpace(firstEnv("GO_WORKER_BUFFER_REDIS_PASSWORD", "GO_WORKER_REDIS_PASSWORD", "REDIS_PASSWORD")),
		TLS:      tlsEnabled,
		DB:       db,
	}, nil
}

// CacheConfigFromEnv mirrors Express cacheRedis selection: when a dedicated
// cache Redis host is configured it is used; otherwise the primary Redis
// connection is shared. A URL may override the host/port/ACL/TLS tuple.
func CacheConfigFromEnv(primary *Config) (*Config, error) {
	if rawURL := strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_URL", "REDIS_CACHE_URL")); rawURL != "" {
		cfg, err := parseRedisURL(rawURL, "GO_WORKER_CACHE_REDIS_USERNAME", "GO_WORKER_CACHE_REDIS_PASSWORD")
		if err != nil {
			return nil, err
		}
		if cfg.Username == "" {
			cfg.Username = strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_USERNAME", "REDIS_CACHE_USERNAME"))
		}
		if cfg.Password == "" {
			cfg.Password = strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_PASSWORD", "REDIS_CACHE_PASSWORD"))
		}
		return cfg, nil
	}
	host := strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_HOST", "REDIS_CACHE_HOST"))
	if host == "" {
		return primary, nil
	}
	port := strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_PORT", "REDIS_CACHE_PORT", "REDIS_PORT"))
	if port == "" {
		port = "6379"
	}
	portNumber, err := strconv.Atoi(port)
	if err != nil || portNumber < 1 || portNumber > 65535 {
		return nil, errors.New("invalid cache Redis port")
	}
	username := strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_USERNAME", "REDIS_CACHE_USERNAME"))
	password := strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_PASSWORD", "REDIS_CACHE_PASSWORD"))
	if primary != nil {
		if username == "" {
			username = primary.Username
		}
		if password == "" {
			password = primary.Password
		}
	}
	tlsValue := strings.TrimSpace(firstEnv("GO_WORKER_CACHE_REDIS_TLS", "REDIS_CACHE_TLS"))
	if tlsValue == "" {
		tlsValue = strings.TrimSpace(firstEnv("GO_WORKER_REDIS_TLS", "REDIS_TLS"))
	}
	return &Config{
		Addr:     net.JoinHostPort(host, port),
		Username: username,
		Password: password,
		TLS:      strings.EqualFold(tlsValue, "true"),
	}, nil
}

func parseRedisURL(rawURL, usernameEnv, passwordEnv string) (*Config, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "redis" && parsed.Scheme != "rediss") || parsed.Hostname() == "" {
		return nil, errors.New("invalid Redis URL")
	}
	port := parsed.Port()
	if port == "" {
		port = "6379"
	}
	portNumber, err := strconv.Atoi(port)
	if err != nil || portNumber < 1 || portNumber > 65535 {
		return nil, errors.New("invalid Redis URL port")
	}
	cfg := &Config{Addr: net.JoinHostPort(parsed.Hostname(), port), TLS: parsed.Scheme == "rediss"}
	if parsed.User != nil {
		cfg.Username = parsed.User.Username()
		cfg.Password, _ = parsed.User.Password()
	}
	if cfg.Username == "" && cfg.Password == "" {
		cfg.Username = strings.TrimSpace(os.Getenv(usernameEnv))
		cfg.Password = strings.TrimSpace(os.Getenv(passwordEnv))
	}
	if path := strings.TrimPrefix(parsed.Path, "/"); path != "" {
		cfg.DB, err = strconv.Atoi(path)
		if err != nil || cfg.DB < 0 {
			return nil, errors.New("invalid Redis database number")
		}
	}
	return cfg, nil
}

func Dial(ctx context.Context, cfg *Config) (*Conn, error) {
	if cfg == nil || strings.TrimSpace(cfg.Addr) == "" {
		return nil, errors.New("Redis is not configured")
	}
	dialer := &net.Dialer{Timeout: 4 * time.Second, KeepAlive: 10 * time.Second}
	netConn, err := dialer.DialContext(ctx, "tcp", cfg.Addr)
	if err != nil {
		return nil, fmt.Errorf("connect Redis: %w", err)
	}
	if cfg.TLS {
		host, _, _ := net.SplitHostPort(cfg.Addr)
		tlsConn := tls.Client(netConn, &tls.Config{MinVersion: tls.VersionTLS12, ServerName: host})
		if deadline, ok := ctx.Deadline(); ok {
			_ = tlsConn.SetDeadline(deadline)
		}
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = netConn.Close()
			return nil, fmt.Errorf("Redis TLS handshake: %w", err)
		}
		netConn = tlsConn
	}
	conn := &Conn{netConn: netConn, reader: bufio.NewReader(netConn), writer: bufio.NewWriter(netConn), lastUsed: time.Now()}
	if cfg.Password != "" {
		var authArgs []string
		if cfg.Username != "" {
			authArgs = []string{"AUTH", cfg.Username, cfg.Password}
		} else {
			authArgs = []string{"AUTH", cfg.Password}
		}
		if _, err := conn.Do(ctx, authArgs...); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("authenticate Redis: %w", err)
		}
	}
	if cfg.DB > 0 {
		if _, err := conn.Do(ctx, "SELECT", strconv.Itoa(cfg.DB)); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("select Redis database: %w", err)
		}
	}
	return conn, nil
}

func (c *Conn) Close() error {
	if c == nil || c.netConn == nil {
		return nil
	}
	return c.netConn.Close()
}

func (c *Conn) Do(ctx context.Context, args ...string) (any, error) {
	if len(args) == 0 {
		return nil, errors.New("Redis command is empty")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	deadline := time.Now().Add(10 * time.Second)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	if err := c.netConn.SetDeadline(deadline); err != nil {
		return nil, err
	}

	// net.Conn deadlines enforce context deadlines, but do not react to a
	// context that is cancelled before its deadline. Interrupt the socket on
	// cancellation so shutdown and failed requests promptly release pooled
	// connections instead of holding them for the full command timeout.
	cancelDone := make(chan struct{})
	stopCancel := context.AfterFunc(ctx, func() {
		defer close(cancelDone)
		_ = c.netConn.SetDeadline(time.Now())
	})
	defer func() {
		if !stopCancel() {
			<-cancelDone
		}
	}()
	// Stream RESP directly into the buffered socket writer. Building a complete
	// command string first allocated a strings.Builder buffer and then copied it
	// again through String/WriteString on every Redis operation. Strings are
	// already byte sequences, so len(arg) is the correct RESP bulk length.
	if err := writeRESPInt(c.writer, '*', len(args)); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	for _, arg := range args {
		if err := writeRESPInt(c.writer, '$', len(arg)); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, err
		}
		if _, err := c.writer.WriteString(arg); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, err
		}
		if _, err := c.writer.WriteString("\r\n"); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, err
		}
	}
	if err := c.writer.Flush(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	value, err := readReply(c.reader, 0)
	if err != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return value, err
}

// writeRESPInt writes a RESP marker, decimal length, and trailing CRLF
// without formatting allocations.
func writeRESPInt(writer *bufio.Writer, marker byte, value int) error {
	if err := writer.WriteByte(marker); err != nil {
		return err
	}
	var buffer [20]byte
	encoded := strconv.AppendInt(buffer[:0], int64(value), 10)
	if _, err := writer.Write(encoded); err != nil {
		return err
	}
	_, err := writer.WriteString("\r\n")
	return err
}

func readReply(reader *bufio.Reader, depth int) (any, error) {
	if depth > 8 {
		return nil, errors.New("Redis response nesting limit exceeded")
	}
	prefix, err := reader.ReadByte()
	if err != nil {
		return nil, err
	}
	line, err := reader.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	switch prefix {
	case '+':
		return line, nil
	case '-':
		return nil, errors.New("Redis: " + line)
	case ':':
		return strconv.ParseInt(line, 10, 64)
	case '$':
		n, err := strconv.Atoi(line)
		if err != nil {
			return nil, err
		}
		if n == -1 {
			return nil, nil
		}
		if n < 0 || n > maxReplyBytes {
			return nil, errors.New("Redis bulk response size is invalid")
		}
		buffer := make([]byte, n+2)
		if _, err := io.ReadFull(reader, buffer); err != nil {
			return nil, err
		}
		if buffer[n] != '\r' || buffer[n+1] != '\n' {
			return nil, errors.New("Redis bulk response terminator is invalid")
		}
		return string(buffer[:n]), nil
	case '*':
		n, err := strconv.Atoi(line)
		if err != nil {
			return nil, err
		}
		if n == -1 {
			return nil, nil
		}
		if n < 0 || n > 10000 {
			return nil, errors.New("Redis array response size is invalid")
		}
		items := make([]any, n)
		for i := range items {
			items[i], err = readReply(reader, depth+1)
			if err != nil {
				return nil, err
			}
		}
		return items, nil
	default:
		return nil, fmt.Errorf("unsupported Redis response prefix %q", prefix)
	}
}

func firstEnv(names ...string) string {
	for _, name := range names {
		if value := os.Getenv(name); strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// Pool reuses a small bounded set of authenticated Redis connections. Conn is
// intentionally not concurrency-safe, so each acquired connection has one owner.
type Pool struct {
	config    *Config
	available chan *Conn
	slots     chan struct{}
	closed    chan struct{}
	once      sync.Once
	mu        sync.Mutex
}

// poolIdleTimeout is how long a pooled connection may sit unused before it is
// discarded instead of reused. Managed Redis providers close idle TCP
// connections after a few minutes; the worker's scheduled jobs run ~10 minutes
// apart, so reusing an old connection failed with "write: broken pipe".
const poolIdleTimeout = 30 * time.Second

// NewPool creates a lazy pool; connections are opened only when first needed.
func NewPool(cfg *Config, maxConnections int) *Pool {
	if maxConnections < 1 {
		maxConnections = 1
	}
	return &Pool{
		config: cfg, available: make(chan *Conn, maxConnections),
		slots: make(chan struct{}, maxConnections), closed: make(chan struct{}),
	}
}

// Acquire returns an exclusive connection, waiting for capacity when needed.
func (p *Pool) Acquire(ctx context.Context) (*Conn, error) {
	if p == nil || p.config == nil {
		return nil, errors.New("Redis is not configured")
	}
	for {
		select {
		case <-p.closed:
			return nil, errors.New("Redis pool is closed")
		default:
		}
		select {
		case conn := <-p.available:
			if time.Since(conn.lastUsed) > poolIdleTimeout {
				// Likely closed by the server while idle; drop it and try again.
				_ = conn.Close()
				<-p.slots
				continue
			}
			p.mu.Lock()
			defer p.mu.Unlock()
			select {
			case <-p.closed:
				_ = conn.Close()
				<-p.slots
				return nil, errors.New("Redis pool is closed")
			default:
				return conn, nil
			}
		case p.slots <- struct{}{}:
			conn, err := Dial(ctx, p.config)
			if err != nil {
				<-p.slots
				return nil, err
			}
			p.mu.Lock()
			defer p.mu.Unlock()
			select {
			case <-p.closed:
				_ = conn.Close()
				<-p.slots
				return nil, errors.New("Redis pool is closed")
			default:
				return conn, nil
			}
		case <-p.closed:
			return nil, errors.New("Redis pool is closed")
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// Release returns a healthy connection to the pool. Connections involved in
// any command error are discarded because protocol state may be uncertain.
func (p *Pool) Release(conn *Conn, healthy bool) {
	if p == nil || conn == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	select {
	case <-p.closed:
		_ = conn.Close()
		<-p.slots
		return
	default:
	}
	if !healthy {
		_ = conn.Close()
		<-p.slots
		return
	}
	conn.lastUsed = time.Now()
	p.available <- conn
}

// Close prevents new acquisitions and closes all idle connections. Active
// connections are closed when their owners release them.
func (p *Pool) Close() {
	if p == nil {
		return
	}
	p.once.Do(func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		close(p.closed)
		for {
			select {
			case conn := <-p.available:
				_ = conn.Close()
				<-p.slots
			default:
				return
			}
		}
	})
}
