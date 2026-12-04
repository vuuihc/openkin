package node

import (
	"context"
	"fmt"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

// FrameRouter hands one frame from a machine to whichever table asked for it.
type FrameRouter func(ctx context.Context, sender Sender, frame worker.Frame) error

// RouteFrame builds the router for frames that arrive on a Node connection.
func RouteFrame(turns *Turns, approvals *Approvals, queries *Queries) FrameRouter {
	return func(ctx context.Context, sender Sender, frame worker.Frame) error {
		switch frame.Kind {
		case "approval.request":
			if approvals == nil {
				return fmt.Errorf("this hub has no approvals to handle %q", frame.Kind)
			}
			return approvals.Route(ctx, sender, frame)
		case "query.result":
			if queries == nil {
				return fmt.Errorf("this hub asked no questions, so %q is not an answer", frame.Kind)
			}
			return queries.Route(ctx, sender, frame)
		default:
			if turns == nil {
				return fmt.Errorf("this hub runs no turns, so %q is not about one", frame.Kind)
			}
			return turns.RouteFrame(ctx, sender, frame)
		}
	}
}
