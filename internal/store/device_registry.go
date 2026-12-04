package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Device is one machine known to the Hub.
type Device struct {
	ID           string
	OwnerUserID  string
	Label        string
	Platform     string
	Arch         string
	Role         string
	KinVersion   string
	Capabilities string
	Reachability string
	LastSeenAt   *int64
	CreatedAt    int64
	RevokedAt    *int64
}

// DeviceAgent is one agent runtime on one device, as that device reported it.
type DeviceAgent struct {
	DeviceID     string
	AgentID      string
	Name         string
	Kind         string
	Family       string
	Transport    string
	Installed    bool
	Available    bool
	Version      string
	Reason       string
	DefaultModel string
	Models       []string
	// PermissionModes are the modes the device will actually run a dispatched turn in for this agent.
	PermissionModes []string
	IsDefault       bool
	UpdatedAt       int64
}

// Reachability values for devices.reachability.
const (
	ReachabilityUnknown = "unknown"
	ReachabilityOnline  = "online"
	ReachabilityOffline = "offline"
)

var ErrDeviceNotFound = errors.New("device not found")

// RecordDeviceHello writes what a Node said about itself: the device row and its whole agent inventory, replacing whatever the previous hello...
func (s *Store) RecordDeviceHello(ctx context.Context, deviceID string, device Device, agents []DeviceAgent, now int64) error {
	deviceID = strings.TrimSpace(deviceID)
	if deviceID == "" {
		return errors.New("device id is required")
	}
	if now <= 0 {
		now = time.Now().UnixMilli()
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("record device hello: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO devices (id, label, platform, arch, role, kin_version, capabilities,
		                     reachability, last_seen_at, created_at)
		VALUES (?, ?, ?, ?, 'node', ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			label        = excluded.label,
			platform     = excluded.platform,
			arch         = excluded.arch,
			role         = excluded.role,
			kin_version  = excluded.kin_version,
			capabilities = excluded.capabilities,
			reachability = excluded.reachability,
			last_seen_at = excluded.last_seen_at`,
		deviceID, device.Label, device.Platform, device.Arch,
		device.KinVersion, device.Capabilities,
		ReachabilityOnline, now, now,
	); err != nil {
		return fmt.Errorf("record device hello: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM device_agents WHERE device_id = ?`, deviceID); err != nil {
		return fmt.Errorf("record device hello: clear agents: %w", err)
	}
	for _, agent := range agents {
		agentID := strings.TrimSpace(agent.AgentID)
		if agentID == "" {
			return errors.New("device agent id is required")
		}
		models, err := json.Marshal(agent.Models)
		if err != nil {
			return fmt.Errorf("record device hello: encode models: %w", err)
		}
		modes, err := json.Marshal(agent.PermissionModes)
		if err != nil {
			return fmt.Errorf("record device hello: encode permission modes: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO device_agents (device_id, agent_id, name, kind, family, transport,
			                           installed, available, version, reason, default_model,
			                           models, permission_modes, is_default, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			deviceID, agentID, agent.Name, agent.Kind, agent.Family, agent.Transport,
			boolInt(agent.Installed), boolInt(agent.Available),
			agent.Version, agent.Reason, agent.DefaultModel, string(models),
			string(modes), boolInt(agent.IsDefault), now,
		); err != nil {
			return fmt.Errorf("record device hello: insert agent %s: %w", agentID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("record device hello: %w", err)
	}
	return nil
}

// RegisterLocalDevice records the machine this daemon runs on.
func (s *Store) RegisterLocalDevice(ctx context.Context, device Device, now int64) error {
	deviceID := strings.TrimSpace(device.ID)
	if deviceID == "" {
		return errors.New("device id is required")
	}
	if device.Role == "" {
		device.Role = "hub"
	}
	if now <= 0 {
		now = time.Now().UnixMilli()
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO devices (id, label, platform, arch, role, kin_version, capabilities,
		                     reachability, last_seen_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			label        = excluded.label,
			platform     = excluded.platform,
			arch         = excluded.arch,
			kin_version  = excluded.kin_version,
			reachability = excluded.reachability,
			last_seen_at = excluded.last_seen_at`,
		deviceID, device.Label, device.Platform, device.Arch, device.Role,
		device.KinVersion, device.Capabilities, ReachabilityOnline, now, now,
	); err != nil {
		return fmt.Errorf("register local device: %w", err)
	}
	return nil
}

// TouchDevice records that a device is alive without rewriting its inventory.
func (s *Store) TouchDevice(ctx context.Context, deviceID string, now int64) error {
	if now <= 0 {
		now = time.Now().UnixMilli()
	}
	_, err := s.db.ExecContext(ctx, `
		UPDATE devices SET last_seen_at = ?, reachability = ?
		WHERE id = ?`, now, ReachabilityOnline, strings.TrimSpace(deviceID))
	if err != nil {
		return fmt.Errorf("touch device: %w", err)
	}
	return nil
}

// SetDeviceReachability marks a device online or offline.
func (s *Store) SetDeviceReachability(ctx context.Context, deviceID, reachability string) error {
	if _, err := s.db.ExecContext(ctx, `
		UPDATE devices SET reachability = ? WHERE id = ?`,
		reachability, strings.TrimSpace(deviceID),
	); err != nil {
		return fmt.Errorf("set device reachability: %w", err)
	}
	return nil
}

// GetDevice returns one device, or ErrDeviceNotFound.
func (s *Store) GetDevice(ctx context.Context, id string) (Device, error) {
	device, err := scanDevice(s.db.QueryRowContext(ctx, deviceSelect+` WHERE id = ?`, strings.TrimSpace(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return Device{}, ErrDeviceNotFound
	}
	if err != nil {
		return Device{}, fmt.Errorf("get device: %w", err)
	}
	return device, nil
}

// ListDevices returns every paired device, newest first, with whatever the device has told the Hub about itself.
func (s *Store) ListDevices(ctx context.Context) ([]Device, error) {
	return queryAll(ctx, s.db, "list devices", scanDevice, `
		SELECT c.id, COALESCE(d.owner_user_id, ''), COALESCE(NULLIF(d.label, ''), c.label),
		       COALESCE(d.platform, ''), COALESCE(d.arch, ''), COALESCE(d.role, ''),
		       COALESCE(d.kin_version, ''), COALESCE(d.capabilities, '{}'),
		       COALESCE(d.reachability, ?), COALESCE(d.last_seen_at, c.last_used_at),
		       c.created_at, COALESCE(d.revoked_at, c.revoked_at)
		FROM device_credentials c
		LEFT JOIN devices d ON d.id = c.id
		ORDER BY c.created_at DESC`, ReachabilityUnknown)
}

// ListDeviceAgents returns one device's agent inventory, in a stable order.
func (s *Store) ListDeviceAgents(ctx context.Context, deviceID string) ([]DeviceAgent, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT device_id, agent_id, name, kind, family, transport, installed, available,
		       version, reason, default_model, models, permission_modes, is_default, updated_at
		FROM device_agents WHERE device_id = ? ORDER BY agent_id`, strings.TrimSpace(deviceID))
	if err != nil {
		return nil, fmt.Errorf("list device agents: %w", err)
	}
	defer rows.Close()

	var agents []DeviceAgent
	for rows.Next() {
		var (
			agent                           DeviceAgent
			models, permissionModes         string
			installed, available, isDefault int
		)
		if err := rows.Scan(&agent.DeviceID, &agent.AgentID, &agent.Name, &agent.Kind,
			&agent.Family, &agent.Transport, &installed, &available,
			&agent.Version, &agent.Reason, &agent.DefaultModel, &models,
			&permissionModes, &isDefault, &agent.UpdatedAt); err != nil {
			return nil, fmt.Errorf("list device agents: %w", err)
		}
		agent.Installed = installed != 0
		agent.Available = available != 0
		agent.IsDefault = isDefault != 0
		if models != "" {
			if err := json.Unmarshal([]byte(models), &agent.Models); err != nil {
				return nil, fmt.Errorf("list device agents: decode models for %s: %w", agent.AgentID, err)
			}
		}
		if permissionModes != "" {
			if err := json.Unmarshal([]byte(permissionModes), &agent.PermissionModes); err != nil {
				return nil, fmt.Errorf("list device agents: decode permission modes for %s: %w", agent.AgentID, err)
			}
		}
		agents = append(agents, agent)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list device agents: %w", err)
	}
	return agents, nil
}

const deviceSelect = `
	SELECT id, COALESCE(owner_user_id, ''), label, platform, arch, role, kin_version,
	       capabilities, reachability, last_seen_at, created_at, revoked_at
	FROM devices`

func scanDevice(row rowScanner) (Device, error) {
	var (
		device    Device
		lastSeen  sql.NullInt64
		revokedAt sql.NullInt64
	)
	if err := row.Scan(&device.ID, &device.OwnerUserID, &device.Label, &device.Platform,
		&device.Arch, &device.Role, &device.KinVersion, &device.Capabilities,
		&device.Reachability, &lastSeen, &device.CreatedAt, &revokedAt); err != nil {
		return Device{}, err
	}
	if lastSeen.Valid {
		device.LastSeenAt = &lastSeen.Int64
	}
	if revokedAt.Valid {
		device.RevokedAt = &revokedAt.Int64
	}
	return device, nil
}
