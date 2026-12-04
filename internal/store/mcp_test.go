package store

import (
	"context"
	"testing"
)

func TestMCPMigration020AndTaskOrigin(t *testing.T) {
	ctx := context.Background()
	st, path := openTempStore(t)
	up := reopenAfterSQL(t, st, path, `DROP TABLE mcp_audit_calls; DROP TABLE mcp_idempotency; PRAGMA user_version = 19;`)
	if schemaVersionOf(t, up) != schemaVersion {
		t.Fatalf("version = %d, want %d", schemaVersionOf(t, up), schemaVersion)
	}
	if err := up.RecordMCPAuditCall(ctx, MCPAuditCall{ID: "mcp-audit-migration", OccurredAt: 1, Method: "ping"}); err != nil {
		t.Fatal(err)
	}

	origin := MCPTaskOrigin{
		TaskID: "reserved-before-create", PrincipalKind: "master", PrincipalID: "master",
		ClientID: "client", SessionID: "session", CreatedAt: NowMilli(),
	}
	if err := up.RecordMCPTaskOrigin(ctx, origin); err != nil {
		t.Fatal(err)
	}
	if got, err := up.GetMCPTaskOrigin(ctx, origin.TaskID); err != nil || got.TaskID != origin.TaskID {
		t.Fatalf("origin = %+v, err=%v", got, err)
	}
}
