package node

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

// RoutineAnswer is one routine request's answer from this machine's console.
type RoutineAnswer struct {
	Status      int
	ContentType string
	Body        []byte
}

// RoutineCaller runs one routine request against this machine's own console.
type RoutineCaller func(ctx context.Context, asked worker.RoutinesParams) (RoutineAnswer, error)

// LocalRoutineCaller returns a caller that sends the request to this daemon's own loopback console.
func LocalRoutineCaller(baseURL string, token func() string) RoutineCaller {
	base := strings.TrimRight(baseURL, "/")
	client := &http.Client{Timeout: queryTimeout(worker.QueryRoutines) - 5*time.Second}
	return func(ctx context.Context, asked worker.RoutinesParams) (RoutineAnswer, error) {
		if err := asked.Validate(); err != nil {
			return RoutineAnswer{}, err
		}
		req, err := http.NewRequestWithContext(ctx, asked.Method, base+asked.Path, bytes.NewReader(asked.Body))
		if err != nil {
			return RoutineAnswer{}, fmt.Errorf("routine request: %w", err)
		}
		req.Header.Set("Authorization", "Bearer "+token())
		if len(asked.Body) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := client.Do(req)
		if err != nil {
			return RoutineAnswer{}, fmt.Errorf("routine request: %w", err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(io.LimitReader(resp.Body, worker.MaxRoutineResponse+1))
		if err != nil {
			return RoutineAnswer{}, fmt.Errorf("read routine answer: %w", err)
		}
		if len(body) > worker.MaxRoutineResponse {
			return RoutineAnswer{}, fmt.Errorf("the routine answer is %d bytes, over the %d-byte limit",
				len(body), worker.MaxRoutineResponse)
		}
		return RoutineAnswer{
			Status:      resp.StatusCode,
			ContentType: resp.Header.Get("Content-Type"),
			Body:        body,
		}, nil
	}
}
