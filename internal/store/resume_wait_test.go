package store

import (
	"context"
	"errors"
	"testing"
)

func TestResumeTaskFromWait(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)

	for i, tc := range []struct {
		status, want string
		wantOK       bool
	}{
		{"waiting_approval", "running", true},
		{"waiting_input", "running", true},
		{"succeeded", "succeeded", false},
		{"canceled", "canceled", false},
		{"failed", "failed", false},
	} {
		t.Run(tc.status, func(t *testing.T) {
			id := "01RESUMEWAIT0" + string(rune('A'+i))
			seedTask(t, s, id, func(tk *Task) { tk.Agent, tk.Status = "kin", tc.status })
			err := s.ResumeTaskFromWait(ctx, id, "running", "waiting_approval", "waiting_input")
			if tc.wantOK && err != nil {
				t.Fatalf("resume err = %v", err)
			}
			if !tc.wantOK && !errors.Is(err, ErrConflict) {
				t.Fatalf("resume %s err = %v, want ErrConflict", tc.status, err)
			}
			if got, err := s.GetTask(ctx, id); err != nil || got.Status != tc.want {
				t.Fatalf("task = %+v, err=%v", got, err)
			}
		})
	}

	if err := s.ResumeTaskFromWait(ctx, "", "running", "waiting_approval"); err == nil {
		t.Fatal("empty task id accepted")
	}
	if err := s.ResumeTaskFromWait(ctx, "01X", "running"); err == nil {
		t.Fatal("empty wait states accepted")
	}
}
