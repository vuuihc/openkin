package provider

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/vuuihc/openkin/internal/store"
)

// ErrInvalidConfig marks caller-supplied provider or settings values that fail validation.
var ErrInvalidConfig = errors.New("invalid provider configuration")

var registryWriteMu sync.Mutex

// UpsertRegistryEntry inserts or updates one entry in the durable provider registry.
func UpsertRegistryEntry(
	ctx context.Context,
	st *store.Store,
	entry Entry,
	makeActive bool,
	clearAPIKey bool,
	preserveStream bool,
) (Registry, error) {
	registryWriteMu.Lock()
	defer registryWriteMu.Unlock()

	reg, err := LoadRegistry(ctx, st)
	if err != nil {
		return Registry{}, err
	}
	id := strings.TrimSpace(entry.ID)
	prev, existed := reg.ByID(id)
	var oldKey string
	if existed {
		if preserveStream {
			entry.Stream = prev.Stream
		}
		if len(entry.SupportsAgents) == 0 && len(prev.SupportsAgents) > 0 {
			entry.SupportsAgents = append([]string(nil), prev.SupportsAgents...)
		}
		if len(entry.Models) == 0 && len(prev.Models) > 0 {
			entry.Models = append([]ModelSpec(nil), prev.Models...)
		}
		if entry.Enabled == nil && prev.Enabled != nil {
			enabled := *prev.Enabled
			entry.Enabled = &enabled
		}
		if clearAPIKey {
			oldKey = prev.APIKey
			entry.APIKey = ""
			for i := range reg.Entries {
				if reg.Entries[i].ID == prev.ID {
					reg.Entries[i].APIKey = ""
					break
				}
			}
		}
	}
	if strings.TrimSpace(entry.Name) == "" {
		entry.Name = defaultEntryName(entry)
	}
	next, err := reg.WithEntry(entry, makeActive)
	if err != nil {
		return Registry{}, fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	if err := SaveRegistry(ctx, st, next); err != nil {
		return Registry{}, err
	}
	if clearAPIKey && existed && oldKey != "" {
		_ = DeleteEntrySecret(entry.ID, oldKey)
	}
	return next, nil
}

// DeleteRegistryEntry removes a provider entry after validating the identifier.
func DeleteRegistryEntry(ctx context.Context, st *store.Store, id string) (Registry, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return Registry{}, fmt.Errorf("%w: provider id is required", ErrInvalidConfig)
	}
	registryWriteMu.Lock()
	defer registryWriteMu.Unlock()
	return DeleteEntry(ctx, st, id)
}

// SetActiveRegistryEntry activates an existing valid provider entry.
func SetActiveRegistryEntry(ctx context.Context, st *store.Store, id string) (Registry, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return Registry{}, fmt.Errorf("%w: provider id is required", ErrInvalidConfig)
	}
	registryWriteMu.Lock()
	defer registryWriteMu.Unlock()

	reg, err := LoadRegistry(ctx, st)
	if err != nil {
		return Registry{}, err
	}
	entry, ok := reg.ByID(id)
	if !ok {
		return Registry{}, fmt.Errorf("unknown provider id %q", id)
	}
	if err := entry.Validate(); err != nil {
		return Registry{}, fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	reg.ActiveID = entry.ID
	if err := SaveRegistry(ctx, st, reg); err != nil {
		return Registry{}, err
	}
	return reg, nil
}

// SaveSettingsWithLegacyProvider atomically updates arbitrary settings alongside
// legacy provider.* keys mapped onto the active provider registry entry.
func SaveSettingsWithLegacyProvider(
	ctx context.Context,
	st *store.Store,
	values map[string]string,
	clearAPIKey bool,
) error {
	registryWriteMu.Lock()
	defer registryWriteMu.Unlock()

	reg, err := LoadRegistry(ctx, st)
	if err != nil {
		return err
	}
	entry, hasActive := reg.Active()
	if !hasActive {
		entry = Entry{ID: "legacy"}
	}
	var oldKey string
	if v, ok := values[KeyKind]; ok {
		entry.Kind = v
	}
	if v, ok := values[KeyBaseURL]; ok {
		entry.BaseURL = v
	}
	if v, ok := values[KeyModel]; ok {
		entry.Model = v
	}
	if v, ok := values[KeyStream]; ok {
		entry.Stream = parseBoolSetting(v)
	}
	if clearAPIKey {
		oldKey = entry.APIKey
		entry.APIKey = ""
		if hasActive {
			for i := range reg.Entries {
				if reg.Entries[i].ID == entry.ID {
					reg.Entries[i].APIKey = ""
					break
				}
			}
		}
	} else if v, ok := values[KeyAPIKey]; ok && strings.TrimSpace(v) != "" && !looksMasked(v) {
		entry.APIKey = v
	}

	if !hasActive && strings.TrimSpace(entry.BaseURL) == "" && strings.TrimSpace(entry.Model) == "" && strings.TrimSpace(entry.APIKey) == "" {
		return st.SetSettings(ctx, values)
	}
	if strings.TrimSpace(entry.Name) == "" {
		entry.Name = defaultEntryName(entry)
	}
	next, err := reg.WithEntry(entry, true)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	merged, err := RegistrySettings(next)
	if err != nil {
		return err
	}
	for k, v := range values {
		switch k {
		case KeyKind, KeyBaseURL, KeyAPIKey, KeyModel, KeyStream, KeyProviders, KeyActiveProvider:
			continue
		default:
			merged[k] = v
		}
	}
	if err := st.SetSettings(ctx, merged); err != nil {
		return err
	}
	if clearAPIKey && hasActive && oldKey != "" {
		_ = DeleteEntrySecret(entry.ID, oldKey)
	}
	return nil
}
