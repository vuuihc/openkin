// Package notify turns agent events into the notifications a person actually receives.
package notify

import (
	"context"
	"fmt"
	"log"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/store"
)

// KeyBaseURL is the origin the console is reached at.
const KeyBaseURL = "ui.base_url"

// SettingsReader loads notification-related settings.
type SettingsReader interface {
	GetSetting(ctx context.Context, key string) (string, error)
}

// Payload is the notification content.
type Payload struct {
	Title string
	Body  string
	// URL is the deep link opened when the user taps the notification.
	URL string
	// Kind is the kind of event: approval, question, task, quota, routine, worker.
	Kind string
	ID   string
	// TaskID is the task the event belongs to, when there is one.
	TaskID string
	// ThreadID groups notifications about the same conversation on iOS.
	ThreadID string
	// CollapseID names the one thing this banner is about.
	CollapseID string
	// OwnerUserID is the account this event is for.
	OwnerUserID string
	// Broadcast overrides owner scoping and reaches every registration.
	Broadcast bool
	// Status distinguishes successive states of one target (quota waiting, resumed, blocked).
	Status string
}

// RoutineEvent is a routine report or disabled alert as the Node knows it, before a destination link is built.
type RoutineEvent struct {
	// Event is "report" or "disabled".
	Event string
	// RoutineID names the routine (disabled alerts).
	RoutineID string
	// TaskID names the run that produced a report.
	TaskID string
	Title  string
	Body   string
}

// Event is the structured payload the desktop shell receives.
type Event struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	URL    string `json:"url"`
	Title  string `json:"title"`
	Body   string `json:"body"`
	TaskID string `json:"task_id,omitempty"`
	Status string `json:"status,omitempty"`
	// OwnerUserID scopes the bus message.
	OwnerUserID string `json:"-"`
}

// Publisher is the desktop channel: the node's event bus.
type Publisher interface {
	PublishNotify(ev Event)
}

// DeviceStore is the native device registry. The concrete store implements it.
type DeviceStore interface {
	ListPushDevices(ctx context.Context) ([]store.PushDevice, error)
	ListPushDevicesForOwner(ctx context.Context, ownerUserID string) ([]store.PushDevice, error)
	MarkPushDeviceResult(ctx context.Context, id string, at int64, errMsg string) error
	DeletePushDeviceByToken(ctx context.Context, token string) error
}

// APNsSender delivers one alert to one device token.
type APNsSender interface {
	Configured() bool
	Send(ctx context.Context, token string, env apns.Environment, n apns.Notification) apns.Result
}

// ChannelResult is the outcome of delivering to one device.
type ChannelResult struct {
	Channel string `json:"channel"`
	OK      bool   `json:"ok"`
	// Device is the registry row this result belongs to.
	Device string `json:"device,omitempty"`
	// Status is a short success token (e.g. "ok") when OK is true.
	Status string `json:"status,omitempty"`
	// Error is set when OK is false.
	Error string `json:"error,omitempty"`
}

// Sender posts notifications to the desktop shell and to registered iPhones.
type Sender struct {
	Store SettingsReader
	// BaseURLOverride skips the store for ui.base_url (tests).
	BaseURLOverride string
	// Devices and APNs are the native channel.
	Devices DeviceStore
	APNs    APNsSender
	// APNsFor loads the credentials from settings at delivery time.
	APNsFor func(ctx context.Context) (APNsSender, error)
	// Events is the desktop channel. Nil disables it.
	Events Publisher
	// SessionLive reports whether the browser login a registration is bound to still exists.
	SessionLive func(ctx context.Context, sessionID string) bool
	// OwnerOf reports the account that owns a task, so an event can be scoped to the person whose work it is about.
	OwnerOf func(taskID string) string
	// OwnerAccount reports the node's operator account.
	OwnerAccount func(ctx context.Context) (string, error)
	// RoutineForward, when set, hands routine events to a bridge that carries them to the Hub over the control channel.
	RoutineForward func(ctx context.Context, event RoutineEvent)
	// Now is overridable in tests.
	Now func() time.Time
}

func (s *Sender) now() time.Time {
	if s != nil && s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// BaseURL returns ui.base_url (trimmed, no trailing slash) or override.
func (s *Sender) BaseURL(ctx context.Context) string {
	if s.BaseURLOverride != "" {
		return strings.TrimRight(s.BaseURLOverride, "/")
	}
	if s.Store == nil {
		return ""
	}
	v, err := s.Store.GetSetting(ctx, KeyBaseURL)
	if err != nil {
		return ""
	}
	return strings.TrimRight(strings.TrimSpace(v), "/")
}

// DeepLink builds base + path (+ optional query).
func (s *Sender) DeepLink(ctx context.Context, path string) string {
	base := s.BaseURL(ctx)
	if base == "" {
		return path
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return base + path
}

func (s *Sender) pendingLink(ctx context.Context, taskID, itemID string) string {
	if taskID == "" {
		return s.DeepLink(ctx, "/sessions")
	}
	path := "/tasks/" + url.PathEscape(taskID)
	if itemID != "" {
		path += "?focus=" + url.QueryEscape(itemID)
	}
	return s.DeepLink(ctx, path)
}

// NotifyApproval sends an approval_requested notification.
func (s *Sender) NotifyApproval(ctx context.Context, approvalID, taskID, title string) {
	if title == "" {
		title = "Approval needed"
	}
	body := "Task requires approval"
	if taskID != "" {
		body = "Needs your approval"
	}
	link := s.pendingLink(ctx, taskID, approvalID)
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "approval", ID: approvalID, TaskID: taskID,
		ThreadID: threadFor(taskID, approvalID), CollapseID: "approval:" + approvalID,
		OwnerUserID: s.taskOwner(taskID),
	})
}

// NotifyUserQuestion sends an input-required notification.
func (s *Sender) NotifyUserQuestion(ctx context.Context, questionID, taskID, title string) {
	if title == "" {
		title = "Input needed"
	}
	body := "A task needs your answer"
	if taskID != "" {
		body = "Needs your answer"
	}
	link := s.pendingLink(ctx, taskID, questionID)
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "question", ID: questionID, TaskID: taskID,
		ThreadID: threadFor(taskID, questionID), CollapseID: "question:" + questionID,
		OwnerUserID: s.taskOwner(taskID),
	})
}

// NotifyQuota sends a quota wait/resume/block update.
func (s *Sender) NotifyQuota(ctx context.Context, taskID, taskTitle, status string, resetAt int64) {
	body := "A task is waiting for a provider quota window"
	switch status {
	case "open", "waiting":
		body = "Waiting for a provider quota window"
	case "continued", "resumed":
		body = "Provider quota available"
	case "blocked":
		body = "Provider quota wait blocked"
	}
	title := "Provider quota"
	if taskTitle != "" {
		title = taskTitle
	}
	link := s.DeepLink(ctx, "/tasks/"+url.PathEscape(taskID))
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "quota", ID: taskID, TaskID: taskID,
		ThreadID: taskID, CollapseID: "quota:" + taskID, Status: status,
		OwnerUserID: s.taskOwner(taskID),
	})
	if resetAt > 0 {
		// Keep resetAt in the event/API contract; notification providers do not
		// need a second timestamp header and should remain concise.
	}
}

// NotifyWorkerOffline sends a worker-loss notification.
func (s *Sender) NotifyWorkerOffline(ctx context.Context, workerID, taskID, label string) {
	title := "Worker offline"
	if label != "" {
		title = label + " — worker offline"
	}
	body := "A remote worker lost its lease"
	if workerID != "" {
		body = "Its worker lease was lost"
	}
	link := s.DeepLink(ctx, "/tasks/"+url.PathEscape(taskID))
	if taskID == "" {
		link = s.DeepLink(ctx, "/settings")
	}
	owner := s.taskOwner(taskID)
	if owner == "" {
		owner = s.ownerAccount(ctx)
	}
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "worker", ID: workerID, TaskID: taskID,
		ThreadID: workerID, CollapseID: "worker:" + workerID, Status: "offline",
		OwnerUserID: owner,
	})
}

func terminalLabel(status string) string {
	switch status {
	case "succeeded":
		return "Completed"
	case "failed":
		return "Failed"
	case "canceled":
		return "Canceled"
	case "noteworthy":
		return "Report ready"
	case "disabled":
		return "Turned off"
	}
	// An unknown terminal state still reads as an ending; echoing the enum
	// would be worse than saying less.
	return "Finished"
}

// NotifyTaskTerminal sends a notification when a task reaches a terminal status.
func (s *Sender) NotifyTaskTerminal(ctx context.Context, taskID, taskTitle, status string) {
	label := terminalLabel(status)
	title := "Task " + label
	if taskID != "" {
		title = "Task " + shortID(taskID)
	}
	if taskTitle != "" {
		title = taskTitle
	}
	body := label
	link := s.DeepLink(ctx, "/tasks/"+url.PathEscape(taskID))
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "task", ID: taskID, TaskID: taskID,
		ThreadID: taskID, CollapseID: "task:" + taskID, Status: status,
		OwnerUserID: s.taskOwner(taskID),
	})
}

// NotifyRoutine pushes a noteworthy routine report (or is a no-op when noteworthy is false).
func (s *Sender) NotifyRoutine(ctx context.Context, taskID, title, tldr string, noteworthy bool) {
	if !noteworthy {
		return
	}
	if title == "" {
		title = "Routine report"
	}
	body := tldr
	if body == "" {
		body = "A routine has something for you"
	}
	link := s.DeepLink(ctx, "/routines")
	if taskID != "" {
		link = s.DeepLink(ctx, "/tasks/"+url.PathEscape(taskID))
	}
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "routine", ID: taskID, TaskID: taskID,
		ThreadID: threadFor(taskID, taskID), CollapseID: "routine:" + taskID,
		Status: "report", OwnerUserID: s.taskOwner(taskID),
	})
	if s.RoutineForward != nil {
		s.RoutineForward(ctx, RoutineEvent{Event: "report", TaskID: taskID, Title: title, Body: body})
	}
}

// NotifyRoutineFailure pushes a one-shot circuit-breaker alert.
func (s *Sender) NotifyRoutineFailure(ctx context.Context, routineID, title, message string) {
	if title == "" {
		title = "Routine disabled"
	}
	body := message
	if body == "" {
		body = "Routine auto-disabled after repeated failures"
	}
	link := s.DeepLink(ctx, "/routines")
	s.Send(ctx, Payload{
		Title: title, Body: body, URL: link,
		Kind: "routine", ID: routineID, ThreadID: routineID,
		CollapseID: "routine:" + routineID, Status: "disabled",
		OwnerUserID: s.ownerAccount(ctx),
	})
	if s.RoutineForward != nil {
		s.RoutineForward(ctx, RoutineEvent{Event: "disabled", RoutineID: routineID, Title: title, Body: body})
	}
}

// Send publishes the event and delivers it in the background.
func (s *Sender) Send(ctx context.Context, p Payload) {
	if s == nil {
		return
	}
	// Detach from request cancellation; keep a short deadline.
	go func() {
		cctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = s.Deliver(cctx, p)
	}()
}

// Publish sends the event to the desktop channel.
func (s *Sender) Publish(p Payload) bool {
	if s == nil {
		return false
	}
	s.publish(p)
	return s.Events != nil
}

// Deliver publishes the desktop event, then sends to every registered iPhone.
func (s *Sender) Deliver(ctx context.Context, p Payload) []ChannelResult {
	if s == nil {
		return nil
	}
	s.publish(p)
	return s.DeliverAPNs(ctx, p)
}

// DeliverAPNs sends one payload to the phones that should receive it, without touching the desktop channel.
func (s *Sender) DeliverAPNs(ctx context.Context, p Payload) []ChannelResult {
	if s == nil || s.Store == nil || s.Devices == nil {
		return nil
	}
	sender := s.resolveAPNs(ctx)
	if sender == nil || !sender.Configured() {
		return nil
	}
	var devices []store.PushDevice
	var err error
	if p.Broadcast {
		devices, err = s.Devices.ListPushDevices(ctx)
	} else {
		owner := p.OwnerUserID
		if owner == "" {
			owner = s.ownerAccount(ctx)
		}
		devices, err = s.Devices.ListPushDevicesForOwner(ctx, owner)
	}
	if err != nil {
		log.Printf("notify: list devices: %v", err)
		return nil
	}
	devices = s.liveDevices(ctx, devices)
	if len(devices) == 0 {
		// No registrations: the channel is simply not configured, and an empty
		// result would read as a channel that failed.
		return nil
	}
	out := make([]ChannelResult, len(devices))
	var wg sync.WaitGroup
	for i, d := range devices {
		wg.Add(1)
		go func(i int, d store.PushDevice) {
			defer wg.Done()
			res := sender.Send(ctx, d.Token, apns.Environment(d.Environment), apns.Notification{
				Title: p.Title, Body: p.Body, URL: p.URL, Kind: p.Kind, ID: p.ID,
				ThreadID: threadID(p), CollapseID: collapseID(p),
			})
			at := s.now().UnixMilli()
			if res.OK {
				log.Printf("notify: apns ok device=%s", d.ID)
				_ = s.Devices.MarkPushDeviceResult(ctx, d.ID, at, "")
				out[i] = ChannelResult{Channel: "apns", Device: d.ID, OK: true, Status: "ok"}
				return
			}
			log.Printf("notify: apns failed device=%s: %s", d.ID, res.Reason)
			_ = s.Devices.MarkPushDeviceResult(ctx, d.ID, at, res.Reason)
			// A token Apple will never accept again is not a transient failure:
			// leaving the row behind would make every later send fail too.
			if res.Expired {
				_ = s.Devices.DeletePushDeviceByToken(ctx, d.Token)
			}
			out[i] = ChannelResult{Channel: "apns", Device: d.ID, OK: false, Error: res.Reason}
		}(i, d)
	}
	wg.Wait()
	return out
}

// liveDevices drops registrations whose browser session has ended.
func (s *Sender) liveDevices(ctx context.Context, devices []store.PushDevice) []store.PushDevice {
	out := devices[:0]
	for _, d := range devices {
		if d.OwnerSessionID == "" {
			out = append(out, d)
			continue
		}
		if s.SessionLive == nil || !s.SessionLive(ctx, d.OwnerSessionID) {
			log.Printf("notify: skipping device=%s: its session has ended", d.ID)
			continue
		}
		out = append(out, d)
	}
	return out
}

func (s *Sender) publish(p Payload) {
	if s.Events == nil {
		return
	}
	s.Events.PublishNotify(Event{
		Kind: p.Kind, ID: p.ID, URL: p.URL, Title: p.Title, Body: p.Body,
		TaskID: p.TaskID, Status: p.Status, OwnerUserID: p.OwnerUserID,
	})
}

func (s *Sender) resolveAPNs(ctx context.Context) APNsSender {
	if s.APNsFor != nil {
		client, err := s.APNsFor(ctx)
		if err != nil || client == nil {
			return nil
		}
		return client
	}
	return s.APNs
}

func (s *Sender) taskOwner(taskID string) string {
	if s == nil || s.OwnerOf == nil || taskID == "" {
		return ""
	}
	return s.OwnerOf(taskID)
}

func (s *Sender) ownerAccount(ctx context.Context) string {
	if s == nil || s.OwnerAccount == nil {
		return ""
	}
	owner, err := s.OwnerAccount(ctx)
	if err != nil {
		// Falling back to ownerless is safe but silent: the operator's own
		// phone stops ringing for routine reports until the registry recovers.
		log.Printf("notify: resolve owner account: %v", err)
		return ""
	}
	return owner
}

func threadID(p Payload) string {
	if p.ThreadID != "" {
		return p.ThreadID
	}
	return p.ID
}

func collapseID(p Payload) string {
	if p.CollapseID != "" {
		return p.CollapseID
	}
	if p.Kind == "" || p.ID == "" {
		return ""
	}
	return p.Kind + ":" + p.ID
}

func threadFor(taskID, itemID string) string {
	if taskID != "" {
		return taskID
	}
	return itemID
}

// SendSync is like Deliver but returns the first channel error (for tests / callers that want err).
func (s *Sender) SendSync(ctx context.Context, p Payload) error {
	results := s.Deliver(ctx, p)
	for _, r := range results {
		if !r.OK {
			if r.Error != "" {
				return fmt.Errorf("%s: %s", r.Channel, r.Error)
			}
			return fmt.Errorf("%s: failed", r.Channel)
		}
	}
	return nil
}

func shortID(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}
