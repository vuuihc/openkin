// Package node is the Hub's half of the Node control channel.
package node

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

// ErrOffline means the device has no live connection: either it never dialled in, or the connection dropped.
var ErrOffline = errors.New("node is not connected")

// Connections tracks which devices are connected right now.
type Connections struct {
	mu      sync.RWMutex
	byID    map[string]Sender
	onEnded func(sender Sender)
}

// NewConnections returns an empty connection table.
func NewConnections(onEnded func(sender Sender)) *Connections {
	return &Connections{byID: make(map[string]Sender), onEnded: onEnded}
}

// Attach registers a live connection and returns whatever it displaced.
func (c *Connections) Attach(sender Sender) (previous Sender) {
	c.mu.Lock()
	previous = c.byID[sender.DeviceID()]
	c.byID[sender.DeviceID()] = sender
	c.mu.Unlock()

	if previous != nil && c.onEnded != nil {
		c.onEnded(previous)
	}
	return previous
}

// Detach removes a connection if it is still the current one.
func (c *Connections) Detach(sender Sender) {
	c.mu.Lock()
	current, ok := c.byID[sender.DeviceID()]
	wasCurrent := ok && current == sender
	if wasCurrent {
		delete(c.byID, sender.DeviceID())
	}
	c.mu.Unlock()

	if wasCurrent && c.onEnded != nil {
		c.onEnded(sender)
	}
}

// Get returns the live connection for a device, or ErrOffline.
func (c *Connections) Get(deviceID string) (Sender, error) {
	c.mu.RLock()
	sender, ok := c.byID[deviceID]
	c.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrOffline, deviceID)
	}
	return sender, nil
}

// Connected reports whether a device has a live connection.
func (c *Connections) Connected(deviceID string) bool {
	c.mu.RLock()
	_, ok := c.byID[deviceID]
	c.mu.RUnlock()
	return ok
}

// Online lists the devices connected right now.
func (c *Connections) Online() []string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]string, 0, len(c.byID))
	for id := range c.byID {
		out = append(out, id)
	}
	return out
}

// Send delivers a frame to one device, or reports that it is offline.
func (c *Connections) Send(ctx context.Context, deviceID string, frame worker.Frame) error {
	sender, err := c.Get(deviceID)
	if err != nil {
		return err
	}
	return sender.Send(ctx, frame)
}
