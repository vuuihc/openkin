package node

import (
	"context"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

type fakeTaskReader struct {
	taskID, eventsID string
	sinceSeq, limit  int
	task, events     RoutineAnswer
}

func (f *fakeTaskReader) Task(_ context.Context, id string) (RoutineAnswer, error) {
	f.taskID = id
	return f.task, nil
}

func (f *fakeTaskReader) TaskEvents(_ context.Context, id string, sinceSeq, limit int) (RoutineAnswer, error) {
	f.eventsID, f.sinceSeq, f.limit = id, sinceSeq, limit
	return f.events, nil
}

func TestResponderTasks(t *testing.T) {
	r, conn := responderOn(t, t.TempDir())
	if reason := refusePut(t, r, conn, worker.QueryTaskDetail, worker.TaskDetailParams{ID: "t-1"}); !strings.Contains(reason, "tasks") {
		t.Fatalf("no reader = %q", reason)
	}

	reader := &fakeTaskReader{
		task:   RoutineAnswer{Status: 200, ContentType: "application/json", Body: []byte(`{"id":"t-1","title":"run"}`)},
		events: RoutineAnswer{Status: 200, ContentType: "application/json", Body: []byte(`[{"seq":3}]`)},
	}
	r.Tasks = reader

	// Multi-segment ID refused before touching reader.
	if reason := refusePut(t, r, conn, worker.QueryTaskDetail, worker.TaskDetailParams{ID: "../events"}); !strings.Contains(reason, "path segment") || reader.taskID != "" {
		t.Fatalf("traversal = %q taskID=%q", reason, reader.taskID)
	}

	detail := putInto[worker.ConsoleResult](t, r, conn, worker.QueryTaskDetail, worker.TaskDetailParams{ID: "t-1"})
	if detail.Status != 200 || string(detail.Body) != `{"id":"t-1","title":"run"}` || reader.taskID != "t-1" {
		t.Fatalf("detail=%+v taskID=%q", detail, reader.taskID)
	}
	ev := putInto[worker.ConsoleResult](t, r, conn, worker.QueryTaskEvents, worker.TaskEventsParams{ID: "t-1", SinceSeq: 2, Limit: 80})
	if string(ev.Body) != `[{"seq":3}]` || reader.eventsID != "t-1" || reader.sinceSeq != 2 || reader.limit != 80 {
		t.Fatalf("events=%+v reader=%+v", ev, reader)
	}

	reader.task = RoutineAnswer{Status: 200, Body: make([]byte, worker.MaxTaskResponse+1)}
	if reason := refusePut(t, r, conn, worker.QueryTaskDetail, worker.TaskDetailParams{ID: "t-1"}); !strings.Contains(reason, "over the") {
		t.Fatalf("oversized = %q", reason)
	}
}
