//go:build darwin || linux

package server

import (
	"bytes"
	"io"
	"os"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

func timestampStderr() {
	timestampOnce.Do(func() {
		origFD, err := syscall.Dup(2)
		if err != nil {
			return
		}
		syscall.CloseOnExec(origFD)
		target := os.NewFile(uintptr(origFD), "stderr") // dup'ed, so closing fd 2 later leaves it open
		r, w, err := os.Pipe()
		if err != nil {
			_ = target.Close()
			return
		}
		done := make(chan struct{})
		go func() {
			defer close(done)
			buf := make([]byte, 32*1024)
			var carry []byte
			for {
				n, err := r.Read(buf)
				if n > 0 {
					carry = appendTimestamp(carry, buf[:n], target)
				}
				if err != nil {
					if len(carry) > 0 {
						_, _ = target.Write(carry)
					}
					return
				}
			}
		}()
		if err := unix.Dup2(int(w.Fd()), 2); err != nil {
			// Without the splice the log is still complete, just not
			// timestamped; closing the pipe end takes the goroutine with it.
			_ = w.Close()
			_ = r.Close()
			_ = target.Close()
			return
		}
		// The descriptor now holds its own reference to the pipe; this one
		// would keep the write end alive even if everything else closed it.
		_ = w.Close()
		timestampFlushed = done
	})
}

// flushTimestampStderr closes the spliced write end (fd 2) so the reader goroutine sees EOF, then waits for it to finish writing the original descriptor.
func flushTimestampStderr() {
	if timestampFlushed == nil {
		return
	}
	_ = syscall.Close(2)
	<-timestampFlushed
	fd, err := syscall.Open(os.DevNull, syscall.O_WRONLY, 0)
	if err != nil {
		return
	}
	if fd != 2 {
		_ = unix.Dup2(fd, 2)
		_ = syscall.Close(fd)
	}
}

var (
	timestampOnce    sync.Once
	timestampFlushed chan struct{}
)

func appendTimestamp(carry, chunk []byte, dst io.Writer) []byte {
	buf := append(carry, chunk...)
	for len(buf) > 0 {
		idx := bytes.IndexByte(buf, '\n')
		if idx < 0 {
			return buf
		}
		line := buf[:idx+1]
		buf = buf[idx+1:]
		if len(bytes.TrimSpace(line)) == 0 {
			_, _ = dst.Write(line)
			continue
		}
		_, _ = dst.Write([]byte(time.Now().Format("2006-01-02 15:04:05.000 ")))
		_, _ = dst.Write(line)
	}
	return nil
}

// timestampWriter is the same line-stamping rule as a Writer, for callers (and
// tests) that hold an io.Writer rather than a descriptor.
type timestampWriter struct {
	w  io.Writer
	mu sync.Mutex
	c  []byte // the partial line carried from the last Write
}

func newTimestampWriter(w io.Writer) *timestampWriter {
	return &timestampWriter{w: w}
}

func (t *timestampWriter) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	// The whole of p counts as written once it is handed over, including a
	// partial trailing line: io.Writer semantics keep callers honest.
	n := len(p)
	t.c = appendTimestamp(t.c, p, t.w)
	return n, nil
}
