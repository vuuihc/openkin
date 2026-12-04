//go:build !darwin && !linux

package server

func timestampStderr() {}

func flushTimestampStderr() {}
