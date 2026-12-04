package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"time"
)

const maxSuperviseRestarts = 3

func runSupervise(ctx context.Context, serveArgs []string) error {
	args := append([]string{"serve"}, serveArgs...)
	for attempt := 0; attempt <= maxSuperviseRestarts; attempt++ {
		cmd := exec.Command(os.Args[0], args...)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		err := cmd.Start()
		startFailed := err != nil
		if !startFailed {
			done := make(chan error, 1)
			go func() { done <- cmd.Wait() }()
			select {
			case <-ctx.Done():
				_ = cmd.Process.Signal(syscall.SIGTERM)
				<-done
				return nil
			case err = <-done:
			}
		}
		if ctx.Err() != nil {
			return nil
		}
		if exitsWith(err, stateDirBusyExit) {
			return errStateDirBusy
		}
		if attempt == maxSuperviseRestarts {
			if startFailed {
				return fmt.Errorf("start daemon: %w", err)
			}
			return fmt.Errorf("daemon exited after %d restarts: %w", attempt, err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Duration(1<<attempt) * time.Second):
		}
	}
	return nil
}

func exitsWith(err error, code int) bool {
	var exit *exec.ExitError
	return errors.As(err, &exit) && exit.ExitCode() == code
}
