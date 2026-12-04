package notify

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/store"
)

type fakeSettings map[string]string

func (f fakeSettings) GetSetting(_ context.Context, key string) (string, error) {
	v, ok := f[key]
	if !ok {
		return "", store.ErrNotFound
	}
	return v, nil
}

type fakeDevices struct {
	mu      sync.Mutex
	devices []store.PushDevice
	listErr error
	results map[string]string
	deleted []string
	owners  []string
}

func (f *fakeDevices) ListPushDevices(context.Context) ([]store.PushDevice, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.listErr != nil {
		return nil, f.listErr
	}
	return append([]store.PushDevice(nil), f.devices...), nil
}

func (f *fakeDevices) ListPushDevicesForOwner(_ context.Context, owner string) ([]store.PushDevice, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.owners = append(f.owners, owner)
	if f.listErr != nil {
		return nil, f.listErr
	}
	var out []store.PushDevice
	for _, d := range f.devices {
		if owner == "" {
			if d.OwnerUserID == "" {
				out = append(out, d)
			}
			continue
		}
		if d.OwnerUserID == owner || d.OwnerUserID == "" {
			out = append(out, d)
		}
	}
	return out, nil
}

func (f *fakeDevices) MarkPushDeviceResult(_ context.Context, id string, _ int64, errMsg string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.results == nil {
		f.results = map[string]string{}
	}
	f.results[id] = errMsg
	return nil
}

func (f *fakeDevices) DeletePushDeviceByToken(_ context.Context, token string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, token)
	return nil
}

type apnsSent struct {
	Token string
	Env   apns.Environment
	Notif apns.Notification
}

type fakeAPNs struct {
	mu           sync.Mutex
	unconfigured bool
	sent         []apnsSent
	reply        func(token string) apns.Result
}

func (f *fakeAPNs) Configured() bool { return !f.unconfigured }

func (f *fakeAPNs) Send(_ context.Context, token string, env apns.Environment, n apns.Notification) apns.Result {
	f.mu.Lock()
	f.sent = append(f.sent, apnsSent{Token: token, Env: env, Notif: n})
	reply := f.reply
	f.mu.Unlock()
	if reply != nil {
		return reply(token)
	}
	return apns.Result{OK: true, Status: 200}
}

func (f *fakeAPNs) Sent() []apnsSent {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]apnsSent(nil), f.sent...)
}

type fakePublisher struct {
	mu     sync.Mutex
	events []Event
}

func (f *fakePublisher) PublishNotify(ev Event) {
	f.mu.Lock()
	f.events = append(f.events, ev)
	f.mu.Unlock()
}

func (f *fakePublisher) Events() []Event {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Event(nil), f.events...)
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("timed out waiting for condition")
}
