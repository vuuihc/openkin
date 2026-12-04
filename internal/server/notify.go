package server

import (
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/task"
)

type busNotifier struct {
	bus     *task.Bus
	ownerOf func(string) string
}

func (b busNotifier) PublishNotify(ev notify.Event) {
	if b.bus == nil {
		return
	}
	msg := task.WSMessage{Kind: "notify", Data: ev}
	msg.OwnerUserID = ev.OwnerUserID
	if msg.OwnerUserID == "" && ev.TaskID != "" && b.ownerOf != nil {
		msg.OwnerUserID = b.ownerOf(ev.TaskID)
	}
	b.bus.Publish(msg)
}
