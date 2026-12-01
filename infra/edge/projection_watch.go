package main

import (
	"context"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

// One metadata-only ordered KV subscription per Edge process. A tombstone ends
// streams admitted on earlier revisions even if a recovery put has already arrived.
type projectionWatch struct {
	streams map[string]map[*projectionStream]struct{}
}
type projectionStream struct {
	revision uint64
	cancel   context.CancelFunc
}
type sessionProjection struct {
	store    *NATSSessionStore
	watch    *projectionWatch
	key      string
	revision uint64
}

func (h *SessionConnHub) attachSession(parent context.Context, session *Session, deadline time.Time) (context.Context, context.CancelFunc, error) {
	ctx, cancel := h.Attach(parent, session.SessionID, deadline)
	p := session.projection
	if p == nil {
		return ctx, cancel, nil
	}
	n := p.store
	n.mu.Lock()
	if p.watch == nil || n.projectionWatch != p.watch {
		n.mu.Unlock()
		cancel()
		return nil, nil, errIAMUnavailable
	}
	if p.watch.streams[p.key] == nil {
		p.watch.streams[p.key] = make(map[*projectionStream]struct{})
	}
	stream := &projectionStream{p.revision, cancel}
	p.watch.streams[p.key][stream] = struct{}{}
	n.mu.Unlock()
	return ctx, func() {
		n.mu.Lock()
		streams := p.watch.streams[p.key]
		delete(streams, stream)
		if len(streams) == 0 {
			delete(p.watch.streams, p.key)
		}
		n.mu.Unlock()
		cancel()
	}, nil
}

func (n *NATSSessionStore) cancelOlderProjections(w *projectionWatch, key string, revision uint64) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for stream := range w.streams[key] {
		if stream.revision < revision {
			stream.cancel()
		}
	}
}

func (n *NATSSessionStore) consumeProjections(ctx context.Context, states <-chan nats.Status, watcher jetstream.KeyWatcher, last uint64) {
	w := &projectionWatch{streams: make(map[string]map[*projectionStream]struct{})}
	n.mu.Lock()
	n.projectionWatch = w
	n.mu.Unlock()
	defer func() {
		n.mu.Lock()
		n.projectionWatch = nil
		for _, streams := range w.streams {
			for stream := range streams {
				stream.cancel()
			}
		}
		n.mu.Unlock()
		_ = watcher.Stop()
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case <-states:
			return
		case entry, ok := <-watcher.Updates():
			if !ok {
				return
			}
			if entry == nil {
				continue
			}
			revision := entry.Revision()
			if revision > last+1 {
				// A history-one bucket may have compacted a delete during delivery lag.
				// Streams attached at or beyond the missing range are already fenced.
				n.mu.Lock()
				for _, streams := range w.streams {
					for stream := range streams {
						if stream.revision < revision-1 {
							stream.cancel()
						}
					}
				}
				n.mu.Unlock()
			}
			if entry.Operation() == jetstream.KeyValueDelete || entry.Operation() == jetstream.KeyValuePurge {
				n.cancelOlderProjections(w, entry.Key(), revision)
			}
			if revision > last {
				last = revision
			}
		}
	}
}

func (n *NATSSessionStore) watchProjections(ctx context.Context, js jetstream.JetStream) {
	states := n.nc.StatusChanged(nats.RECONNECTING, nats.CLOSED)
	defer n.nc.RemoveStatusListener(states)
	for ctx.Err() == nil {
		stream, err := js.Stream(ctx, "KV_"+sessionsKVBucket)
		if err == nil {
			last := stream.CachedInfo().State.LastSeq
			var watcher jetstream.KeyWatcher
			watcher, err = n.kv.WatchAll(ctx, jetstream.ResumeFromRevision(last+1), jetstream.MetaOnly())
			if err == nil {
				n.consumeProjections(ctx, states, watcher, last)
			}
		}
		if err != nil && ctx.Err() == nil {
			n.log.Warn("session projection watch unavailable; retrying")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}
