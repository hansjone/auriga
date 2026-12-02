package conn

import (
	"context"
	"fmt"
	"regexp"
	"time"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

// This callback is opt-in. Production must supply a node-owned destination and
// route the work to the fenced instance worker before advertising support.
type legacyArchiveHandler func(context.Context, *nodev1.LegacyWorkspaceArchiveIntent) (string, error)

type legacyArchivePeer struct{ node string }
type archiveResult struct {
	session context.Context
	receipt *nodev1.LegacyWorkspaceArchiveReceipt
}

var archiveUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
var archiveDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func (s *Session) acceptLegacyArchive(ctx context.Context, intent *nodev1.LegacyWorkspaceArchiveIntent) error {
	node, _ := ctx.Value(legacyArchivePeer{}).(string)
	b := intent.GetSource()
	if s.cfg.LegacyArchive == nil || s.cfg.AllowInsecure || !archiveUUID.MatchString(node) || intent.GetNodeId() != node || intent.GetSchemaVersion() != 1 || len(intent.ProtoReflect().GetUnknown()) != 0 || b == nil || len(b.ProtoReflect().GetUnknown()) != 0 || !archiveUUID.MatchString(intent.GetOperationId()) || !archiveUUID.MatchString(b.GetTenantId()) || !archiveUUID.MatchString(b.GetMemberId()) || !archiveUUID.MatchString(b.GetPlacementId()) || !archiveUUID.MatchString(b.GetPhysicalInstanceId()) || b.GetMode() != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED || b.GetEpoch() < 1 || b.GetRevision() < 1 || intent.GetStoppedGeneration() < 1 {
		return fmt.Errorf("legacy archive intent unavailable or invalid")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// One archive task per agent, with no waiting backlog from repeated delivery.
	select {
	case s.archiveSlot <- struct{}{}:
	default:
		return nil
	}
	frozen := proto.Clone(intent).(*nodev1.LegacyWorkspaceArchiveIntent)
	go func() {
		defer func() { <-s.archiveSlot }()
		work, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		digest, err := s.cfg.LegacyArchive(work, proto.Clone(frozen).(*nodev1.LegacyWorkspaceArchiveIntent))
		if err != nil || !archiveDigest.MatchString(digest) || work.Err() != nil {
			s.cfg.Logger.Warn("legacy workspace archive did not publish a verified result")
			return
		}
		result := archiveResult{ctx, &nodev1.LegacyWorkspaceArchiveReceipt{Intent: frozen, ArchiveDigest: digest}}
		select {
		case s.archiveResults <- result:
		case <-work.Done():
		}
	}()
	return nil
}
