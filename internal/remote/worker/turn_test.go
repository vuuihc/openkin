package worker

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestTurnValidationAndAttachments(t *testing.T) {
	mutateDispatch := func(fn func(*Dispatch)) Dispatch {
		d := validDispatch()
		fn(&d)
		return d
	}
	tooMany := make([]string, MaxResumeTurns+1)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("turn-%d", i)
	}

	evPayload := json.RawMessage(`{"type":"message"}`)
	checkValidations(t, []valCase{
		{"dispatch valid", validDispatch(), "", false},
		{"dispatch resume no cwd", mutateDispatch(func(d *Dispatch) { d.Cwd = ""; d.SessionRef = "abc" }), "", false},
		{"dispatch no turn", mutateDispatch(func(d *Dispatch) { d.TurnID = "  " }), "turn_id is required", true},
		{"dispatch no task", mutateDispatch(func(d *Dispatch) { d.TaskID = "" }), "task_id is required", true},
		{"dispatch no agent", mutateDispatch(func(d *Dispatch) { d.Agent = "" }), "agent is required", true},
		{"dispatch no prompt", mutateDispatch(func(d *Dispatch) { d.Prompt = "   " }), "no prompt", true},
		{"dispatch huge prompt", mutateDispatch(func(d *Dispatch) { d.Prompt = strings.Repeat("x", MaxPrompt+1) }), "exceeds", true},
		{"dispatch huge model", mutateDispatch(func(d *Dispatch) { d.Model = strings.Repeat("m", MaxAgentID+1) }), "model exceeds", true},
		{"dispatch huge session", mutateDispatch(func(d *Dispatch) { d.SessionRef = strings.Repeat("s", MaxSessionRef+1) }), "session_ref exceeds", true},
		{"dispatch huge cwd", mutateDispatch(func(d *Dispatch) { d.Cwd = strings.Repeat("c", MaxCwd+1) }), "cwd exceeds", true},

		{"event valid", TurnEvent{TurnID: "turn-1", Seq: 1, Event: evPayload}, "", false},
		{"event no turn", TurnEvent{Seq: 1, Event: evPayload}, "turn_id is required", true},
		{"event seq 0", TurnEvent{TurnID: "t", Seq: 0, Event: evPayload}, "out of range", true},
		{"event seq neg", TurnEvent{TurnID: "t", Seq: -1, Event: evPayload}, "out of range", true},
		{"event seq over", TurnEvent{TurnID: "t", Seq: MaxTurnSeq + 1, Event: evPayload}, "out of range", true},
		{"event no payload", TurnEvent{TurnID: "t", Seq: 1}, "no payload", true},

		{"started valid", TurnStarted{TurnID: "turn-1"}, "", false},
		{"started empty", TurnStarted{}, "", true},

		{"finish ok", TurnFinish{TurnID: "t", Status: TurnOK}, "", false},
		{"finish error", TurnFinish{TurnID: "t", Status: TurnError}, "", false},
		{"finish canceled", TurnFinish{TurnID: "t", Status: TurnCanceled}, "", false},
		{"finish bad status", TurnFinish{TurnID: "t", Status: "finished"}, "", true},
		{"finish empty turn", TurnFinish{Status: TurnOK}, "", true},

		{"resume empty", TurnResume{}, "", false},
		{"resume list", TurnResume{TurnIDs: []string{"turn-1", "turn-2"}}, "", false},
		{"resume empty id", TurnResume{TurnIDs: []string{""}}, "", true},
		{"resume duplicate", TurnResume{TurnIDs: []string{"turn-1", "turn-1"}}, "", true},
		{"resume over cap", TurnResume{TurnIDs: tooMany}, "", true},
	})

	prompt := "look\n\nAttached image:\n- shot.png: /state/uploads/ab12.png"
	good := Attachment{Path: "/state/uploads/ab12.png", Stored: "ab12.png"}
	withAttach := func(fn func(*Dispatch)) Dispatch {
		d := validDispatch()
		d.Prompt = prompt
		d.Attachments = []Attachment{good}
		if fn != nil {
			fn(&d)
		}
		return d
	}
	d := withAttach(nil)
	frame, err := NewFrame("turn.dispatch", d)
	if err != nil {
		t.Fatal(err)
	}
	var back Dispatch
	if err := json.Unmarshal(frame.Data, &back); err != nil || len(back.Attachments) != 1 || back.Attachments[0] != good {
		t.Fatalf("wire attachments = %+v (%v)", back.Attachments, err)
	}

	manyAttach := make([]Attachment, MaxAttachments+1)
	for i := range manyAttach {
		manyAttach[i] = Attachment{Path: "/state/uploads/f.png", Stored: "f.png"}
	}
	checkValidations(t, []valCase{
		{"attachment valid", d, "", false},
		{"attachment missing from prompt", withAttach(func(d *Dispatch) { d.Attachments[0].Path = "/state/uploads/other.png" }), "does not appear in the prompt", true},
		{"attachment duplicate", withAttach(func(d *Dispatch) { d.Attachments = append(d.Attachments, good) }), "listed twice", true},
		{"attachment unsafe name", withAttach(func(d *Dispatch) { d.Attachments[0].Stored = "../../kin.db" }), "single safe path element", true},
		{"attachment empty path", withAttach(func(d *Dispatch) { d.Attachments[0].Path = "" }), "path is required", true},
		{"attachment control char", withAttach(func(d *Dispatch) { d.Attachments[0].Path = "/state/uploads/a\nb.png" }), "control character", true},
		{"attachment path oversize", withAttach(func(d *Dispatch) { d.Attachments[0].Path = "/" + strings.Repeat("a", MaxAttachmentPath) }), "exceeds", true},
		{"attachment too many", withAttach(func(d *Dispatch) { d.Attachments = manyAttach }), "more than", true},
	})
}
