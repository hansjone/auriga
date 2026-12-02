package conn

import (
	"context"
	"fmt"
	"time"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

type emptyRecoveryResult struct {
	session context.Context
	receipt *nodev1.EmptySharedPoolRecoveryReceipt
}

func (s *Session) acceptEmptyPoolRecovery(ctx context.Context, intent *nodev1.EmptySharedPoolRecoveryIntent) error {
	node, _ := ctx.Value(legacyArchivePeer{}).(string)
	if s.cfg.AllowInsecure || !s.cfg.SharedRuntime.SupportsEmptyRecovery() || !archiveUUID.MatchString(node) || intent.GetNodeId() != node {
		return fmt.Errorf("empty shared pool recovery unavailable or wrong node")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case s.recoverySlot <- struct{}{}:
	default:
		return nil
	}
	frozen := proto.Clone(intent).(*nodev1.EmptySharedPoolRecoveryIntent)
	go func() {
		defer func() { <-s.recoverySlot }()
		work, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if err := s.cfg.SharedRuntime.ApplyEmptyRecovery(work, frozen); err != nil || work.Err() != nil {
			s.cfg.Logger.Warn("empty shared pool recovery not confirmed", "request", frozen.GetRequestId(), "error", err)
			return
		}
		select {
		case s.recoveryResults <- emptyRecoveryResult{ctx, &nodev1.EmptySharedPoolRecoveryReceipt{Intent: frozen}}:
		case <-work.Done():
		}
	}()
	return nil
}
