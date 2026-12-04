package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// The vocabulary of a decision, on the wire.
const (
	ApprovalApproved = "approved"
	ApprovalDenied   = "denied"
	ApprovalExpired  = "expired"
)

const (
	MaxApprovalID      = 128
	MaxApprovalKind    = 64
	MaxApprovalPayload = 256 << 10
	MaxApprovalAgent   = 128
	MaxApprovalModel   = 256
	MaxApprovalError   = 512
)

// ApprovalRequest is a Node asking its Hub to put a permission question in front of a person.
type ApprovalRequest struct {
	RequestID string          `json:"request_id"`
	TurnID    string          `json:"turn_id"`
	Kind      string          `json:"kind,omitempty"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	Agent     string          `json:"agent,omitempty"`
	Step      int             `json:"step,omitempty"`
	Model     string          `json:"model,omitempty"`
}

// ApprovalStatus is the Hub's answer to one request: taken, or refused with a reason.
type ApprovalStatus struct {
	RequestID  string `json:"request_id"`
	ApprovalID string `json:"approval_id,omitempty"`
	Error      string `json:"error,omitempty"`
}

// ApprovalDecision is how a request that the Hub took ended.
type ApprovalDecision struct {
	RequestID string `json:"request_id"`
	Decision  string `json:"decision"`
}

func (r ApprovalRequest) Validate() error {
	if err := validateApprovalID("request_id", r.RequestID); err != nil {
		return err
	}
	if err := validateApprovalID("turn_id", r.TurnID); err != nil {
		return err
	}
	if len(r.Kind) > MaxApprovalKind {
		return fmt.Errorf("kind exceeds %d characters", MaxApprovalKind)
	}
	if len(r.Payload) > MaxApprovalPayload {
		return fmt.Errorf("payload exceeds %d bytes", MaxApprovalPayload)
	}
	if len(r.Agent) > MaxApprovalAgent {
		return fmt.Errorf("agent exceeds %d characters", MaxApprovalAgent)
	}
	if r.Step < 0 {
		return errors.New("step must be >= 0")
	}
	if len(r.Model) > MaxApprovalModel {
		return fmt.Errorf("model exceeds %d characters", MaxApprovalModel)
	}
	return nil
}

func (s ApprovalStatus) Validate() error {
	if err := validateApprovalID("request_id", s.RequestID); err != nil {
		return err
	}
	if strings.TrimSpace(s.ApprovalID) == "" && strings.TrimSpace(s.Error) == "" {
		return errors.New("status must carry an approval id or a reason")
	}
	if strings.TrimSpace(s.ApprovalID) != "" && strings.TrimSpace(s.Error) != "" {
		return errors.New("status cannot be both accepted and refused")
	}
	if len(s.ApprovalID) > MaxApprovalID {
		return fmt.Errorf("approval_id exceeds %d characters", MaxApprovalID)
	}
	if len(s.Error) > MaxApprovalError {
		return fmt.Errorf("error exceeds %d characters", MaxApprovalError)
	}
	return nil
}

func (d ApprovalDecision) Validate() error {
	if err := validateApprovalID("request_id", d.RequestID); err != nil {
		return err
	}
	switch d.Decision {
	case ApprovalApproved, ApprovalDenied, ApprovalExpired:
		return nil
	default:
		return fmt.Errorf("unsupported decision %q", d.Decision)
	}
}

func validateApprovalID(field, value string) error {
	if strings.TrimSpace(value) == "" {
		return fmt.Errorf("%s is required", field)
	}
	if len(value) > MaxApprovalID {
		return fmt.Errorf("%s exceeds %d characters", field, MaxApprovalID)
	}
	return nil
}
