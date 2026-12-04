package api

import (
	"net/http"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/hub/workers"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestWorkerAPIScopesLeaseToDeviceAndRevocation(t *testing.T) {
	s, master := newTestServer(t)
	h := s.Handler()
	deviceToken, deviceID := pairDevice(t, h, master)
	hello := worker.Hello{
		Version: worker.ProtocolVersion, WorkerID: "remote-1",
		Agents: []worker.Agent{{ID: "kin", Installed: true, Available: true}}, MaxConcurrent: 1,
	}

	reg := doJSON[workers.Record](t, h, http.MethodPost, "/api/workers/register", deviceToken, hello, http.StatusCreated)
	if reg.OwnerDeviceID != deviceID || reg.State != workers.StateOnline {
		t.Fatalf("registered = %+v", reg)
	}
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/workers/register", master, hello), http.StatusForbidden)

	hb := worker.Heartbeat{WorkerID: reg.WorkerID, LeaseID: reg.Lease.ID, At: time.Now().UnixMilli()}
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/workers/heartbeat", deviceToken, hb), http.StatusOK)
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/workers", deviceToken, nil), http.StatusOK)
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/workers", master, nil), http.StatusOK)

	otherToken, _ := pairDevice(t, h, master)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/workers/heartbeat", otherToken, hb), http.StatusForbidden)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+deviceID+"/revoke", master, nil), http.StatusNoContent)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/workers/heartbeat", deviceToken, hb), http.StatusUnauthorized)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/workers/"+reg.WorkerID+"/revoke", master, nil), http.StatusNoContent)
}

func TestCancelWorkerStepStatusCodes(t *testing.T) {
	s, token := newTestServer(t)
	const taskID = "01WORKERCANCELAPI000000001"
	seedTask(t, s.Store, taskID)

	for _, tc := range []struct {
		name, path string
		want       int
	}{
		{"settled step", "/api/tasks/" + taskID + "/workers/run-1/0/cancel", http.StatusConflict},
		{"unknown task", "/api/tasks/01NOSUCHTASK000000000001/workers/run-1/0/cancel", http.StatusNotFound},
		{"non-numeric index", "/api/tasks/" + taskID + "/workers/run-1/abc/cancel", http.StatusBadRequest},
		{"negative index", "/api/tasks/" + taskID + "/workers/run-1/-1/cancel", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mustStatus(t, doHTTP(t, s.Handler(), http.MethodPost, tc.path, token, nil), tc.want)
		})
	}
}
