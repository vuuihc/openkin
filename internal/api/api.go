package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/a2a"
	"github.com/vuuihc/openkin/internal/adapter/detect"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/cloudflare"
	"github.com/vuuihc/openkin/internal/connectors"
	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/hub/workers"
	"github.com/vuuihc/openkin/internal/mcp"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/provider"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
	"github.com/vuuihc/openkin/internal/terminal"
	"github.com/vuuihc/openkin/internal/workspace"
)

// AgentInfo is one discovered agent for GET /api/agents.
type AgentInfo struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Kind         string   `json:"kind,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
	Binary       string   `json:"binary,omitempty"`
	Installed    bool     `json:"installed"`
	Available    bool     `json:"available"`
	Default      bool     `json:"default"`
	Reason       string   `json:"reason,omitempty"`
	// InstallURL is an official homepage/install doc for agents not present locally.
	InstallURL string `json:"install_url,omitempty"`
	// Models contains only choices supported by a trustworthy local source or stable CLI aliases.
	Models          []AgentModelOption `json:"models,omitempty"`
	ModelListSource string             `json:"model_list_source"`
	ModelListStatus string             `json:"model_list_status"`
	// PermissionModes is the ladder this agent actually has on this machine — see `agentPermissionModes`.
	PermissionModes []string `json:"permission_modes,omitempty"`
}

// AgentModelOption is one selectable model for an agent.
type AgentModelOption struct {
	ID    string `json:"id"`
	Label string `json:"label,omitempty"`
	Tier  string `json:"tier,omitempty"`
}

// Server holds HTTP handlers and dependencies for the Kin API.
type Server struct {
	Store      *store.Store
	Auth       *remote.Auth
	Engine     *task.Engine
	MCP        *mcp.Server
	Connectors *connectors.Manager
	// APNs delivers to registered iPhones. Nil when the node has no credentials.
	APNs APNsSender
	// APNsFor loads credentials from settings on demand, so an operator CLI that writes them while the daemon is running takes effect without a restart.
	APNsFor func(ctx context.Context) (APNsSender, error)
	// Notify is the daemon's notification sender, used by the explicit test action.
	Notify *notify.Sender
	// routineNotifyDedupe bounds the Hub's memory of acknowledged routine
	// alerts; it is process-local and FIFO-bounded (see routine_notify.go).
	routineNotifyDedupe       *routineNotifyDedupe
	routineNotifyOnce         sync.Once
	routineNotifyDispatch     chan struct{}
	routineNotifyDispatchOnce sync.Once
	Terminals                 *terminal.Manager
	Version                   string
	DesktopID                 string
	DesktopName               string
	agentSessionAttachMu      sync.Mutex
	// Accounts is the Hub account system.
	Accounts *auth.Service
	// OIDC is the optional federated identity provider.
	OIDC *auth.OIDCProvider
	// FederationProxy publishes a same-origin identity provider under this Hub, mounted at FederationProxyPath.
	FederationProxy     http.Handler
	FederationProxyPath string
	// Static is the embedded (or on-disk) UI filesystem. May be nil in tests.
	Static http.Handler
	// UploadsDir is where POST /api/uploads stores image attachments. Empty disables uploads.
	UploadsDir string
	// ArtifactsDir is where artifact file bodies are stored. Empty disables artifacts.
	ArtifactsDir string
	// ProjectsDir is where project One-Pagers live (ADR 0008). Empty disables projects.
	ProjectsDir string

	// Workspace runs Git probe/branch operations for the UI (optional in tests).
	Workspace *workspace.Manager

	// GitHub reads pull-request state for a task's branch (optional in tests).
	GitHub *github.Service

	// ListAgents returns live agent discovery status (set by server.Serve).
	ListAgents func() []AgentInfo
	// ListAgentProviders returns unified discovery/session capability evidence.
	ListAgentProviders func() []agent.ProviderInfo
	// Agents is the opened local Agent registry used for session discovery.
	Agents *agent.Registry

	mgmtCache   *detect.ManagementCache
	mgmtCacheMu sync.Mutex

	// ProviderResolve returns the active cognition provider for short LLM jobs (chat titles, model routing, …).
	ProviderResolve func(ctx context.Context) (provider.Client, provider.Config, error)

	// RunRoutine dispatches a manual Routine through the shared scheduler.
	RunRoutine func(context.Context, string) (store.Task, error)

	// RelaySnapshot returns the process-local Relay connection state.
	RelaySnapshot func() RelayStatus
	// ConfigureRelay applies a Relay URL at runtime. Empty URL disables Relay.
	ConfigureRelay func(context.Context, string) (RelayStatus, error)
	// RefreshRelayPairing creates a fresh, short-lived phone pairing URL.
	RefreshRelayPairing func(context.Context) (RelayStatus, error)
	// RefreshNodeHello asks this daemon's Node connection, when one is running, to redial and re-announce what this machine can run.
	RefreshNodeHello func()
	// Cloudflare optionally deploys the user-owned Relay Worker from Settings.
	Cloudflare *cloudflare.Service

	// Workers is the in-memory registry for optional user-owned headless workers.
	Workers *workers.Registry
	// Nodes holds the live Node control-channel connections.
	Nodes *node.Connections
	// Queries is where questions asked of those connections wait for their answers (see node.Queries).
	Queries *node.Queries
	// LocalMachine answers questions about this daemon's own filesystem, in the same words a paired machine answers them about its own.
	LocalMachine *node.Responder
	// NodeFrames routes a frame that arrived on a Node connection and is not part of the handshake or the heartbeat.
	NodeFrames func(ctx context.Context, sender node.Sender, frame worker.Frame) error
	// ApprovalRelay, when set, is where a permission question goes when it is about a turn this daemon is running for a Hub.
	ApprovalRelay ApprovalRelay
	// A2A is the opt-in agent-level delegation facade.
	A2A *a2a.Server

	// M3 connection metadata for Settings (set by server.Serve).
	NetworkMode string
	BaseURL     string // ui.base_url without token
	ConnectURL  string // full URL with ?token= for QR
	Token       string // initial token; prefer TokenFn
	TokenFn     func() string

	// TrustProxyHeaders marks the daemon as reached through a reverse proxy or tunnel the operator configured, whose X-Forwarded-For / -Proto headers may be believed.
	TrustProxyHeaders bool
}

// RelayStatus is the Relay projection exposed to the master-only Settings UI.
type RelayStatus struct {
	URL        string `json:"relay.url"`
	State      string `json:"relay.state"`
	ConnectURL string `json:"relay.connect_url"`
	OpenURL    string `json:"relay.open_url"`
	PairingURL string `json:"relay.pairing_url"`
	LastError  string `json:"relay.last_error,omitempty"`
}

type CloudflareRelayStatus struct {
	Authenticated bool   `json:"cloudflare.authenticated"`
	AccountID     string `json:"cloudflare.account_id,omitempty"`
	AccountName   string `json:"cloudflare.account_name,omitempty"`
	ScriptName    string `json:"cloudflare.relay_script_name,omitempty"`
	WorkerURL     string `json:"cloudflare.relay_worker_url,omitempty"`
	CustomDomain  string `json:"cloudflare.relay_custom_domain,omitempty"`
	CustomURL     string `json:"cloudflare.relay_custom_domain_url,omitempty"`
	ZoneID        string `json:"cloudflare.relay_zone_id,omitempty"`
	ZoneName      string `json:"cloudflare.relay_zone_name,omitempty"`
	LastError     string `json:"cloudflare.relay_last_error,omitempty"`
}

// The TCP peer is captured before RealIP rewrites RemoteAddr.
func (s *Server) Handler() http.Handler {
	r := chi.NewRouter()
	if s.Auth != nil && s.Store != nil {
		s.Auth.SetDeviceLookup(func(ctx context.Context, token string) (remote.Principal, bool) {
			credential, err := s.Store.AuthenticateDevice(ctx, remote.HashToken(token), time.Now().UnixMilli())
			if err != nil {
				return remote.Principal{}, false
			}
			return remote.Principal{
				Kind:     remote.PrincipalDevice,
				DeviceID: credential.ID,
				Label:    credential.Label,
			}, true
		})
	}
	if s.Auth != nil && s.Accounts != nil {
		s.Auth.SetSessionLookup(func(ctx context.Context, token string) (remote.Principal, bool) {
			session, user, err := s.Accounts.AuthenticateSession(ctx, token)
			if err != nil {
				return remote.Principal{}, false
			}
			return remote.Principal{
				Kind:             remote.PrincipalUser,
				UserID:           user.ID,
				Role:             user.Role,
				Label:            user.DisplayName,
				SessionID:        session.ID,
				SessionExpiresAt: session.ExpiresAt,
				SessionRenewed:   session.Renewed,
			}, true
		})
		s.Auth.SetSessionRefresh(func(w http.ResponseWriter, r *http.Request, credential string, expiresAt int64) {
			s.setSessionCookie(w, r, auth.Session{
				Token:     credential,
				ExpiresAt: time.UnixMilli(expiresAt),
			})
		})
	}
	r.Use(middleware.RequestID)
	r.Use(securityHeaders)
	r.Use(csrfGuard)
	// Capture the connection's own address before anything reads a header.
	// See remote.WithPeerAddr.
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			ctx := remote.WithPeerAddr(req.Context(), req.RemoteAddr)
			if s.TrustProxyHeaders {
				ctx = remote.WithTrustedProxy(ctx)
			}
			next.ServeHTTP(w, req.WithContext(ctx))
		})
	})
	if s.TrustProxyHeaders {
		r.Use(middleware.RealIP)
	}
	r.Use(middleware.Recoverer)
	// Gzip/deflate for API JSON and HTML/static text (M5 polish).
	r.Use(middleware.Compress(5))

	r.Get("/api/health", s.handleHealth)
	r.Get("/api/version", s.handleVersion)
	r.Get("/api/cloudflare/oauth/callback", s.handleCloudflareOAuthCallback)
	r.Post("/api/pairing/exchange", s.handlePairingExchange)
	r.Get("/api/public/shares/{token}", s.handlePublicShareJSON)
	r.Get("/s/{token}", s.handlePublicSharePage)
	// Account endpoints are unauthenticated by necessity: they are how a client
	// obtains a session in the first place. Each applies its own attempt limit.
	r.Get("/api/auth/status", s.handleAuthStatus)
	r.Post("/api/auth/bootstrap", s.handleAuthBootstrap)
	r.Post("/api/auth/join", s.handleAuthJoin)
	r.Post("/api/auth/login", s.handleAuthLogin)
	r.Post("/api/auth/login-link", s.handleAuthLoginLink)
	// The native shell swaps a system-browser sign-in's device-bound code for
	// the one-time link its own webview then opens (G9).
	r.Post("/api/auth/login-code/exchange", s.handleAuthLoginCodeExchange)
	r.Post("/api/auth/logout", s.handleAuthLogout)
	r.Get("/api/auth/me", s.handleAuthMe)
	r.Get("/api/auth/oidc/start", s.handleOIDCStart)
	r.Get("/api/auth/oidc/callback", s.handleOIDCCallback)
	if s.FederationProxy != nil && s.FederationProxyPath != "" {
		// A provider published behind this Hub keeps its own paths, its own
		// cookies, and its own CSRF defenses. Kin forwards and stays out of it.
		r.Handle(s.FederationProxyPath, s.FederationProxy)
		r.Handle(s.FederationProxyPath+"/*", s.FederationProxy)
	}
	if s.A2A != nil && s.A2A.Enabled {
		a2aHandler := s.A2A.Handler()
		r.Get("/.well-known/agent-card.json", func(w http.ResponseWriter, req *http.Request) {
			a2aHandler.ServeHTTP(w, req)
		})
	}

	// Public API (token auth).
	r.Group(func(r chi.Router) {
		r.Use(s.Auth.Middleware)
		if s.MCP != nil {
			r.Post("/mcp", func(w http.ResponseWriter, req *http.Request) {
				s.MCP.Handler().ServeHTTP(w, req)
			})
		}
		r.With(operatorOnly).Post("/api/pairing/sessions", s.handleCreatePairingSession)
		r.With(operatorOnly).Post("/api/auth/invite", s.handleAuthInvite)
		r.Delete("/api/auth/identities/{id}", s.handleAuthUnlinkIdentity)
		r.With(operatorOnly).Get("/api/devices", s.handleListDevices)
		r.With(operatorOnly).Post("/api/devices/{id}/revoke", s.handleRevokeDevice)
		r.With(operatorOnly).Post("/api/devices/{id}/rename", s.handleRenameDevice)
		r.With(holderOnly).Get("/api/workers", s.handleListWorkers)
		r.With(holderOnly).Get("/api/machines", s.handleListMachines)
		r.With(holderOnly).Get("/api/machines/{device}/dirs", s.handleMachineDirs)
		r.With(holderOnly).Get("/api/machines/{device}/repo/branches", s.handleMachineRepoBranches)
		r.With(holderOnly).Post("/api/machines/{device}/repo/prepare", s.handleMachineRepoPrepare)
		r.With(holderOnly).Get("/api/machines/{device}/tasks/{id}", s.handleMachineTask)
		r.With(holderOnly).Get("/api/machines/{device}/tasks/{id}/events", s.handleMachineTaskEvents)
		r.With(operatorOnly).Post("/api/workers/{id}/revoke", s.handleRevokeWorker)
		r.Post("/api/workers/register", s.handleRegisterWorker)
		r.Post("/api/workers/heartbeat", s.handleHeartbeatWorker)
		r.Get("/api/agents", s.handleListAgents)
		r.With(holderOnly).Get("/api/agent-providers", s.handleListAgentProviders)
		r.With(holderOnly).Get("/api/agent-sessions", s.handleListAgentSessions)
		r.With(holderOnly).Get("/api/agent-sessions/page", s.handleListAgentSessionsPage)
		r.With(holderOnly).Get("/api/agent-sessions/{id}", s.handleGetAgentSession)
		r.With(operatorOnly).Post("/api/agent-sessions/import", s.handleImportAgentSessions)
		r.With(operatorOnly).Get("/api/agent-sessions/{id}/history", s.handleGetAgentSessionHistory)
		r.With(operatorOnly).Post("/api/agent-sessions/{id}/attach", s.handleAttachAgentSession)
		r.With(holderOnly).Get("/api/agents/management", s.handleAgentsManagement)
		r.With(holderOnly).Get("/api/connectors", s.handleListConnectors)
		r.With(operatorOnly).Post("/api/connectors", s.handleRegisterConnector)
		r.With(operatorOnly).Patch("/api/connectors/{id}", s.handleUpdateConnector)
		r.With(operatorOnly).Delete("/api/connectors/{id}", s.handleDisableConnector)
		r.With(holderOnly).Get("/api/connectors/{id}/tools", s.handleListConnectorTools)
		r.With(operatorOnly).Post("/api/connectors/{id}/call", s.handleCallConnector)
		r.With(operatorOnly).Put("/api/connectors/credentials/{ref}", s.handleSetConnectorCredential)
		r.With(operatorOnly).Delete("/api/connectors/credentials/{ref}", s.handleDeleteConnectorCredential)
		r.Get("/api/tasks", s.handleListTasks)
		r.Get("/api/search/transcript", s.handleSearchTranscript)
		r.Get("/api/sessions", s.handleListSessions)
		r.Get("/api/sessions/cursor", s.handleSessionCursor)
		r.Post("/api/tasks", s.handleCreateTask)
		// Everything that names one task goes through taskInScope. Scoping only
		// the list would leave the id as a way around it.
		r.Route("/api/tasks/{id}", func(r chi.Router) {
			r.Use(s.taskInScope)
			r.Get("/", s.handleGetTask)
			r.Get("/usage", s.handleTaskUsage)
			r.Get("/events", s.handleListEvents)
			r.Get("/workers", s.handleListWorkerSteps)
			// One worker, not the task: the phone's plan panel stops a subagent
			// while the rest of the turn keeps running.
			r.Post("/workers/{execution_id}/{step_index}/cancel", s.handleCancelWorkerStep)
			r.Get("/limit-wait", s.handleTaskLimitWait)
			r.Get("/prompts", s.handleListQueuedPrompts)
			r.Put("/prompts/order", s.handleUpdateQueuedPromptOrder)
			r.Delete("/prompts/{promptID}", s.handleDeleteQueuedPrompt)
			r.Get("/workspaces", s.handleListTaskWorkspaces)
			r.Get("/workspaces/{workspace_id}/tree", s.handleListWorkspaceTree)
			r.Get("/workspaces/{workspace_id}/file", s.handleReadWorkspaceFile)
			r.With(operatorOnly).Put("/workspaces/{workspace_id}/file", s.handleWriteWorkspaceFile)
			r.Get("/workspaces/{workspace_id}/diff", s.handleGetWorkspaceDiff)
			r.Get("/pr", s.handleTaskPR)
			r.With(githubQueryOnly).Post("/pr/refresh", s.handleRefreshTaskPR)
			r.With(holderOnly).Post("/pr/publish", s.handlePublishTaskPR)
			r.With(holderOnly).Post("/branch", s.handleCreateTaskBranch)
			r.Get("/source/tree", s.handleListSourceTree)
			r.Get("/source/file", s.handleReadSourceFile)
			r.Get("/source/files", s.handleListSourceFiles)
			r.Get("/source/changes", s.handleListSourceChanges)
			r.Get("/workspace/list", s.handleLegacyListWorkspace)
			r.Get("/workspace/file", s.handleLegacyReadWorkspaceFile)
			r.With(operatorOnly).Put("/workspace/file", s.handleLegacyWriteWorkspaceFile)
			r.With(operatorOnly).Post("/workspace/restore", s.handleRestoreTaskWorkspace)
			r.Post("/cancel", s.handleCancelTask)
			// Putting a conversation away is a write on one row, not a stop and
			// not a delete: the holder may do it, and the next call undoes it.
			r.With(holderOnly).Post("/archive", s.handleArchiveTask)
			r.With(holderOnly).Post("/unarchive", s.handleUnarchiveTask)
			r.With(operatorOnly).Delete("/", s.handleDeleteTask)
			r.Post("/prompt", s.handleFollowUp)
			r.Post("/retry", s.handleRetry)
			r.Post("/limit/continue", s.handleLimitContinue)
			r.Post("/fork", s.handleFork)
			r.Get("/share", s.handleGetSessionShare)
			r.With(holderOnly).Post("/share", s.handleCreateSessionShare)
			r.With(holderOnly).Delete("/share", s.handleRevokeSessionShare)
		})
		r.Get("/api/approvals", s.handleListApprovals)
		r.With(s.approvalInScope).Post("/api/approvals/{id}/decision", s.handleDecision)
		r.Get("/api/user-questions", s.handleListUserQuestions)
		r.With(s.userQuestionInScope).Post("/api/user-questions/{id}/answer", s.handleAnswerUserQuestion)
		r.With(holderOnly).Get("/api/recent-cwds", s.handleRecentCwds)
		r.With(holderOnly).Get("/api/git/branches", s.handleGitBranches)
		r.With(holderOnly).Post("/api/git/checkout", s.handleGitCheckout)
		r.With(operatorOnly).Get("/api/settings", s.handleGetSettings)
		r.With(operatorOnly).Put("/api/settings", s.handlePutSettings)
		r.With(operatorOnly).Post("/api/relay/pairing", s.handleRefreshRelayPairing)
		r.With(operatorOnly).Post("/api/cloudflare/oauth/start", s.handleCloudflareOAuthStart)
		r.With(operatorOnly).Get("/api/cloudflare/accounts", s.handleCloudflareAccounts)
		r.With(operatorOnly).Get("/api/cloudflare/zones", s.handleCloudflareZones)
		r.With(operatorOnly).Post("/api/cloudflare/relay/deploy", s.handleCloudflareRelayDeploy)
		r.With(operatorOnly).Post("/api/cloudflare/relay/domain", s.handleCloudflareRelayDomain)
		r.With(operatorOnly).Get("/api/providers", s.handleListProviders)
		r.With(operatorOnly).Post("/api/providers", s.handleCreateProvider)
		r.With(operatorOnly).Post("/api/providers/models", s.handleListProviderModels)
		r.With(operatorOnly).Put("/api/providers/{id}", s.handleUpdateProvider)
		r.With(operatorOnly).Delete("/api/providers/{id}", s.handleDeleteProvider)
		r.With(operatorOnly).Post("/api/providers/{id}/activate", s.handleActivateProvider)
		r.With(operatorOnly).Post("/api/notify/test", s.handleNotifyTest)
		r.Get("/api/push/devices", s.handleListPushDevices)
		r.Post("/api/push/devices", s.handleRegisterPushDevice)
		r.Delete("/api/push/devices/{id}", s.handleDeletePushDevice)
		r.Post("/api/push/devices/test", s.handleTestPushDevice)
		r.With(holderOnly).Get("/api/usage/summary", s.handleUsageSummary)
		r.With(holderOnly).Get("/api/usage/limits", s.handleUsageLimits)
		r.With(operatorOnly).Post("/api/uploads", s.handleUpload)
		r.With(holderOnly).Get("/api/uploads/{name}", s.handleServeUpload)
		r.With(holderOnly).Get("/api/artifacts", s.handleListArtifacts)
		r.With(operatorOnly).Post("/api/artifacts", s.handleCreateArtifact)
		r.With(holderOnly).Get("/api/artifacts/{id}", s.handleGetArtifact)
		r.With(holderOnly).Get("/api/artifacts/{id}/content", s.handleGetArtifactContent)
		r.With(operatorOnly).Post("/api/artifacts/{id}/status", s.handleSetArtifactStatus)
		r.With(holderOnly).Get("/api/projects", s.handleListProjects)
		r.With(operatorOnly).Post("/api/projects", s.handleCreateProject)
		r.With(operatorOnly).Post("/api/projects/ensure", s.handleEnsureProject)
		r.With(holderOnly).Get("/api/projects/by-root", s.handleFindProjectByRoot)
		r.With(holderOnly).Get("/api/projects/{id}", s.handleGetProject)
		r.With(operatorOnly).Patch("/api/projects/{id}", s.handlePatchProject)
		r.With(holderOnly).Get("/api/projects/{id}/one-pager", s.handleGetOnePager)
		r.With(operatorOnly).Put("/api/projects/{id}/one-pager", s.handlePutOnePager)
		r.With(holderOnly).Get("/api/projects/{id}/pulse", s.handleGetProjectPulse)
		r.With(operatorOnly).Post("/api/projects/{id}/pulse/refresh", s.handleRefreshProjectPulse)
		r.With(holderOnly).Get("/api/projects/{id}/tasks", s.handleListProjectTasks)
		r.With(holderOnly).Get("/api/projects/{id}/artifacts", s.handleListProjectArtifacts)
		r.With(holderOnly, s.routineDevice).Get("/api/routines", s.handleListRoutines)
		r.With(operatorOnly, s.routineDevice).Post("/api/routines", s.handleCreateRoutine)
		r.With(holderOnly, s.routineDevice).Get("/api/routines/unread-count", s.handleRoutineUnreadCount)
		r.With(holderOnly, s.routineDevice).Get("/api/routines/health", s.handleRoutineHealth)
		r.With(operatorOnly, s.routineDevice).Post("/api/routines/mark-all-read", s.handleMarkAllRoutineRunsRead)
		// Preview is a read of a rule the client has not saved yet; it touches
		// no state, so a holder token may ask.
		r.With(holderOnly).Post("/api/routines/preview", s.handlePreviewRoutine)
		r.With(holderOnly, s.routineDevice).Get("/api/routines/{id}", s.handleGetRoutine)
		r.With(operatorOnly, s.routineDevice).Patch("/api/routines/{id}", s.handlePatchRoutine)
		r.With(operatorOnly, s.routineDevice).Delete("/api/routines/{id}", s.handleDeleteRoutine)
		r.With(operatorOnly, s.routineDevice).Post("/api/routines/{id}/run-now", s.handleRunRoutineNow)
		r.With(holderOnly, s.routineDevice).Post("/api/routines/runs/{taskID}/read", s.handleMarkRoutineRunRead)
		r.Get("/api/ws", s.handleWS)
		r.Get("/api/events", s.handleEventStream)
		r.Get("/api/sessions/wait", s.handleSessionsWait)
		// The Node control channel: a machine that runs turns dials out and
		// stays connected here. Authenticated by its paired device token.
		if s.Nodes != nil {
			r.Get("/api/node", s.handleNodeConnect)
		}
		if s.A2A != nil && s.A2A.Enabled {
			r.Mount("/a2a", s.A2A.Handler())
		}
	})

	// Internal approval bridge: loopback + token (spec §6).
	r.Group(func(r chi.Router) {
		r.Use(loopbackOnly)
		r.Use(s.Auth.Middleware)
		r.Use(operatorOnly)
		r.Post("/internal/approvals", s.handleInternalCreateApproval)
		r.Get("/internal/approvals/{id}/wait", s.handleInternalWaitApproval)
		r.Post("/internal/user-questions", s.handleInternalCreateUserQuestion)
		r.Get("/internal/user-questions/{id}/wait", s.handleInternalWaitUserQuestion)
	})

	// Integrated terminal: local desktop only. Keep these routes outside the
	// remotely accessible authenticated API group.
	r.Group(func(r chi.Router) {
		r.Use(loopbackOnly)
		r.Use(s.Auth.Middleware)
		r.Use(operatorOnly)
		r.Get("/api/terminal/profiles", s.handleTerminalProfiles)
		r.Get("/api/terminal/sessions", s.handleTerminalSessions)
		r.Post("/api/terminal/sessions", s.handleCreateTerminalSession)
		r.Delete("/api/terminal/sessions/{id}", s.handleDeleteTerminalSession)
		r.Get("/api/terminal/sessions/{id}/ws", s.handleTerminalWS)
	})

	if s.Static != nil {
		static := s.Static
		r.NotFound(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
				writeError(w, http.StatusNotFound, "not found")
				return
			}
			static.ServeHTTP(w, r)
		})
	}

	return r
}

func loopbackOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Prefer the TCP peer captured before RealIP (X-Forwarded-For must not
		// unlock or block the local MCP approve bridge).
		addr := r.RemoteAddr
		if v := remote.PeerAddr(r.Context()); v != "" {
			addr = v
		}
		if !isLoopbackRemote(addr) {
			writeError(w, http.StatusForbidden, "loopback only")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// isMasterRequest reports whether the caller presented the daemon's own token
// rather than an account session or a paired-device token.
func isMasterRequest(r *http.Request) bool {
	principal, ok := remote.PrincipalFromContext(r.Context())
	return ok && principal.Kind == remote.PrincipalMaster
}

func operatorOnly(next http.Handler) http.Handler {
	return requirePrincipal(isOperator, next)
}

func isOperator(principal remote.Principal) bool {
	return principal.Kind == remote.PrincipalMaster ||
		(principal.Kind == remote.PrincipalUser && principal.Role == store.RoleOwner)
}

func canQueryGitHub(principal remote.Principal) bool {
	return isOperator(principal) || principal.Kind == remote.PrincipalDevice
}

func requirePrincipal(allowed func(remote.Principal) bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, _ := remote.PrincipalFromContext(r.Context())
		if !allowed(principal) {
			writeError(w, http.StatusForbidden, "operator access required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// githubQueryOnly is operatorOnly plus paired devices; see canQueryGitHub.
func githubQueryOnly(next http.Handler) http.Handler {
	return requirePrincipal(canQueryGitHub, next)
}

func (s *Server) approvalInScope(next http.Handler) http.Handler {
	return s.gateOnTaskOwner(func(ctx context.Context, id string) (string, bool) {
		a, err := s.Store.GetApproval(ctx, id)
		if err != nil {
			return "", false
		}
		return a.TaskID, true
	}, next)
}

func (s *Server) userQuestionInScope(next http.Handler) http.Handler {
	return s.gateOnTaskOwner(func(ctx context.Context, id string) (string, bool) {
		q, err := s.Store.GetUserQuestion(ctx, id)
		if err != nil {
			return "", false
		}
		return q.TaskID, true
	}, next)
}

// gateOnTaskOwner resolves the row named by {id} to the task behind it, and
// refuses unless that task falls inside the caller's scope.
func (s *Server) gateOnTaskOwner(resolve func(context.Context, string) (string, bool), next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scope := taskScope(r)
		if scope.All {
			next.ServeHTTP(w, r)
			return
		}
		if s.Store == nil {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		taskID, ok := resolve(r.Context(), chi.URLParam(r, "id"))
		if !ok || !scope.MatchesOwner(s.Store.TaskOwner(taskID)) {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func holderOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := remote.PrincipalFromContext(r.Context())
		if !ok || !store.ActsForHolder(p) {
			writeError(w, http.StatusForbidden, "machine holder access required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func taskScope(r *http.Request) store.TaskScope {
	p, ok := remote.PrincipalFromContext(r.Context())
	if !ok {
		// No principal means no request context. Match nothing: an empty list
		// is a bug someone reports, a full list is a leak nobody notices.
		return store.TaskScope{}
	}
	return store.ScopeForPrincipal(p)
}

func (s *Server) taskInScope(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scope := taskScope(r)
		if scope.All {
			next.ServeHTTP(w, r)
			return
		}
		id := chi.URLParam(r, "id")
		if id == "" {
			writeError(w, http.StatusNotFound, "task not found")
			return
		}
		t, err := s.Store.GetTask(r.Context(), id)
		if err != nil || !scope.Matches(t) {
			writeError(w, http.StatusNotFound, "task not found")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isLoopbackRemote(remote string) bool {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"ok": true, "bus_overflow": uint64(0)}
	if s.Engine != nil {
		out["bus_overflow"] = s.Engine.Bus().OverflowCount()
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleVersion(w http.ResponseWriter, r *http.Request) {
	out := map[string]string{"version": s.Version}
	if !s.versionRequestCanSeeIdentity(r) {
		writeJSON(w, http.StatusOK, out)
		return
	}
	if strings.TrimSpace(s.DesktopID) != "" {
		out["desktop_id"] = strings.TrimSpace(s.DesktopID)
	}
	if strings.TrimSpace(s.DesktopName) != "" {
		out["desktop_name"] = strings.TrimSpace(s.DesktopName)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) versionRequestCanSeeIdentity(r *http.Request) bool {
	if s.Auth == nil {
		return false
	}
	principal, ok := s.Auth.Identify(r)
	if !ok {
		return false
	}
	switch principal.Kind {
	case remote.PrincipalMaster, remote.PrincipalDevice, remote.PrincipalUser:
		return true
	}
	return false
}

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	archived := store.ArchivedExclude
	switch q.Get("archived") {
	case "", "0":
	case "1":
		archived = store.ArchivedOnly
	default:
		writeError(w, http.StatusBadRequest, "invalid archived")
		return
	}
	opts := store.ListTasksOpts{
		Status:          q.Get("status"),
		Before:          q.Get("before"),
		Query:           q.Get("q"),
		RoutineID:       q.Get("routine_id"),
		OrderByActivity: q.Get("order") == "activity",
		Scope:           taskScope(r),
		Archived:        archived,
	}
	if lim := q.Get("limit"); lim != "" {
		n, err := strconv.Atoi(lim)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		opts.Limit = n
	}
	tasks, err := s.Engine.List(r.Context(), opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if tasks == nil {
		tasks = []store.Task{}
	}
	writeJSON(w, http.StatusOK, tasks)
}

func (s *Server) handleListAgents(w http.ResponseWriter, r *http.Request) {
	if s.ListAgents != nil {
		list := s.ListAgents()
		if list == nil {
			list = []AgentInfo{}
		}
		writeJSON(w, http.StatusOK, hideAgentBinaries(r, list))
		return
	}
	// Tests without discovery: mirror engine adapters.
	var list []AgentInfo
	def := ""
	if s.Engine != nil {
		def = s.Engine.DefaultAgent()
		for _, id := range s.Engine.AgentIDs() {
			list = append(list, AgentInfo{
				ID:        id,
				Name:      id,
				Installed: true,
				Available: true,
				Default:   id == def,
			})
		}
	}
	if list == nil {
		list = []AgentInfo{}
	}
	writeJSON(w, http.StatusOK, hideAgentBinaries(r, list))
}

func hideAgentBinaries(r *http.Request, list []AgentInfo) []AgentInfo {
	p, ok := remote.PrincipalFromContext(r.Context())
	if ok && store.ActsForHolder(p) {
		return list
	}
	// AgentInfo is a value type, so this copies rather than mutating whatever
	// ListAgents handed back — which may be shared with the management view.
	redacted := make([]AgentInfo, len(list))
	copy(redacted, list)
	for i := range redacted {
		redacted[i].Binary = ""
	}
	return redacted
}

func (s *Server) handleAgentsManagement(w http.ResponseWriter, r *http.Request) {
	agents := s.managementAgentInfos()
	cache := s.managementCache()
	if r.URL.Query().Get("refresh") == "1" {
		cache.Invalidate()
	}
	key := detect.ManagementCacheKey(agents)
	writeJSON(w, http.StatusOK, cache.Get(key, agents))
}

func (s *Server) managementCache() *detect.ManagementCache {
	s.mgmtCacheMu.Lock()
	defer s.mgmtCacheMu.Unlock()
	if s.mgmtCache == nil {
		s.mgmtCache = detect.NewManagementCache(0)
	}
	return s.mgmtCache
}

func (s *Server) managementAgentInfos() []detect.Info {
	if s.ListAgents != nil {
		list := s.ListAgents()
		out := make([]detect.Info, 0, len(list))
		for _, a := range list {
			out = append(out, detect.Info{
				ID:        a.ID,
				Name:      a.Name,
				Binary:    a.Binary,
				Installed: a.Installed,
				Available: a.Available,
				Default:   a.Default,
				Reason:    a.Reason,
			})
		}
		return out
	}
	if s.Engine != nil {
		def := s.Engine.DefaultAgent()
		var out []detect.Info
		for _, id := range s.Engine.AgentIDs() {
			out = append(out, detect.Info{
				ID:        id,
				Name:      id,
				Installed: true,
				Available: true,
				Default:   id == def,
			})
		}
		return out
	}
	return detect.Scan("")
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	var req task.CreateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	if err := s.validateTaskCreateRequest(r.Context(), req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if p, ok := remote.PrincipalFromContext(r.Context()); ok {
		req.OwnerUserID = p.UserID
	}
	// Best-effort project context inject. Failures never block task creation.
	s.maybeInjectProjectContext(r.Context(), &req)
	t, err := s.Engine.Create(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	t = s.recordWhereTheWorkIs(r.Context(), t)
	writeJSON(w, http.StatusCreated, t)
}

func (s *Server) validateTaskCreateRequest(ctx context.Context, req task.CreateRequest) error {
	if strings.TrimSpace(req.Agent) == "" && s.Engine != nil {
		req.Agent = s.Engine.DefaultAgentContext(ctx)
	}
	if err := s.validateExecutingDevice(ctx, req.ExecutingDeviceID); err != nil {
		return err
	}
	return ValidateTaskCreateRequest(ctx, req)
}

// validateExecutingDevice rejects a task aimed at a machine this Hub does not
// know, or one it knows has been revoked.
func (s *Server) validateExecutingDevice(ctx context.Context, deviceID string) error {
	return ValidateExecutingDevice(ctx, s.Store, s.DesktopID, deviceID)
}

// ValidateExecutingDevice checks that a task's target is a machine this Hub can actually hand work to.
func ValidateExecutingDevice(ctx context.Context, st *store.Store, selfDeviceID, deviceID string) error {
	deviceID = strings.TrimSpace(deviceID)
	if deviceID == "" || st == nil {
		return nil
	}
	// This daemon is a valid answer for "where should this run", and it is not a
	// paired device of itself.
	if deviceID == strings.TrimSpace(selfDeviceID) {
		return nil
	}
	device, err := st.GetDevice(ctx, deviceID)
	if err != nil {
		return fmt.Errorf("unknown device %q", deviceID)
	}
	if device.RevokedAt != nil {
		return fmt.Errorf("device %q has been revoked", deviceID)
	}
	return nil
}

// ValidateTaskCreateRequest is shared by REST and public MCP task creation.
func ValidateTaskCreateRequest(ctx context.Context, req task.CreateRequest) error {
	return nil
}

func (s *Server) handleGetTask(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	t, err := s.Engine.Get(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleTaskLimitWait(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	wait, err := s.Store.GetTaskLimitWait(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, wait)
}

func (s *Server) handleListEvents(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	since := 0
	if v := r.URL.Query().Get("since_seq"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid since_seq")
			return
		}
		since = n
	}
	limit := 0
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		limit = n
	}
	evs, err := s.Engine.Events(r.Context(), id, since)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if evs == nil {
		evs = []store.Event{}
	}
	if limit > 0 && len(evs) > limit {
		evs = evs[:limit]
	}
	writeJSON(w, http.StatusOK, evs)
}

func (s *Server) handleDeleteTask(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	err := s.Engine.Delete(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleArchiveTask(w http.ResponseWriter, r *http.Request) {
	s.setTaskArchived(w, r, true)
}

func (s *Server) handleUnarchiveTask(w http.ResponseWriter, r *http.Request) {
	s.setTaskArchived(w, r, false)
}

func (s *Server) setTaskArchived(w http.ResponseWriter, r *http.Request, archived bool) {
	id := chi.URLParam(r, "id")
	t, err := s.Engine.SetArchived(r.Context(), id, archived)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleCancelTask(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	t, err := s.Engine.Cancel(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleFollowUp(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body task.FollowUpRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	if err := ValidateTaskFollowUpRequest(r.Context(), s.Engine, id, &body); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not found")
		} else {
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	t, err := s.Engine.FollowUpWith(r.Context(), id, body)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrConflict) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

// ValidateTaskFollowUpRequest is shared by REST and public MCP handoffs.
func ValidateTaskFollowUpRequest(ctx context.Context, engine *task.Engine, id string, body *task.FollowUpRequest) error {
	if engine == nil || body == nil {
		return fmt.Errorf("task engine and follow-up are required")
	}
	return nil
}

func (s *Server) handleRestoreTaskWorkspace(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		EventSeq int `json:"event_seq"`
	}
	if r.Body != nil {
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
	}
	t, err := s.Engine.RestoreWorkspace(r.Context(), id, body.EventSeq)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrConflict) {
		writeError(w, http.StatusConflict, "task is not terminal")
		return
	}
	if errors.Is(err, workspace.ErrCheckpointUnavailable) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if errors.Is(err, workspace.ErrNotIsolated) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleRetry(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body task.RetryRequest
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
	}
	t, err := s.Engine.Retry(r.Context(), id, body)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrNotTerminal) {
		writeError(w, http.StatusConflict, "task is not terminal")
		return
	}
	if errors.Is(err, task.ErrInvalidSeq) {
		writeError(w, http.StatusBadRequest, "invalid from_seq")
		return
	}
	if errors.Is(err, workspace.ErrCheckpointUnavailable) || errors.Is(err, workspace.ErrNotIsolated) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleLimitContinue(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body task.LimitContinueRequest
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
	}
	t, err := s.Engine.LimitContinue(r.Context(), id, body)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrConflict) || errors.Is(err, task.ErrNotTerminal) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		// Validation-ish errors (bad action, missing agent) → 400
		msg := err.Error()
		if strings.Contains(msg, "invalid action") || strings.Contains(msg, "required") || strings.Contains(msg, "unknown or unavailable") || strings.Contains(msg, "already") {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
		writeError(w, http.StatusInternalServerError, msg)
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleFork(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body task.ForkRequest
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
	}
	t, err := s.Engine.Fork(r.Context(), id, body)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrInvalidSeq) {
		writeError(w, http.StatusBadRequest, "invalid from_seq")
		return
	}
	if errors.Is(err, workspace.ErrCheckpointUnavailable) || errors.Is(err, workspace.ErrNotIsolated) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, t)
}

func (s *Server) handleListApprovals(w http.ResponseWriter, r *http.Request) {
	opts := store.ListApprovalsOpts{
		Status: r.URL.Query().Get("status"),
		Scope:  taskScope(r),
	}
	list, err := s.Engine.ListApprovals(r.Context(), opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Approval{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleDecision(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body task.DecisionRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	decision := strings.TrimSpace(body.Decision)
	switch decision {
	case store.DecisionApproved, store.DecisionDenied:
	default:
		writeError(w, http.StatusBadRequest, "decision must be approved or denied")
		return
	}
	a, err := s.Engine.Decide(r.Context(), id, decision, clientTypeFromRequest(r))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrAlreadyDecided) {
		writeError(w, http.StatusConflict, "already decided")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, a)
}

// ApprovalRelay hands a permission question to the Hub this daemon works for.
type ApprovalRelay interface {
	// Owns reports whether that execution is a turn this machine runs for a Hub.
	Owns(executionID string) bool
	// Ask sends the question and returns the Hub's approval id.
	Ask(ctx context.Context, req task.CreateApprovalRequest) (string, error)
	// Waiting reports whether that approval id is one this machine forwarded.
	Waiting(approvalID string) bool
	// Decision blocks until the Hub has decided it.
	Decision(ctx context.Context, approvalID string) (string, error)
}

func (s *Server) handleInternalCreateApproval(w http.ResponseWriter, r *http.Request) {
	var req task.CreateApprovalRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	if s.ApprovalRelay != nil && s.ApprovalRelay.Owns(req.ExecutionID) {
		id, err := s.ApprovalRelay.Ask(r.Context(), req)
		if err != nil {
			// Nothing was recorded anywhere, so the agent must hear that rather
			// than wait for an answer nobody will give.
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{
			"id":       id,
			"task_id":  req.TaskID,
			"kind":     req.Kind,
			"decision": store.DecisionPending,
		})
		return
	}
	a, err := s.Engine.RequestApproval(r.Context(), req)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if errors.Is(err, task.ErrConflict) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, a)
}

func (s *Server) handleInternalWaitApproval(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if s.ApprovalRelay != nil && s.ApprovalRelay.Waiting(id) {
		decision, err := s.ApprovalRelay.Decision(r.Context(), id)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "decision": decision})
		return
	}
	timeout := 30 * time.Second
	if v := r.URL.Query().Get("timeout"); v != "" {
		sec, err := strconv.Atoi(v)
		if err != nil || sec < 0 {
			writeError(w, http.StatusBadRequest, "invalid timeout")
			return
		}
		if sec > 30 {
			sec = 30
		}
		timeout = time.Duration(sec) * time.Second
	}
	a, err := s.Engine.WaitApproval(r.Context(), id, timeout)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, a)
}

func (s *Server) handleListUserQuestions(w http.ResponseWriter, r *http.Request) {
	opts := store.ListUserQuestionsOpts{
		Status: r.URL.Query().Get("status"),
		Scope:  taskScope(r),
	}
	list, err := s.Engine.ListUserQuestions(r.Context(), opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.UserQuestion{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleAnswerUserQuestion(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body task.AnswerUserQuestionRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	if len(body.Selected) == 0 && strings.TrimSpace(body.OtherText) == "" {
		writeError(w, http.StatusBadRequest, "selected or other_text is required")
		return
	}
	q, err := s.Engine.AnswerUserQuestion(r.Context(), id, body, clientTypeFromRequest(r))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, task.ErrAlreadyAnswered) {
		writeError(w, http.StatusConflict, "already answered")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, q)
}

func (s *Server) handleInternalCreateUserQuestion(w http.ResponseWriter, r *http.Request) {
	var req task.CreateUserQuestionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	q, err := s.Engine.RequestUserQuestion(r.Context(), req)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if errors.Is(err, task.ErrConflict) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, q)
}

func (s *Server) handleInternalWaitUserQuestion(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	timeout := 30 * time.Second
	if v := r.URL.Query().Get("timeout"); v != "" {
		sec, err := strconv.Atoi(v)
		if err != nil || sec < 0 {
			writeError(w, http.StatusBadRequest, "invalid timeout")
			return
		}
		if sec > 30 {
			sec = 30
		}
		timeout = time.Duration(sec) * time.Second
	}
	q, err := s.Engine.WaitUserQuestion(r.Context(), id, timeout)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, q)
}

func (s *Server) handleRecentCwds(w http.ResponseWriter, r *http.Request) {
	cwds, err := s.Engine.RecentCwds(r.Context(), 15)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if cwds == nil {
		cwds = []string{}
	}
	writeJSON(w, http.StatusOK, cwds)
}

// settingsResponse is GET /api/settings (spec §8 / §9 page 4).
type settingsResponse struct {
	UIBaseURL   string `json:"ui.base_url"`
	PriceTable  string `json:"price_table"`
	AgentLimits string `json:"agent_limits"`
	// PushAPNsConfigured says whether this node can send to iPhones at all.
	PushAPNsConfigured bool `json:"push_apns_configured"`
	// AgentRoles is a JSON array of role presets.
	AgentRoles string `json:"agent_roles"`
	// Cognition provider (OpenAI-compatible).
	ProviderKind     string `json:"provider.kind"`
	ProviderBaseURL  string `json:"provider.base_url"`
	ProviderAPIKey   string `json:"provider.api_key"`
	ProviderModel    string `json:"provider.model"`
	ProviderStream   string `json:"provider.stream"`
	ProviderActiveID string `json:"provider.active_id"`
	AgentDefault     string `json:"agent.default"`
	LimitPolicy      string `json:"limit_policy"`
	LimitFallback    string `json:"limit_policy.fallback_agents"`
	QuotaWaitNotify  string `json:"notify.quota_wait_after_secs"`
	AutoImportMode   string `json:"agent_sessions.auto_import_mode"`
	NetworkMode      string `json:"network_mode"`
	ConnectURL       string `json:"connect_url"`
	Token            string `json:"token"`
	RelayStatus
	CloudflareRelayStatus
}

// Allowed settings keys for PUT (subset of store keys).
var puttableSettings = map[string]bool{
	"ui.base_url":                  true,
	"price_table":                  true,
	"agent_limits":                 true,
	"agent_roles":                  true,
	"provider.kind":                true,
	"provider.base_url":            true,
	"provider.api_key":             true,
	"provider.model":               true,
	"provider.stream":              true,
	"agent.default":                true,
	"limit_policy":                 true,
	"limit_policy.fallback_agents": true,
	"notify.quota_wait_after_secs": true,
	store.KeyAutoImportMode:        true,
	"relay.url":                    true,
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	get := func(key string) string {
		v, err := s.Store.GetSetting(ctx, key)
		if err != nil {
			return ""
		}
		return v
	}
	tok := s.Token
	if s.TokenFn != nil {
		if t := s.TokenFn(); t != "" {
			tok = t
		}
	}
	if !isMasterRequest(r) {
		tok = ""
	}
	base := get("ui.base_url")
	if base == "" {
		base = s.BaseURL
	}
	// Always rebuild connect URL with the current token so rotate stays correct.
	// The stored fallback carries a token too, so it is only for the master.
	connect := ""
	if base != "" && tok != "" {
		connect = strings.TrimRight(base, "/") + "/?token=" + tok
	} else if s.ConnectURL != "" && isMasterRequest(r) {
		connect = s.ConnectURL
	}
	priceTable := get(store.KeyPriceTable)
	if strings.TrimSpace(priceTable) == "" {
		priceTable = store.DefaultPriceTableJSON
	}
	agentLimits := get(store.KeyAgentLimits)
	if strings.TrimSpace(agentLimits) == "" {
		agentLimits = "{}"
	}
	autoImportMode := store.AutoImportDisabled
	// Active cognition provider from multi-provider registry (legacy keys mirrored).
	provKind := firstNonEmpty(get("provider.kind"), "openai-compatible")
	provBase := get("provider.base_url")
	provKey := get("provider.api_key")
	provModel := get("provider.model")
	provStream := get(provider.KeyStream)
	if provStream == "" {
		provStream = "false"
	}
	provActive := get(provider.KeyActiveProvider)
	reg, err := provider.LoadRegistryMetadata(ctx, s.Store)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	provActive = reg.ActiveID
	if active, ok := reg.Active(); ok {
		provKind = firstNonEmpty(active.Kind, "openai-compatible")
		provBase = active.BaseURL
		provKey = active.APIKey
		provModel = active.Model
		if active.Stream {
			provStream = "true"
		} else {
			provStream = "false"
		}
	}
	relayStatus := RelayStatus{URL: get("relay.url"), State: "disabled"}
	if s.RelaySnapshot != nil {
		relayStatus = s.RelaySnapshot()
	}
	cloudflareStatus := CloudflareRelayStatus{ScriptName: "kin-relay"}
	if s.Cloudflare != nil {
		status := s.Cloudflare.Status(ctx)
		cloudflareStatus = CloudflareRelayStatus{
			Authenticated: status.Authenticated,
			AccountID:     status.AccountID,
			AccountName:   status.AccountName,
			ScriptName:    status.ScriptName,
			WorkerURL:     status.WorkerURL,
			CustomDomain:  status.CustomDomain,
			CustomURL:     status.CustomURL,
			ZoneID:        status.ZoneID,
			ZoneName:      status.ZoneName,
			LastError:     status.LastError,
		}
	}
	networkMode := s.NetworkMode
	networkParts := make([]string, 0, 3)
	for _, part := range strings.Split(networkMode, "+") {
		if part != "" && part != "relay" {
			networkParts = append(networkParts, part)
		}
	}
	if relayStatus.URL != "" {
		networkParts = append(networkParts, "relay")
	}
	networkMode = strings.Join(networkParts, "+")
	if relayStatus.PairingURL != "" {
		connect = relayStatus.PairingURL
	}
	writeJSON(w, http.StatusOK, settingsResponse{
		UIBaseURL:             base,
		PushAPNsConfigured:    s.apnsConfigured(ctx),
		PriceTable:            priceTable,
		AgentLimits:           agentLimits,
		AgentRoles:            get("agent_roles"),
		ProviderKind:          provKind,
		ProviderBaseURL:       provBase,
		ProviderAPIKey:        provider.MaskAPIKey(provKey),
		ProviderModel:         provModel,
		ProviderStream:        provStream,
		ProviderActiveID:      provActive,
		AgentDefault:          get("agent.default"),
		LimitPolicy:           firstNonEmpty(get(task.KeyLimitPolicy), task.LimitPolicyWait),
		LimitFallback:         get(task.KeyLimitFallbackAgents),
		QuotaWaitNotify:       get(task.KeyQuotaWaitNotifyAfterSecs),
		AutoImportMode:        autoImportMode,
		NetworkMode:           networkMode,
		ConnectURL:            connect,
		Token:                 tok,
		RelayStatus:           relayStatus,
		CloudflareRelayStatus: cloudflareStatus,
	})
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	var body map[string]string
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	ctx := r.Context()
	clearProviderKey := body["provider.clear_api_key"] == "1" || body["provider.clear_api_key"] == "true"
	delete(body, "provider.clear_api_key")

	providerSlotTouched := clearProviderKey
	for k, v := range body {
		if !puttableSettings[k] {
			writeError(w, http.StatusBadRequest, "unknown or read-only setting: "+k)
			return
		}
		if strings.HasPrefix(k, "provider.") {
			providerSlotTouched = true
		}
		if k == store.KeyPriceTable {
			// Empty value clears the override so GET/LoadPriceTable use the
			// embedded LiteLLM-curated defaults again.
			if strings.TrimSpace(v) != "" {
				if _, err := store.ParsePriceTable(v); err != nil {
					writeError(w, http.StatusBadRequest, err.Error())
					return
				}
				// Canonical compact form for storage.
				if t, err := store.ParsePriceTable(v); err == nil {
					if b, err := json.Marshal(t); err == nil {
						v = string(b)
					}
				}
			} else {
				v = ""
			}
		}
		if k == store.KeyAgentLimits {
			if _, err := store.ParseAgentLimits(v); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		if k == "agent_roles" && strings.TrimSpace(v) != "" {
			// Opaque to the daemon, but a truncated write should be refused at
			// the boundary rather than silently read back as "no roles".
			var roles []json.RawMessage
			if err := json.Unmarshal([]byte(v), &roles); err != nil {
				writeError(w, http.StatusBadRequest, "agent_roles must be a JSON array")
				return
			}
		}
		if k == task.KeyLimitPolicy {
			v = task.NormalizeLimitPolicy(v)
		}
		if k == task.KeyLimitFallbackAgents {
			v = strings.TrimSpace(v)
			if v != "" && v != "[]" {
				var ids []string
				if err := json.Unmarshal([]byte(v), &ids); err != nil {
					writeError(w, http.StatusBadRequest, "limit_policy.fallback_agents must be a JSON array of agent ids")
					return
				}
				// Canonical compact form.
				if b, err := json.Marshal(ids); err == nil {
					v = string(b)
				}
			}
		}
		if k == "agent.default" {
			v = strings.TrimSpace(v)
			if v != "" {
				if err := s.validateAgentDefault(r.Context(), v); err != nil {
					writeError(w, http.StatusBadRequest, err.Error())
					return
				}
			}
		}
		if k == store.KeyAutoImportMode {
			normalized, err := store.NormalizeAutoImportMode(v)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			v = normalized
		}
		body[k] = v
	}
	oldRelayURL := s.currentRelayURL(ctx)
	oldAgentDefault, _ := s.Store.GetSetting(ctx, "agent.default")
	if providerSlotTouched {
		if err := provider.SaveSettingsWithLegacyProvider(ctx, s.Store, body, clearProviderKey); err != nil {
			writeProviderMutationError(w, err)
			return
		}
	} else if err := s.Store.SetSettings(ctx, body); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if v, ok := body["agent.default"]; ok && s.RefreshNodeHello != nil &&
		strings.TrimSpace(v) != strings.TrimSpace(oldAgentDefault) {
		s.RefreshNodeHello()
	}
	if relayURL, ok := body["relay.url"]; ok && !s.applyRelayURL(w, ctx, strings.TrimSpace(relayURL), oldRelayURL, false) {
		return
	}
	if value, ok := body["ui.base_url"]; ok {
		s.BaseURL = strings.TrimRight(strings.TrimSpace(value), "/")
	}
	s.handleGetSettings(w, r)
}

func (s *Server) currentRelayURL(ctx context.Context) string {
	var old string
	if s.Store != nil {
		old, _ = s.Store.GetSetting(ctx, "relay.url")
	}
	if old == "" && s.RelaySnapshot != nil {
		old = s.RelaySnapshot().URL
	}
	return old
}

func (s *Server) applyRelayURL(w http.ResponseWriter, ctx context.Context, targetURL, oldURL string, persistNew bool) bool {
	if persistNew && s.Store != nil {
		if err := s.Store.SetSetting(ctx, "relay.url", targetURL); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return false
		}
	}
	if s.ConfigureRelay != nil {
		if _, err := s.ConfigureRelay(ctx, targetURL); err != nil {
			if s.Store != nil {
				if rollbackErr := s.Store.SetSetting(ctx, "relay.url", oldURL); rollbackErr != nil {
					_, _ = s.ConfigureRelay(ctx, oldURL)
					writeError(w, http.StatusInternalServerError, fmt.Sprintf("configure relay: %v; rollback relay setting: %v", err, rollbackErr))
					return false
				}
			}
			_, _ = s.ConfigureRelay(ctx, oldURL)
			writeError(w, http.StatusBadRequest, err.Error())
			return false
		}
	}
	return true
}

func (s *Server) handleRefreshRelayPairing(w http.ResponseWriter, r *http.Request) {
	if s.RefreshRelayPairing == nil {
		writeError(w, http.StatusNotImplemented, "relay is not available")
		return
	}
	if _, err := s.RefreshRelayPairing(r.Context()); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.handleGetSettings(w, r)
}

func (s *Server) handleCloudflareOAuthStart(w http.ResponseWriter, r *http.Request) {
	if s.Cloudflare == nil {
		writeError(w, http.StatusNotImplemented, "Cloudflare integration is not available")
		return
	}
	authURL, err := s.Cloudflare.BeginAuth(r.Context())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"auth_url": authURL})
}

func (s *Server) handleCloudflareOAuthCallback(w http.ResponseWriter, r *http.Request) {
	if s.Cloudflare == nil {
		http.Error(w, "Cloudflare integration is not available", http.StatusNotImplemented)
		return
	}
	if errText := strings.TrimSpace(r.URL.Query().Get("error")); errText != "" {
		http.Error(w, "Cloudflare authorization failed: "+errText, http.StatusBadRequest)
		return
	}
	if err := s.Cloudflare.CompleteAuth(r.Context(), r.URL.Query().Get("state"), r.URL.Query().Get("code")); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	target := "kin://settings?cloudflare=connected"
	targetJSON, _ := json.Marshal(target)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><title>Cloudflare connected</title><body style="font:14px -apple-system,BlinkMacSystemFont,sans-serif;padding:24px"><h1>Cloudflare connected</h1><p>Returning to Kin Desktop...</p><p><a href="%s">Open Kin Desktop</a></p><script>setTimeout(()=>window.location.href=%s,300);setTimeout(()=>window.close(),1200)</script></body>`, target, string(targetJSON))
}

func (s *Server) handleCloudflareAccounts(w http.ResponseWriter, r *http.Request) {
	if s.Cloudflare == nil {
		writeError(w, http.StatusNotImplemented, "Cloudflare integration is not available")
		return
	}
	accounts, err := s.Cloudflare.Accounts(r.Context())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"accounts": accounts})
}

func (s *Server) handleCloudflareZones(w http.ResponseWriter, r *http.Request) {
	if s.Cloudflare == nil {
		writeError(w, http.StatusNotImplemented, "Cloudflare integration is not available")
		return
	}
	zones, err := s.Cloudflare.Zones(r.Context(), r.URL.Query().Get("account_id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"zones": zones})
}

func (s *Server) handleCloudflareRelayDeploy(w http.ResponseWriter, r *http.Request) {
	if s.Cloudflare == nil {
		writeError(w, http.StatusNotImplemented, "Cloudflare integration is not available")
		return
	}
	var body cloudflare.DeployRequest
	if !decodeOptionalJSON(w, r, 1<<20, &body) {
		return
	}
	result, err := s.Cloudflare.DeployRelay(r.Context(), body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	oldRelayURL := s.currentRelayURL(r.Context())
	if !s.applyRelayURL(w, r.Context(), result.WorkerURL, oldRelayURL, true) {
		return
	}
	s.handleGetSettings(w, r)
}

func (s *Server) handleCloudflareRelayDomain(w http.ResponseWriter, r *http.Request) {
	if s.Cloudflare == nil {
		writeError(w, http.StatusNotImplemented, "Cloudflare integration is not available")
		return
	}
	var body cloudflare.DomainRequest
	if !decodeOptionalJSON(w, r, 1<<20, &body) {
		return
	}
	result, err := s.Cloudflare.BindRelayDomain(r.Context(), body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	oldRelayURL := s.currentRelayURL(ctx)
	if s.Store != nil {
		if err := s.Store.SetSetting(ctx, "relay.url", result.URL); err != nil {
			_ = s.Cloudflare.DetachRelayDomain(ctx, result.AccountID, result.ID)
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if s.ConfigureRelay != nil {
		if _, err := s.ConfigureRelay(ctx, result.URL); err != nil {
			_ = s.Cloudflare.DetachRelayDomain(ctx, result.AccountID, result.ID)
			if s.Store != nil {
				if rollbackErr := s.Store.SetSetting(ctx, "relay.url", oldRelayURL); rollbackErr != nil {
					_, _ = s.ConfigureRelay(ctx, oldRelayURL)
					writeError(w, http.StatusInternalServerError, fmt.Sprintf("configure relay: %v; rollback relay setting: %v", err, rollbackErr))
					return
				}
			}
			_, _ = s.ConfigureRelay(ctx, oldRelayURL)
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if err := s.Cloudflare.RememberRelayDomain(ctx, result); err != nil {
		if s.Store != nil {
			_ = s.Store.SetSetting(ctx, "relay.url", oldRelayURL)
		}
		if s.ConfigureRelay != nil {
			_, _ = s.ConfigureRelay(ctx, oldRelayURL)
		}
		_ = s.Cloudflare.DetachRelayDomain(ctx, result.AccountID, result.ID)
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.handleGetSettings(w, r)
}

// notifyTestResponse is POST /api/notify/test.
type notifyTestResponse struct {
	OK      bool                   `json:"ok"`
	Results []notify.ChannelResult `json:"results"`
}

type notifyTestRequest struct {
	// Channel is "desktop" to ring only this Mac, or empty/"all" for every channel.
	Channel string `json:"channel"`
}

func (s *Server) handleNotifyTest(w http.ResponseWriter, r *http.Request) {
	if s.Notify == nil {
		writeError(w, http.StatusServiceUnavailable, "notifications are unavailable")
		return
	}
	var body notifyTestRequest
	if r.Body != nil {
		// An empty body is the original contract (every channel); a malformed
		// one is a client error rather than a silent fallback.
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
	}
	channel := strings.TrimSpace(body.Channel)
	if channel != "" && channel != "all" && channel != "desktop" {
		writeError(w, http.StatusBadRequest, "channel must be desktop or all")
		return
	}
	sender := s.Notify
	payload := notify.Payload{
		Title: "Kin test",
		Body:  "Notification test from kin",
		URL:   sender.DeepLink(r.Context(), "/settings"),
		Kind:  "test",
		ID:    "test",
		// The endpoint's contract is "every channel"; an owner-scoped test
		// would silently skip account-owned phones on a node with accounts.
		Broadcast: true,
	}
	results := make([]notify.ChannelResult, 0, 2)
	if sender.Publish(payload) {
		results = append(results, notify.ChannelResult{Channel: "desktop", OK: true, Status: "ok"})
	}
	if channel != "desktop" {
		results = append(results, sender.DeliverAPNs(r.Context(), payload)...)
	}
	anyOK := false
	for _, res := range results {
		if res.OK {
			anyOK = true
			break
		}
	}
	writeJSON(w, http.StatusOK, notifyTestResponse{OK: anyOK, Results: results})
}

func (s *Server) handleUsageSummary(w http.ResponseWriter, r *http.Request) {
	days := 30
	if d := r.URL.Query().Get("days"); d != "" {
		n, err := strconv.Atoi(d)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid days")
			return
		}
		days = n
	}
	rows, err := s.Store.UsageSummary(r.Context(), days)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if rows == nil {
		rows = []store.UsageRow{}
	}
	writeJSON(w, http.StatusOK, rows)
}

func (s *Server) handleUsageLimits(w http.ResponseWriter, r *http.Request) {
	statuses, err := s.Store.AgentLimitStatuses(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if statuses == nil {
		statuses = []store.AgentLimitStatus{}
	}
	writeJSON(w, http.StatusOK, statuses)
}

func (s *Server) handleTaskUsage(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	usage, err := s.Store.TaskUsage(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	window, _ := s.Store.LoadPriceTable(r.Context()).ContextWindow(usage.Context.Model)
	writeJSON(w, http.StatusOK, struct {
		store.TaskUsage
		ContextWindow int64 `json:"context_window"`
	}{TaskUsage: usage, ContextWindow: window})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Local daemon; same-origin UI and ?token= clients.
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	sub := s.Engine.Bus().SubscribeFor(taskScope(r))
	if sub == nil {
		_ = conn.Close(websocket.StatusInternalError, "event stream unavailable")
		return
	}
	defer s.Engine.Bus().Unsubscribe(sub)

	ctx := r.Context()
	principal, _ := remote.PrincipalFromContext(ctx)
	var revokeTicker *time.Ticker
	if principal.Kind == remote.PrincipalDevice && principal.DeviceID != "" && s.Store != nil {
		revokeTicker = time.NewTicker(5 * time.Second)
		defer revokeTicker.Stop()
	}
	// Clients only ping; read loop detects disconnect.
	go func() {
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				return
			}
		}
	}()

	for {
		select {
		case <-ctx.Done():
			return
		case <-tickerChannel(revokeTicker):
			active, err := s.Store.DeviceActive(ctx, principal.DeviceID)
			if err != nil || !active {
				return
			}
		case msg, ok := <-sub:
			if !ok {
				return
			}
			data, err := json.Marshal(msg)
			if err != nil {
				continue
			}
			writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = conn.Write(writeCtx, websocket.MessageText, data)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func tickerChannel(ticker *time.Ticker) <-chan time.Time {
	if ticker == nil {
		return nil
	}
	return ticker.C
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeOptionalJSON(w http.ResponseWriter, r *http.Request, limit int64, dst any) bool {
	if r.Body == nil {
		return true
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(dst); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return false
	}
	return true
}

func clientTypeFromRequest(r *http.Request) string {
	if principal, ok := remote.PrincipalFromContext(r.Context()); ok &&
		principal.Kind == remote.PrincipalDevice && principal.DeviceID != "" {
		return "ios:" + principal.DeviceID
	}
	if ct := r.Header.Get("X-Client-Type"); ct != "" {
		ct = strings.TrimSpace(ct)
		if ct != "" && len(ct) <= 64 {
			return ct
		}
	}
	return "web"
}

// validateAgentDefault ensures the preferred host agent is registered and
// currently runnable.
func (s *Server) validateAgentDefault(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	if s.Engine == nil {
		return nil
	}
	if !s.Engine.HasAgent(id) {
		// Discovery-only ids (skills catalog) cannot be host until a Kin adapter exists.
		if detect.IsLocallyPresent(id) {
			return fmt.Errorf("agent %q is installed locally but not supported as a Kin host yet", id)
		}
		return fmt.Errorf("unknown agent %q", id)
	}
	if _, err := s.Engine.Agents().GetRunnable(ctx, id); err != nil {
		return fmt.Errorf("agent %q is not available (%v)", id, err)
	}
	return nil
}
