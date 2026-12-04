package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/approvemcp"
	"github.com/vuuihc/openkin/internal/daemonlock"
	"github.com/vuuihc/openkin/internal/mcp"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/server"
	"github.com/vuuihc/openkin/internal/store"
)

// version is overridable at link time via -ldflags "-X main.version=…".
var version = "0.0.0-dev"

const stateDirBusyExit = 75

var errStateDirBusy = errors.New("another kin daemon owns the state directory")

func daemonExitCode(err error) int {
	if errors.Is(err, daemonlock.ErrHeld) || errors.Is(err, errStateDirBusy) {
		return stateDirBusyExit
	}
	return 1
}

func withSignal(fn func(context.Context) error) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return fn(ctx)
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func parseFlags(name string, args []string, bind func(*flag.FlagSet)) error {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	bind(fs)
	return fs.Parse(args)
}

func withStore(fn func(*store.Store) error) error {
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	dbPath := filepath.Join(stateDir, "kin.db")
	st, err := store.Open(dbPath)
	if err != nil {
		return fmt.Errorf("open %s: %w", dbPath, err)
	}
	defer st.Close()
	return fn(st)
}

func main() {
	if len(os.Args) < 2 {
		usage(2)
	}
	var err error
	switch os.Args[1] {
	case "serve":
		if err := server.Serve(version); err != nil {
			fmt.Fprintf(os.Stderr, "kin serve: %v\n", err)
			os.Exit(daemonExitCode(err))
		}
		return
	case "supervise":
		if err := withSignal(func(ctx context.Context) error { return runSupervise(ctx, os.Args[2:]) }); err != nil {
			fmt.Fprintf(os.Stderr, "kin supervise: %v\n", err)
			os.Exit(daemonExitCode(err))
		}
		return
	case "token":
		err = runToken(os.Args[2:])
	case "version":
		fmt.Println(version)
		return
	case "help", "-h", "--help":
		usage(0)
	default:
		cmds := map[string]func([]string) error{
			"approve-mcp": func([]string) error { return withSignal(approvemcp.Run) },
			"mcp":         func(a []string) error { return withSignal(func(ctx context.Context) error { return runMCP(ctx, a) }) },
			"notify":      runNotify,
			"export":      runExport,
			"hub":         runHub,
			"health":      runHealth,
		}
		if fn, ok := cmds[os.Args[1]]; ok {
			err = fn(os.Args[2:])
		} else {
			fmt.Fprintf(os.Stderr, "unknown command: %s\n", os.Args[1])
			usage(2)
		}
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "kin %s: %v\n", os.Args[1], err)
		os.Exit(1)
	}
}

func runHealth(args []string) error {
	var addr string
	if err := parseFlags("health", args, func(fs *flag.FlagSet) {
		fs.StringVar(&addr, "addr", "", "daemon base URL (default http://127.0.0.1:$KIN_PORT)")
	}); err != nil {
		return err
	}
	base := strings.TrimRight(addr, "/")
	if base == "" {
		base = "http://127.0.0.1:" + envOr("KIN_PORT", "7777")
	}
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Get(base + "/api/health")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %s", base, resp.Status)
	}
	return nil
}

func runMCP(ctx context.Context, args []string) error {
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	var daemon, client, scopes string
	if err := parseFlags("mcp", args, func(fs *flag.FlagSet) {
		fs.StringVar(&daemon, "daemon", envOr("KIN_DAEMON", "http://127.0.0.1:7777"), "Kin daemon MCP URL")
		fs.StringVar(&client, "client", envOr("KIN_MCP_CLIENT", "stdio-client"), "MCP client identity for audit")
		fs.StringVar(&scopes, "scope", "read,write", "MCP scopes: read,write,admin")
	}); err != nil {
		return err
	}
	token, err := remote.ReadToken(stateDir)
	if err != nil {
		return fmt.Errorf("read daemon token: %w", err)
	}
	return mcp.RunStdio(ctx, daemon, token, client, scopes, os.Stdin, os.Stdout, os.Stderr)
}

func runHub(args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("usage: kin hub init [--email EMAIL] [--domain HOST] | kin hub login-link --email EMAIL [--domain HOST] | kin hub claim-code [--domain HOST] | kin hub accounts | kin hub reset-password --email EMAIL | kin hub invite [--domain HOST] | kin hub node-token [--domain HOST] [--label NAME] | kin hub backup --output PATH.zip | kin hub restore --input PATH.zip --yes")
	}
	var email, domain, name, label, output, input string
	var printURL, yes bool
	cmds := map[string]struct {
		flags string
		run   func() error
	}{
		"init":           {"email,domain,name,print-url", func() error { return server.RunHubInit(email, name, domain, printURL) }},
		"login-link":     {"email,domain,print-url", func() error { return server.RunHubLoginLink(email, domain, printURL) }},
		"claim-code":     {"domain,print-url", func() error { return server.RunHubClaimCode(domain, printURL) }},
		"accounts":       {"", server.RunHubAccounts},
		"reset-password": {"email", func() error { return server.RunHubResetPassword(email) }},
		"invite":         {"domain", func() error { return server.RunHubInvite(domain) }},
		"node-token":     {"domain,label", func() error { return server.RunHubNodeToken(label, domain) }},
		"backup":         {"output", func() error { return server.RunHubBackup(output) }},
		"restore":        {"input,yes", func() error { return server.RunHubRestore(input, yes) }},
	}
	cmd, ok := cmds[args[0]]
	if !ok {
		return fmt.Errorf("unknown hub subcommand %q (want: init, login-link, claim-code, accounts, reset-password, invite, node-token, backup, restore)", args[0])
	}
	sflags := map[string]*string{"email": &email, "domain": &domain, "name": &name, "label": &label, "output": &output, "input": &input}
	bflags := map[string]*bool{"print-url": &printURL, "yes": &yes}
	if err := parseFlags("hub "+args[0], args[1:], func(fs *flag.FlagSet) {
		for _, f := range strings.Split(cmd.flags, ",") {
			if dst := sflags[f]; dst != nil {
				fs.StringVar(dst, f, "", f)
			} else if dst := bflags[f]; dst != nil {
				fs.BoolVar(dst, f, false, f)
			}
		}
	}); err != nil {
		return err
	}
	return cmd.run()
}

func runToken(args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("usage: kin token rotate")
	}
	if args[0] != "rotate" {
		return fmt.Errorf("unknown token subcommand %q (want: rotate)", args[0])
	}
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	tok, err := remote.RotateToken(stateDir)
	if err != nil {
		return err
	}
	fmt.Printf("token rotated: %s\nnew token: %s\nA running daemon re-reads the token file per request; old token is invalid immediately.\n", remote.TokenFile(stateDir), tok)
	return nil
}

func runNotify(args []string) error {
	if len(args) >= 1 && args[0] == "apns" {
		return runNotifyAPNs(args[1:])
	}
	if len(args) < 1 || args[0] != "test" {
		return fmt.Errorf("usage: kin notify test | kin notify apns [flags]")
	}
	return withStore(func(st *store.Store) error {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		client, err := apns.FromSettings(ctx, st)
		if err != nil {
			return fmt.Errorf("apns: %w (run `kin notify apns --key-file …`)", err)
		}
		sender := &notify.Sender{Store: st, Devices: st, APNs: client, SessionLive: st.AuthSessionLive}
		results := sender.Deliver(ctx, notify.Payload{
			Title: "Kin test", Body: "Notification test from kin",
			URL: sender.DeepLink(ctx, "/settings"), Kind: "test", ID: "test", Broadcast: true,
		})
		if len(results) == 0 {
			fmt.Println("no registered iPhone devices (enable notifications in the app's settings)")
			return fmt.Errorf("no devices registered")
		}
		anyOK := false
		for _, r := range results {
			if r.OK {
				anyOK = true
				fmt.Printf("%s %s: ok\n", r.Channel, r.Device)
			} else {
				fmt.Printf("%s %s: failed: %s\n", r.Channel, r.Device, r.Error)
			}
		}
		if !anyOK {
			return fmt.Errorf("all devices failed")
		}
		return nil
	})
}

func runNotifyAPNs(args []string) error {
	var keyFile, keyID, teamID, topic, env string
	var status, clear bool
	if err := parseFlags("notify apns", args, func(fs *flag.FlagSet) {
		fs.StringVar(&keyFile, "key-file", "", "path to the Apple .p8 signing key")
		fs.StringVar(&keyID, "key-id", "", "APNs key id (the file name suffix)")
		fs.StringVar(&teamID, "team-id", "", "Apple developer team id")
		fs.StringVar(&topic, "topic", "", "bundle id notifications are sent to")
		fs.StringVar(&env, "env", "production", "production or sandbox")
		fs.BoolVar(&status, "status", false, "print whether credentials are configured")
		fs.BoolVar(&clear, "clear", false, "remove the configured credentials")
	}); err != nil {
		return err
	}
	return withStore(func(st *store.Store) error {
		ctx := context.Background()
		if clear {
			if err := st.DeleteSettings(ctx, apns.KeyKeyID, apns.KeyTeamID, apns.KeyPrivateKey, apns.KeyTopic, apns.KeyEnvironment); err != nil {
				return err
			}
			fmt.Println("APNs credentials removed")
			return nil
		}
		if status {
			if t, e, ok := apns.Status(ctx, st); ok {
				fmt.Printf("APNs: configured for %s (%s)\n", t, e)
			} else {
				fmt.Println("APNs: not configured")
			}
			return nil
		}
		if keyFile == "" || keyID == "" || teamID == "" || topic == "" {
			return fmt.Errorf("usage: kin notify apns --key-file AuthKey.p8 --key-id KEYID --team-id TEAMID --topic BUNDLE_ID [--env production]")
		}
		if env != "production" && env != "sandbox" {
			return fmt.Errorf("--env must be production or sandbox")
		}
		raw, err := os.ReadFile(keyFile)
		if err != nil {
			return err
		}
		key, err := apns.ParsePrivateKey(raw)
		if err != nil {
			return err
		}
		if _, err := apns.New(apns.Config{KeyID: keyID, TeamID: teamID, Topic: topic, Environment: apns.Environment(env), PrivateKey: key}); err != nil {
			return err
		}
		for _, kv := range [][2]string{{apns.KeyKeyID, keyID}, {apns.KeyTeamID, teamID}, {apns.KeyPrivateKey, string(raw)}, {apns.KeyTopic, topic}, {apns.KeyEnvironment, env}} {
			if err := st.SetSetting(ctx, kv[0], kv[1]); err != nil {
				return err
			}
		}
		fmt.Printf("APNs configured for %s (%s)\n", topic, env)
		return nil
	})
}

func usage(code int) {
	fmt.Fprintf(os.Stderr, `kin — self-hosted agent console
Usage:
  kin serve [flags] | supervise | token rotate | notify test|apns | export --output PATH.zip
  kin approve-mcp | mcp | health | version | help
  kin hub init|login-link|claim-code|accounts|reset-password|invite|node-token|backup|restore
Serve flags: --port N (7777), --role standalone|hub, --domain HOST, --acme-email ADDR,
  --lan, --tailscale, --funnel, --relay URL, --ts-control-url URL, --hub URL, --token TOKEN,
  --root PATH (repeatable), --checkout-root PATH ("off" disables), --allow-yolo
Env: KIN_STATE_DIR (~/.kin), KIN_OIDC_{ISSUER,CLIENT_ID,CLIENT_SECRET,DISPLAY_NAME,REDIRECT_URL,BACKCHANNEL_ADDR}
`)
	os.Exit(code)
}
