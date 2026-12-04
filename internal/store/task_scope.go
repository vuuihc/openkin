package store

import (
	"database/sql"
	"strings"

	"github.com/vuuihc/openkin/internal/remote"
)

// ScopeForPrincipal is the one place that decides what a caller may see.
func ScopeForPrincipal(p remote.Principal) TaskScope {
	switch p.Kind {
	case remote.PrincipalMaster, remote.PrincipalDevice:
		return Unscoped()
	case remote.PrincipalUser:
		if p.Role == RoleOwner {
			return Unscoped()
		}
		return OwnedBy(p.UserID)
	}
	return TaskScope{}
}

// ActsForHolder reports whether a principal acts for whoever holds this machine, rather than as a guest on it.
func ActsForHolder(p remote.Principal) bool { return ScopeForPrincipal(p).All }

// TaskScope narrows a task query to what one caller is allowed to see.
type TaskScope struct {
	// All disables the filter.
	All bool

	// OwnerUserID limits the result to the tasks one account created.
	OwnerUserID string
}

// Unscoped returns a scope that matches every task on this daemon.
func Unscoped() TaskScope { return TaskScope{All: true} }

// OwnedBy returns a scope limited to one account's tasks.
func OwnedBy(userID string) TaskScope {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return TaskScope{}
	}
	return TaskScope{OwnerUserID: userID}
}

// Matches reports whether a task already in hand falls inside the scope.
func (s TaskScope) Matches(t Task) bool { return s.MatchesOwner(t.OwnerUserID) }

// MatchesOwner is Matches for a caller that has the owner but not the whole task, which is the case for every bus message except task_update.
func (s TaskScope) MatchesOwner(ownerUserID string) bool {
	if s.All {
		return true
	}
	return s.OwnerUserID != "" && ownerUserID == s.OwnerUserID
}

// TaskOwner returns the account that owns a task, or "" when it has no owner or does not exist.
func (s *Store) TaskOwner(taskID string) string {
	if s == nil || taskID == "" {
		return ""
	}
	var owner sql.NullString
	if err := s.db.QueryRow(`SELECT owner_user_id FROM tasks WHERE id = ?`, taskID).Scan(&owner); err != nil {
		return ""
	}
	return owner.String
}

func (s TaskScope) predicate(alias string) (string, []any) {
	col := "owner_user_id"
	if alias != "" {
		col = alias + ".owner_user_id"
	}
	switch {
	case s.All:
		return "1=1", nil
	case s.OwnerUserID == "":
		return "1=0", nil
	default:
		return col + " = ?", []any{s.OwnerUserID}
	}
}
