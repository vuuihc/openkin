package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

// Queries is the Hub's table of the questions it has asked machines and not yet had answered.
type Queries struct {
	// Timeout is how long one question waits for its answer, by method.
	Timeout func(method string) time.Duration

	mu   sync.Mutex
	next uint64
	open map[string]*question
}

// question is one question in flight.
type question struct {
	deviceID string
	gen      uint64
	id       string
	answer   chan answerOutcome
}

// answerOutcome is how one question ended: the machine's reply, or the reason
// there is none.
type answerOutcome struct {
	result worker.QueryResult
	err    error
}

// NewQueries returns an empty table.
func NewQueries() *Queries {
	return &Queries{open: make(map[string]*question)}
}

// Ask puts one question to one machine and waits for its answer.
func (q *Queries) Ask(ctx context.Context, sender Sender, method string, params any) (worker.QueryResult, error) {
	if sender == nil {
		return worker.QueryResult{}, errors.New("no connection to ask on")
	}
	raw, err := encodeParams(params)
	if err != nil {
		return worker.QueryResult{}, err
	}
	waiting := q.track(sender)
	frame, err := worker.NewFrame("query", worker.Query{ID: waiting.id, Method: method, Params: raw})
	if err != nil {
		q.drop(waiting)
		return worker.QueryResult{}, err
	}
	if err := sender.Send(ctx, frame); err != nil {
		q.drop(waiting)
		return worker.QueryResult{}, fmt.Errorf("ask %s: %w", sender.DeviceID(), err)
	}

	timeout := q.timeout(method)
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case got := <-waiting.answer:
		return got.result, got.err
	case <-timer.C:
		if q.drop(waiting) {
			return worker.QueryResult{}, fmt.Errorf("%s did not answer %s within %s",
				sender.DeviceID(), method, timeout)
		}
		// The answer landed as the timer fired. It is still the answer.
		got := <-waiting.answer
		return got.result, got.err
	case <-ctx.Done():
		if q.drop(waiting) {
			return worker.QueryResult{}, ctx.Err()
		}
		got := <-waiting.answer
		return got.result, got.err
	}
}

// Route hands one machine's answer to the question that asked for it.
func (q *Queries) Route(_ context.Context, sender Sender, frame worker.Frame) error {
	if frame.Kind != "query.result" {
		return fmt.Errorf("queries do not handle frame kind %q", frame.Kind)
	}
	result, err := Decode[worker.QueryResult](frame)
	if err != nil {
		return err
	}
	if err := result.Validate(); err != nil {
		return err
	}
	q.mu.Lock()
	key := questionKey(sender.DeviceID(), result.ID)
	waiting := q.open[key]
	delete(q.open, key)
	q.mu.Unlock()
	if waiting == nil {
		return fmt.Errorf("%s answered question %s, which it was not asked", sender.DeviceID(), result.ID)
	}
	waiting.answer <- answerOutcome{result: result}
	return nil
}

// Abandon ends every question asked of one connection, because the answer can no longer arrive.
func (q *Queries) Abandon(sender Sender) []string {
	if sender == nil {
		return nil
	}
	deviceID, gen := sender.DeviceID(), sender.Generation()
	q.mu.Lock()
	var abandoned []*question
	for key, waiting := range q.open {
		if waiting.deviceID == deviceID && waiting.gen == gen {
			delete(q.open, key)
			abandoned = append(abandoned, waiting)
		}
	}
	q.mu.Unlock()

	ids := make([]string, 0, len(abandoned))
	for _, waiting := range abandoned {
		ids = append(ids, waiting.id)
		waiting.answer <- answerOutcome{err: fmt.Errorf(
			"%s did not answer %s: the connection to it ended", deviceID, waiting.id)}
	}
	return ids
}

// Pending counts the questions still waiting for an answer.
func (q *Queries) Pending() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.open)
}

// track registers a question that is about to be sent.
func (q *Queries) track(sender Sender) *question {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.open == nil {
		q.open = make(map[string]*question)
	}
	q.next++
	waiting := &question{
		deviceID: sender.DeviceID(),
		gen:      sender.Generation(),
		id:       "q-" + strconv.FormatUint(q.next, 10),
		answer:   make(chan answerOutcome, 1),
	}
	q.open[questionKey(waiting.deviceID, waiting.id)] = waiting
	return waiting
}

func (q *Queries) drop(waiting *question) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	key := questionKey(waiting.deviceID, waiting.id)
	if q.open[key] != waiting {
		return false
	}
	delete(q.open, key)
	return true
}

func questionKey(deviceID, id string) string {
	return deviceID + "\x00" + id
}

func queryTimeout(method string) time.Duration {
	switch method {
	case worker.QueryRepoPrepare:
		return 5 * time.Minute
	case worker.QueryTaskDetail, worker.QueryTaskEvents:
		return 30 * time.Second
	case worker.QueryRoutines:
		return 30 * time.Second
	case worker.QueryAgentSessions, worker.QueryAgentHistory:
		return 45 * time.Second
	case worker.QueryPRPublish:
		return 2 * time.Minute
	default:
		return 15 * time.Second
	}
}

func (q *Queries) timeout(method string) time.Duration {
	if q.Timeout != nil {
		if d := q.Timeout(method); d > 0 {
			return d
		}
	}
	return queryTimeout(method)
}

// encodeParams renders one question's params. A method with no params of its own
// sends none, which the answering side reads as its zero value.
func encodeParams(params any) (json.RawMessage, error) {
	if params == nil {
		return nil, nil
	}
	raw, err := json.Marshal(params)
	if err != nil {
		return nil, fmt.Errorf("encode query params: %w", err)
	}
	if len(raw) > worker.MaxQueryParams {
		return nil, fmt.Errorf("query params exceeds %d bytes", worker.MaxQueryParams)
	}
	return raw, nil
}

// hasParams reports whether a question carried a payload at all.
func hasParams(raw json.RawMessage) bool {
	return len(strings.TrimSpace(string(raw))) > 0
}
