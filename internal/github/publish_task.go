package github

import (
	"context"
	"fmt"
	"strings"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

// PublishReport is what a publish did, in the shape the console reads.
type PublishReport struct {
	TaskID string `json:"task_id"`
	// Repo and Branch are what the machine published, which is the checkout's answer rather than this Hub's memory of where the session started.
	Repo   string `json:"repo,omitempty"`
	Branch string `json:"branch,omitempty"`
	// Pushed reports that the branch is on the remote, which can be true with no pull request: see Reason.
	Pushed bool   `json:"pushed,omitempty"`
	Number int    `json:"number,omitempty"`
	URL    string `json:"url,omitempty"`
	// Blocked names why nothing was pushed, in the machine's vocabulary.
	Blocked string `json:"blocked,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

// RecordPublish writes down what a machine said about publishing one task's checkout, and answers with what it wrote.
func (s *Service) RecordPublish(ctx context.Context, taskID, title string, answer worker.PRPublishResult) (PublishReport, error) {
	report := PublishReport{
		TaskID:  taskID,
		Repo:    answer.Repo,
		Branch:  answer.Branch,
		Pushed:  answer.Pushed,
		Number:  answer.Number,
		URL:     answer.URL,
		Blocked: answer.Blocked,
		Reason:  answer.Reason,
	}
	if report.Blocked != "" {
		// Nothing was pushed, so nothing is written: a refusal that overwrote the
		// row would erase the last true thing the panel knows.
		return report, nil
	}
	if !report.Pushed {
		return report, fmt.Errorf("the machine answered without publishing and without saying why")
	}

	repo, ok := ParseCanonical(answer.Repo)
	if !ok || strings.TrimSpace(answer.Branch) == "" {
		return report, fmt.Errorf("the machine published something this Hub cannot name: %q on %q",
			answer.Repo, answer.Branch)
	}

	if answer.Number > 0 {
		number := answer.Number
		res := LookupResult{Source: SourceGH, PR: &PullRequest{
			Number:  &number,
			URL:     answer.URL,
			Title:   title,
			State:   "open",
			HeadOID: answer.HeadOID,
		}}
		if err := s.record(ctx, Target{TaskID: taskID, Repo: repo, Branch: answer.Branch}, res, s.now()); err != nil {
			return report, err
		}
	}
	recorded, moved := repo.Canonical(), answer.Branch
	_ = s.store.UpdateTask(ctx, taskID, store.TaskPatch{
		WorkspaceRepo:   &recorded,
		WorkspaceBranch: &moved,
	})
	return report, nil
}
