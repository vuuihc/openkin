package store

import (
	"context"
	"fmt"
	"testing"
)

func TestRecentCwdsSkipsDirectoriesFromOtherMachines(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "here-old", func(tk *Task) { tk.Cwd, tk.CreatedAt = "/code/old", 1000 })
	seedTask(t, s, "there", func(tk *Task) { tk.Cwd, tk.ExecutingDeviceID, tk.CreatedAt = "/srv/theirs", "studio", 4000 })
	seedTask(t, s, "here-new", func(tk *Task) { tk.Cwd, tk.CreatedAt = "/code/new", 3000 })

	if got, err := s.RecentCwds(ctx, 10); err != nil || fmt.Sprint(got) != "[/code/new /code/old]" {
		t.Fatalf("recent cwds = %v, err=%v", got, err)
	}
}
