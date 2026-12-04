// Package rpcstdio is the plumbing an adapter needs to speak newline-delimited JSON-RPC 2.0 to a subprocess over stdin and stdout.
package rpcstdio

import (
	"bufio"
	"io"
	"strconv"
	"sync"
)

const (
	maxLineBytes = 16 * 1024 * 1024
	// initialLineBytes is the starting buffer. It grows to maxLineBytes as
	// needed.
	initialLineBytes = 64 * 1024
)

// Conn is one bidirectional JSON-RPC conversation with a subprocess.
type Conn struct {
	w      io.Writer
	prefix string

	mu      sync.Mutex
	nextID  int
	pending map[string]string
}

// NewConn returns a Conn writing to w.
func NewConn(w io.Writer, prefix string) *Conn {
	return &Conn{w: w, prefix: prefix, pending: make(map[string]string)}
}

// Write sends one already-encoded message, adding the newline that frames it.
func (c *Conn) Write(data []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, err := c.w.Write(append(data, '\n'))
	return err
}

// RequestID allocates the next id and records the method it is asking for, so the response can be routed.
func (c *Conn) RequestID(method string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.nextID++
	id := c.prefix + strconv.Itoa(c.nextID)
	c.pending[id] = method
	return id
}

// Forget drops a request that never made it onto the wire, so a later response with that id is treated as unanswerable rather than as this...
func (c *Conn) Forget(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.pending, id)
}

// Take returns the method id was asking for and forgets it.
func (c *Conn) Take(id string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	method := c.pending[id]
	delete(c.pending, id)
	return method
}

// Scanner returns a line scanner sized for the messages these protocols carry.
func Scanner(r io.Reader) *bufio.Scanner {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, initialLineBytes), maxLineBytes)
	return scanner
}
