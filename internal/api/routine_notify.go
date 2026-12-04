package api

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/url"
	"sync"
	"time"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

type routineNotifyDedupe struct {
	mu    sync.Mutex
	seen  map[string]struct{}
	order []string
	limit int
}

func newRoutineNotifyDedupe() *routineNotifyDedupe {
	return &routineNotifyDedupe{
		seen:  make(map[string]struct{}),
		limit: 1024,
	}
}

// claim reports whether this device+event pair is new. The first call for a
// pair is new; every later one (a reconnect replay) is a duplicate.
func (d *routineNotifyDedupe) claim(deviceID, eventID string) bool {
	key := deviceID + "\x00" + eventID
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.seen == nil {
		d.seen = make(map[string]struct{})
	}
	if _, ok := d.seen[key]; ok {
		return false
	}
	d.seen[key] = struct{}{}
	d.order = append(d.order, key)
	if len(d.order) > d.limit {
		oldest := d.order[0]
		d.order = d.order[1:]
		delete(d.seen, oldest)
	}
	return true
}

func (s *Server) handleRoutineNotify(ctx context.Context, sender node.Sender, frame worker.Frame) error {
	msg, err := node.Decode[worker.RoutineNotify](frame)
	if err != nil {
		return err
	}
	if err := msg.Validate(); err != nil {
		return err
	}
	if s.Notify == nil || s.Store == nil {
		return errors.New("routine notify: hub notifier is unavailable")
	}

	deviceID := sender.DeviceID()

	if s.Nodes == nil {
		return errors.New("routine notify: hub has no node connections")
	}
	current, err := s.Nodes.Get(deviceID)
	if err != nil || current == nil || current.Generation() != sender.Generation() {
		return errors.New("routine notify: sender is not the current connection")
	}

	if s.Store != nil {
		active, err := s.Store.DeviceActive(ctx, deviceID)
		if err != nil || !active {
			if err != nil {
				log.Printf("routine notify: device active check for %s: %v", deviceID, err)
			}
			return nil
		}
	}

	owner := ""
	if s.Store != nil {
		device, err := s.Store.GetDevice(ctx, deviceID)
		if err != nil {
			log.Printf("routine notify: resolve device %s: %v", deviceID, err)
			return fmt.Errorf("routine notify: resolve device: %w", err)
		}
		owner = device.OwnerUserID
	}

	if !s.reserveRoutineDispatch() {
		// No claim or acknowledgement: the Node retries when capacity returns.
		return errors.New("routine notify: apns fan-out saturated")
	}
	newEvent := s.routineNotifyDedupeState().claim(deviceID, msg.EventID)

	if newEvent {
		payload := routineNotifyPayload(deviceID, owner, msg)
		go func() {
			defer s.releaseRoutineDispatch()
			cctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			_ = s.Notify.DeliverAPNs(cctx, payload)
		}()
	} else {
		s.releaseRoutineDispatch()
	}

	ack, err := worker.NewFrame("routine.notify.ack", worker.RoutineNotifyAck{EventID: msg.EventID})
	if err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return sender.Send(writeCtx, ack)
}

const routineNotifyMaxInFlight = 64

func (s *Server) reserveRoutineDispatch() bool {
	s.routineNotifyDispatchOnce.Do(func() {
		s.routineNotifyDispatch = make(chan struct{}, routineNotifyMaxInFlight)
	})
	select {
	case s.routineNotifyDispatch <- struct{}{}:
		return true
	default:
		return false
	}
}

func (s *Server) releaseRoutineDispatch() {
	<-s.routineNotifyDispatch
}

// routineNotifyDedupeState returns the process-local dedupe, initializing it on first use.
func (s *Server) routineNotifyDedupeState() *routineNotifyDedupe {
	s.routineNotifyOnce.Do(func() { s.routineNotifyDedupe = newRoutineNotifyDedupe() })
	return s.routineNotifyDedupe
}

func routineNotifyPayload(deviceID, owner string, msg worker.RoutineNotify) notify.Payload {
	escDevice := url.PathEscape(deviceID)
	var link, id string
	switch msg.Event {
	case worker.RoutineEventReport:
		id = msg.TaskID
		link = "/tasks/" + url.PathEscape(msg.TaskID) + "?device=" + escDevice
	case worker.RoutineEventDisabled:
		id = msg.RoutineID
		link = "/routines?device=" + url.QueryEscape(deviceID)
	default:
		link = "/routines"
	}
	return notify.Payload{
		Title:       msg.Title,
		Body:        msg.Body,
		URL:         link,
		Kind:        "routine",
		ID:          id,
		ThreadID:    id,
		CollapseID:  "routine:" + id,
		OwnerUserID: owner,
	}
}
