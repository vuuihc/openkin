package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

const (
	// authenticatedFloor is how long an answer read through gh is served as is.
	authenticatedFloor = 3 * time.Minute
	// anonymousFloor is the same for a credential-free read.
	anonymousFloor = 20 * time.Minute
)

const anonymousBudgetPerHour = 10

const anonymousRateLimitBackoff = 15 * time.Minute

const ghReprobeInterval = 5 * time.Minute

// Target is the pair this package observes: a branch of a repository, on behalf of a task.
type Target struct {
	TaskID string
	Repo   Repo
	Branch string
	// Device names the machine holding the checkout, or is empty when this daemon holds it.
	Device string
	// Dir is that checkout's directory on that machine.
	Dir string
	// DirReason is why the checkout could not be located on Device, set instead of Dir when the task has a workspace identity that machine cannot place.
	DirReason string
}

// Machines is the Hub's own view of the paired machines, as this package needs it.
type Machines interface {
	// RunsElsewhere reports whether a task's turns run on another machine.
	RunsElsewhere(t store.Task) bool
	// RemoteWorkspaceCwd resolves where a task's work sits on that machine, and reports false when it cannot be resolved there.
	RemoteWorkspaceCwd(ctx context.Context, t store.Task) (string, bool, error)
	// Ask puts one question to one machine and decodes its answer.
	Ask(ctx context.Context, device, method string, params, out any) error
}

const remoteObserveTimeout = 45 * time.Second

// GHStatus describes whether the preferred credential source is usable, so the console can explain an anonymous read instead of silently...
type GHStatus struct {
	Available bool   `json:"available"`
	Detail    string `json:"detail,omitempty"`
}

// Snapshot is everything the console needs to render the pull-request area of a task.
type Snapshot struct {
	Observations []store.PRObservation `json:"observations"`
	Repo         string                `json:"repo,omitempty"`
	Branch       string                `json:"branch,omitempty"`
	GH           GHStatus              `json:"gh"`
	// Notice explains a degraded read in one sentence, or is empty.
	Notice string `json:"notice,omitempty"`
}

// Service reads pull-request state and caches it.
type Service struct {
	store    *store.Store
	resolver workspace.AnchorResolver
	// anon is the credential-free reader. Held as the interface so tests can
	// substitute a transport and exercise the whole observe path offline.
	anon     apiRunner
	machines Machines

	// now is injectable so tests do not depend on wall-clock timing.
	now func() time.Time

	mu       sync.Mutex
	ghClient *GHClient
	// ghRetryAfter is when a failed gh resolution may be attempted again.
	ghRetryAfter time.Time
	ghBroken     time.Time
	ghReason     string

	anonLimitedUntil time.Time
	anonWindow       time.Time
	anonUsed         int

	inflight map[observeKey]*inflight
}

// NewService builds the service with the machine's own credentials.
func NewService(st *store.Store) *Service {
	return &Service{
		store:    st,
		resolver: workspace.NewAnchorResolver(),
		anon:     newHTTPReader(),
		now:      time.Now,
	}
}

// SetClock replaces the time source. Tests only.
func (s *Service) SetClock(now func() time.Time) { s.now = now }

// SetMachines gives the service the Hub's paired machines.
func (s *Service) SetMachines(m Machines) { s.machines = m }

func (s *Service) resolveLocked() {
	if s.ghClient != nil {
		return
	}
	if !s.ghRetryAfter.IsZero() && s.now().Before(s.ghRetryAfter) {
		return
	}
	if bin, err := ResolveGH(); err == nil {
		s.ghClient = &GHClient{Bin: bin}
		s.ghReason = ""
		return
	} else {
		s.ghReason = err.Error()
	}
	s.ghRetryAfter = s.now().Add(ghReprobeInterval)
}

// ghReaderFor returns the gh-backed reader, or nil when gh is absent or was
// recently found unusable.
func (s *Service) ghReaderFor() *GHClient {
	if !s.ghUsable() {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ghClient
}

// ghUsable reports whether the gh-backed reader would answer a query made now.
func (s *Service) ghUsable() bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.resolveLocked()
	return s.ghClient != nil && (s.ghBroken.IsZero() || !s.now().Before(s.ghBroken))
}

func (s *Service) nextReadIsAnonymous(source string) bool {
	return source == SourceAnonymous || !s.ghUsable()
}

// floorFor is how long a row is served from cache before another query is worth
// making.
func (s *Service) floorFor(source string) time.Duration {
	if s.nextReadIsAnonymous(source) {
		return anonymousFloor
	}
	return authenticatedFloor
}

// noteAnonymousOutcome remembers that the shared quota is spent, so the next few
// attempts are not made only to be refused.
func (s *Service) noteAnonymousOutcome(err error) {
	if !errors.Is(err, ErrRateLimited) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.anonLimitedUntil = s.now().Add(anonymousRateLimitBackoff)
}

// anonymousBackoffRemaining reports how long the anonymous reader is benched for,
// or zero if it may be tried.
func (s *Service) anonymousBackoffRemaining() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.anonLimitedUntil.Sub(s.now())
}

// claimAnonymousBudget reports whether the background pass may spend one
// anonymous lookup now, and records it if so.
func (s *Service) claimAnonymousBudget(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.anonWindow.IsZero() || now.Sub(s.anonWindow) >= time.Hour {
		s.anonWindow = now
		s.anonUsed = 0
	}
	if s.anonUsed >= anonymousBudgetPerHour {
		return false
	}
	s.anonUsed++
	return true
}

// noteGHFailure remembers a credential failure so the next few refreshes skip
// straight to the fallback.
func (s *Service) noteGHFailure(err error) {
	if !errors.Is(err, ErrNotAuthenticated) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ghBroken = s.now().Add(ghReprobeInterval)
	s.ghReason = err.Error()
}

// Status reports whether the preferred source is usable right now.
func (s *Service) Status() GHStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.resolveLocked()
	switch {
	case s.ghClient != nil && (s.ghBroken.IsZero() || !s.now().Before(s.ghBroken)):
		return GHStatus{Available: true}
	default:
		return GHStatus{Available: false, Detail: s.ghReason}
	}
}

var errBudgetSpent = errors.New("anonymous budget for this hour is spent")

func (s *Service) query(ctx context.Context, repo Repo, branch string, maySpendAnonymous bool) (LookupResult, error) {
	var ghErr error
	if client := s.ghReaderFor(); client != nil {
		res, err := lookup(ctx, ghReader{client: *client}, repo, branch)
		if err == nil {
			return res, nil
		}
		ghErr = err
		s.noteGHFailure(err)
	}

	// An exhausted quota refills on GitHub's schedule, not on this loop's, so a
	// request made during the backoff is spent only to be refused.
	var anonErr error
	if remaining := s.anonymousBackoffRemaining(); remaining > 0 {
		anonErr = fmt.Errorf("%w: backing off for another %s", ErrRateLimited, remaining.Round(time.Second))
	} else if maySpendAnonymous && !s.claimAnonymousBudget(s.now()) {
		anonErr = errBudgetSpent
	} else {
		var res LookupResult
		res, anonErr = lookup(ctx, s.anon, repo, branch)
		if anonErr == nil {
			return res, nil
		}
		s.noteAnonymousOutcome(anonErr)
	}
	if ghErr != nil {
		return LookupResult{}, fmt.Errorf("%w: gh: %w; anonymous: %w", errBothFailed, ghErr, anonErr)
	}
	return LookupResult{}, fmt.Errorf("%w: anonymous: %w", errBothFailed, anonErr)
}

// Observe refreshes one target and returns the best state known afterwards.
func (s *Service) Observe(ctx context.Context, t Target) (store.PRObservation, error) {
	return s.observe(ctx, t, false)
}

type observeKey struct {
	repo, branch string
	maySpend     bool
	device, dir  string
	reason       string
}

// observeKeyFor is the identity of the question one target asks.
func observeKeyFor(t Target, maySpendAnonymous bool) observeKey {
	if t.Device != "" {
		return observeKey{device: t.Device, dir: t.Dir, reason: t.DirReason}
	}
	return observeKey{repo: t.Repo.Canonical(), branch: t.Branch, maySpend: maySpendAnonymous}
}

type inflight struct {
	done        chan struct{}
	observation store.PRObservation
	err         error
}

func (s *Service) observe(ctx context.Context, t Target, maySpendAnonymous bool) (store.PRObservation, error) {
	key := observeKeyFor(t, maySpendAnonymous)
	call, leader := s.claimObserve(key)
	if !leader {
		// The wait is on this caller's context: a client that has gone away does
		// not have to sit out a lookup it is no longer waiting for.
		select {
		case <-call.done:
			return call.observation, call.err
		case <-ctx.Done():
			return store.PRObservation{}, ctx.Err()
		}
	}

	defer func() {
		s.mu.Lock()
		delete(s.inflight, key)
		s.mu.Unlock()
		close(call.done)
	}()

	askedAt := s.now()
	call.observation, call.err = s.observeNow(ctx, t, maySpendAnonymous, askedAt)
	return call.observation, call.err
}

// claimObserve joins the in-flight question for key, or registers this caller's
// own and reports that it is the one who has to ask it.
func (s *Service) claimObserve(key observeKey) (*inflight, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if call, ok := s.inflight[key]; ok {
		return call, false
	}
	call := &inflight{done: make(chan struct{})}
	if s.inflight == nil {
		s.inflight = map[observeKey]*inflight{}
	}
	s.inflight[key] = call
	return call, true
}

// observeNow does what observe promises, with the time of the question passed in
// so that every row this attempt writes carries it.
func (s *Service) observeNow(ctx context.Context, t Target, maySpendAnonymous bool, askedAt time.Time) (store.PRObservation, error) {
	if t.Device != "" {
		return s.observeOnMachine(ctx, t, askedAt)
	}
	key := t.Repo.Canonical()
	result, err := s.query(ctx, t.Repo, t.Branch, maySpendAnonymous)
	if err != nil {
		return s.failedAttempt(ctx, key, t.Branch, t.TaskID, err, askedAt)
	}
	if err := s.record(ctx, t, result, askedAt); err != nil {
		return store.PRObservation{}, err
	}
	obs, _, err := s.store.GetPRObservation(ctx, key, t.Branch)
	if err != nil {
		return store.PRObservation{}, err
	}
	return obs, nil
}

func (s *Service) failedAttempt(ctx context.Context, repo, branch, taskID string, cause error, askedAt time.Time) (store.PRObservation, error) {
	if errors.Is(cause, errBudgetSpent) || repo == "" || branch == "" {
		return store.PRObservation{}, cause
	}
	if err := s.store.RecordPRFailure(ctx, repo, branch, taskID, cause.Error(), askedAt); err != nil {
		return store.PRObservation{}, err
	}
	cached, _, err := s.store.GetPRObservation(ctx, repo, branch)
	if err != nil {
		return store.PRObservation{}, err
	}
	cached.Repo, cached.HeadBranch, cached.TaskID = repo, branch, taskID
	return cached, cause
}

func (s *Service) observeOnMachine(ctx context.Context, t Target, askedAt time.Time) (store.PRObservation, error) {
	if s.machines == nil {
		return store.PRObservation{}, errors.New("no machines are paired with this daemon")
	}
	if t.DirReason != "" {
		return s.failedAttempt(ctx, t.Repo.Canonical(), t.Branch, t.TaskID,
			errors.New(t.DirReason), askedAt)
	}
	if t.Dir == "" {
		return s.failedAttempt(ctx, t.Repo.Canonical(), t.Branch, t.TaskID,
			fmt.Errorf("%s did not say which directory to read", t.Device), askedAt)
	}
	askCtx, cancel := context.WithTimeout(ctx, remoteObserveTimeout)
	defer cancel()
	var answer worker.PRObserveResult
	err := s.machines.Ask(askCtx, t.Device, worker.QueryPRObserve, worker.PRObserveParams{Path: t.Dir}, &answer)
	if err == nil && !answer.Observed {
		reason := strings.TrimSpace(answer.Reason)
		if reason == "" {
			reason = fmt.Sprintf("%s did not say why it could not read the pull request", t.Device)
		}
		err = errors.New(reason)
	}
	if err != nil {
		return s.failedAttempt(ctx, t.Repo.Canonical(), t.Branch, t.TaskID, err, askedAt)
	}

	repo, ok := ParseCanonical(answer.Repo)
	if !ok {
		return s.failedAttempt(ctx, t.Repo.Canonical(), t.Branch, t.TaskID,
			fmt.Errorf("%s answered about %q, which is not a repository this Hub can read", t.Device, answer.Repo), askedAt)
	}
	if strings.TrimSpace(answer.Branch) == "" {
		return s.failedAttempt(ctx, t.Repo.Canonical(), t.Branch, t.TaskID,
			fmt.Errorf("%s answered about %s with no branch", t.Device, repo.Canonical()), askedAt)
	}
	observed := Target{TaskID: t.TaskID, Repo: repo, Branch: answer.Branch}
	res := LookupResult{Source: answer.Source}
	if answer.Number > 0 {
		number := answer.Number
		res.PR = &PullRequest{
			Number:      &number,
			URL:         answer.URL,
			Title:       answer.Title,
			State:       answer.State,
			IsDraft:     answer.Draft,
			BaseBranch:  answer.BaseBranch,
			HeadOID:     answer.HeadOID,
			CI:          CIStatus{State: answer.CIState},
			Reviews:     answer.Reviews,
			ReviewsRead: answer.Reviews != "",
		}
		if answer.CISummary != "" {
			if err := json.Unmarshal([]byte(answer.CISummary), &res.PR.CI); err != nil {
				// The counts are secondary to the pull request itself, and a
				// summary this Hub cannot read is a summary it does not have.
				res.PR.CI = CIStatus{State: answer.CIState}
			}
		}
	}
	if err := s.record(ctx, observed, res, askedAt); err != nil {
		return store.PRObservation{}, err
	}
	s.noteWhereTheWorkMoved(ctx, t, repo, answer.Branch)
	obs, _, err := s.store.GetPRObservation(ctx, repo.Canonical(), answer.Branch)
	if err != nil {
		return store.PRObservation{}, err
	}
	return obs, nil
}

func (s *Service) noteWhereTheWorkMoved(ctx context.Context, t Target, repo Repo, branch string) {
	if t.TaskID == "" || (t.Repo.Canonical() == repo.Canonical() && t.Branch == branch) {
		return
	}
	recorded, moved := repo.Canonical(), branch
	_ = s.store.UpdateTask(ctx, t.TaskID, store.TaskPatch{
		WorkspaceRepo:   &recorded,
		WorkspaceBranch: &moved,
	})
}

func (s *Service) record(ctx context.Context, t Target, res LookupResult, askedAt time.Time) error {
	at := askedAt.UnixMilli()
	obs := store.PRObservation{
		Repo:        t.Repo.Canonical(),
		HeadBranch:  t.Branch,
		TaskID:      t.TaskID,
		Source:      res.Source,
		ObservedAt:  &at,
		AttemptedAt: at,
	}
	if pr := res.PR; pr != nil {
		obs.Number = pr.Number
		obs.URL = pr.URL
		obs.Title = pr.Title
		obs.State = pr.State
		obs.IsDraft = pr.IsDraft
		obs.BaseBranch = pr.BaseBranch
		obs.HeadOID = pr.HeadOID
		obs.CIState = pr.CI.State
		if summary, err := json.Marshal(pr.CI); err == nil {
			obs.CISummary = string(summary)
		}
		if pr.ReviewsRead {
			obs.Reviews = pr.Reviews
		}
	}
	return s.store.RecordPRObservation(ctx, obs)
}

// TargetForTask resolves the repository and branch a task's current workspace generation is on.
func (s *Service) TargetForTask(ctx context.Context, taskID string) (Target, bool, error) {
	if s.machines != nil {
		t, err := s.store.GetTask(ctx, taskID)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			return Target{}, false, fmt.Errorf("task %s: %w", taskID, err)
		}
		if err == nil && s.machines.RunsElsewhere(t) {
			return s.targetOnMachine(ctx, t)
		}
	}

	gen, err := s.store.GetCurrentWorkspace(ctx, taskID)
	if errors.Is(err, store.ErrNotFound) {
		return s.targetRecordedOnTask(ctx, taskID)
	}
	if err != nil {
		return Target{}, false, fmt.Errorf("current workspace for %s: %w", taskID, err)
	}
	if gen.WorkspaceBranch == "" {
		return Target{}, false, nil
	}
	dir := gen.SourceRoot
	if dir == "" {
		dir = gen.ExecutionCwd
	}
	repo, ok, err := RepoForDir(ctx, s.resolver, dir)
	if err != nil || !ok {
		return Target{}, false, err
	}
	return Target{TaskID: taskID, Repo: repo, Branch: gen.WorkspaceBranch}, true, nil
}

func (s *Service) targetOnMachine(ctx context.Context, t store.Task) (Target, bool, error) {
	device := strings.TrimSpace(t.ExecutingDeviceID)
	if device == "" {
		return Target{}, false, nil
	}
	target := Target{TaskID: t.ID, Device: device}
	if t.WorkspaceRepo != "" && t.WorkspaceBranch != "" {
		if repo, ok := ParseCanonical(t.WorkspaceRepo); ok {
			target.Repo, target.Branch = repo, t.WorkspaceBranch
		}
	}
	cwd, remote, err := s.machines.RemoteWorkspaceCwd(ctx, t)
	switch {
	case err != nil:
		target.DirReason = err.Error()
	case remote && strings.TrimSpace(cwd) != "":
		target.Dir = cwd
	default:
		target.Dir = t.EffectiveCwd()
	}
	return target, true, nil
}

func (s *Service) targetRecordedOnTask(ctx context.Context, taskID string) (Target, bool, error) {
	t, err := s.store.GetTask(ctx, taskID)
	if errors.Is(err, store.ErrNotFound) {
		return Target{}, false, nil
	}
	if err != nil {
		return Target{}, false, fmt.Errorf("task %s: %w", taskID, err)
	}
	if t.WorkspaceRepo == "" || t.WorkspaceBranch == "" {
		return Target{}, false, nil
	}
	repo, ok := ParseCanonical(t.WorkspaceRepo)
	if !ok {
		return Target{}, false, nil
	}
	return Target{TaskID: taskID, Repo: repo, Branch: t.WorkspaceBranch}, true, nil
}

// SnapshotForTask returns the cached observations for a task's current branch.
func (s *Service) SnapshotForTask(ctx context.Context, taskID string, force bool) (Snapshot, error) {
	snap := Snapshot{GH: s.Status(), Observations: []store.PRObservation{}}

	target, ok, err := s.TargetForTask(ctx, taskID)
	if err != nil {
		return snap, err
	}
	if ok {
		if force {
			if obs, err := s.Observe(ctx, target); err != nil && obs.Repo == "" {
				return snap, err
			}
			if again, ok, err := s.TargetForTask(ctx, taskID); err == nil && ok {
				target = again
			}
		}
		if target.Repo.Owner != "" {
			snap.Repo = target.Repo.Canonical()
		}
		snap.Branch = target.Branch
	}

	observations, err := s.store.ListPRObservationsByTask(ctx, taskID)
	if err != nil {
		return snap, err
	}
	snap.Observations = observations
	s.applyAnonymousNotice(&snap)
	return snap, nil
}

func (s *Service) applyAnonymousNotice(snap *Snapshot) {
	lead, ok := leadObservation(snap.Observations, snap.Branch)
	if !ok || lead.Source != SourceAnonymous {
		return
	}
	snap.Notice = joinNotice(snap.Notice, anonymousNotice)
}

func leadObservation(observations []store.PRObservation, branch string) (store.PRObservation, bool) {
	if len(observations) == 0 {
		return store.PRObservation{}, false
	}
	if branch != "" {
		for _, o := range observations {
			if o.HeadBranch == branch {
				return o, true
			}
		}
	}
	var best store.PRObservation
	found := false
	for _, o := range observations {
		if o.ObservedAt == nil {
			continue
		}
		if !found || *best.ObservedAt < *o.ObservedAt {
			best, found = o, true
		}
	}
	if found {
		return best, true
	}
	return observations[0], true
}

const anonymousNotice = "reading public data without credentials; " +
	"sign in with the GitHub CLI to see private repositories"

func joinNotice(a, b string) string {
	switch {
	case a == "":
		return b
	case b == "":
		return a
	default:
		return a + "; " + b
	}
}

// Reconcile refreshes up to limit open pull requests, oldest attempt first, and reports how many it refreshed.
func (s *Service) Reconcile(ctx context.Context, limit int) (int, error) {
	open, err := s.store.ListOpenPRObservations(ctx, limit)
	if err != nil {
		return 0, err
	}
	now := s.now()
	var refreshed int
	var firstErr error
	for _, obs := range open {
		if ctx.Err() != nil {
			return refreshed, ctx.Err()
		}
		if !s.due(obs, now) {
			continue
		}
		repo, ok := ParseCanonical(obs.Repo)
		if !ok {
			continue
		}
		target, err := s.passTarget(ctx, obs, repo)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if target.Device == "" {
			if s.anonymousBackoffRemaining() > 0 && s.nextReadIsAnonymous(obs.Source) {
				continue
			}
		}
		if _, err := s.observe(ctx, target, true); err != nil {
			// A row the budget skipped is not a failure and is not the pass's
			// first error; it is the pass working as designed.
			if errors.Is(err, errBudgetSpent) {
				continue
			}
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		refreshed++
	}
	return refreshed, firstErr
}

func (s *Service) passTarget(ctx context.Context, obs store.PRObservation, repo Repo) (Target, error) {
	target := Target{TaskID: obs.TaskID, Repo: repo, Branch: obs.HeadBranch}
	if s.machines == nil || obs.TaskID == "" {
		return target, nil
	}
	t, err := s.store.GetTask(ctx, obs.TaskID)
	if errors.Is(err, store.ErrNotFound) {
		return target, nil
	}
	if err != nil {
		return Target{}, fmt.Errorf("task %s: %w", obs.TaskID, err)
	}
	if !s.machines.RunsElsewhere(t) {
		return target, nil
	}
	machine, ok, err := s.targetOnMachine(ctx, t)
	if err != nil {
		return Target{}, err
	}
	if !ok {
		return target, nil
	}
	machine.Repo, machine.Branch = repo, obs.HeadBranch
	return machine, nil
}

func (s *Service) due(o store.PRObservation, now time.Time) bool {
	floor := s.floorFor(o.Source)
	if o.ObservedAt != nil && now.Sub(time.UnixMilli(*o.ObservedAt)) < floor {
		return false
	}
	return now.Sub(time.UnixMilli(o.AttemptedAt)) >= floor
}
