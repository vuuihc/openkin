package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/hub/workers"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

type workerResponse struct {
	workers.Record
}

func (s *Server) handleRegisterWorker(w http.ResponseWriter, r *http.Request) {
	if s.Workers == nil {
		writeError(w, http.StatusNotImplemented, "remote workers are disabled")
		return
	}
	principal, ok := remote.PrincipalFromContext(r.Context())
	if !ok || principal.Kind != remote.PrincipalDevice || strings.TrimSpace(principal.DeviceID) == "" {
		writeError(w, http.StatusForbidden, "paired device token required")
		return
	}
	var hello worker.Hello
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, worker.MaxFrameBytes)).Decode(&hello); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	record, err := s.Workers.RegisterForOwner(hello, principal.DeviceID)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, workers.ErrWorkerExists) {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, workerResponse{Record: record})
}

func (s *Server) handleHeartbeatWorker(w http.ResponseWriter, r *http.Request) {
	if s.Workers == nil {
		writeError(w, http.StatusNotImplemented, "remote workers are disabled")
		return
	}
	principal, ok := remote.PrincipalFromContext(r.Context())
	if !ok || principal.Kind != remote.PrincipalDevice || strings.TrimSpace(principal.DeviceID) == "" {
		writeError(w, http.StatusForbidden, "paired device token required")
		return
	}
	var heartbeat worker.Heartbeat
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&heartbeat); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	record, err := s.Workers.HeartbeatForOwner(heartbeat, principal.DeviceID)
	if err != nil {
		status := http.StatusBadRequest
		switch {
		case errors.Is(err, workers.ErrWorkerNotFound):
			status = http.StatusNotFound
		case errors.Is(err, workers.ErrWorkerRevoked), errors.Is(err, workers.ErrLeaseExpired):
			status = http.StatusConflict
		case errors.Is(err, workers.ErrWorkerOwner):
			status = http.StatusForbidden
		case errors.Is(err, workers.ErrWorkerExists):
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, workerResponse{Record: record})
}

func (s *Server) handleListWorkers(w http.ResponseWriter, r *http.Request) {
	if s.Workers == nil {
		writeJSON(w, http.StatusOK, []workers.Record{})
		return
	}
	records := s.Workers.List()
	if principal, ok := remote.PrincipalFromContext(r.Context()); ok && principal.Kind == remote.PrincipalDevice {
		filtered := records[:0]
		for _, record := range records {
			if record.OwnerDeviceID == principal.DeviceID {
				filtered = append(filtered, record)
			}
		}
		records = filtered
	}
	if records == nil {
		records = []workers.Record{}
	}
	writeJSON(w, http.StatusOK, records)
}

func (s *Server) handleRevokeWorker(w http.ResponseWriter, r *http.Request) {
	if s.Workers == nil {
		writeError(w, http.StatusNotImplemented, "remote workers are disabled")
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "worker id is required")
		return
	}
	if _, err := s.Workers.Revoke(id, time.Now()); errors.Is(err, workers.ErrWorkerNotFound) {
		writeError(w, http.StatusNotFound, "worker not found")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
