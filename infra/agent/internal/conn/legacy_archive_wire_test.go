package conn

import (
	"context"
	"strings"
	"testing"
	"time"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/proto"
)

func TestLegacyArchiveHandlerRequiresAuthenticatedOriginalNode(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const other = "22222222-2222-4222-8222-222222222222"
	intent := &nodev1.LegacyWorkspaceArchiveIntent{SchemaVersion: 1, OperationId: other, NodeId: id, Source: &nodev1.SharedDshBinding{TenantId: id, MemberId: id, PlacementId: id, PhysicalInstanceId: id, Mode: nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED, Epoch: 1, Revision: 1}, StoppedGeneration: 9}
	frame := &nodev1.SessionResponse{Body: &nodev1.SessionResponse_LegacyWorkspaceArchiveIntent{LegacyWorkspaceArchiveIntent: intent}}
	ctx, cancel := context.WithTimeout(context.WithValue(t.Context(), legacyArchivePeer{}, id), time.Second)
	defer cancel()
	if err := New(Config{}).handleControl(ctx, frame); err == nil {
		t.Fatal("accepted without opt-in")
	}
	calls := make(chan struct{}, 2)
	digest := "sha256:" + strings.Repeat("a", 64)
	handler := func(_ context.Context, copy *nodev1.LegacyWorkspaceArchiveIntent) (string, error) {
		calls <- struct{}{}
		copy.NodeId = other
		return digest, nil
	}
	s := New(Config{LegacyArchive: handler})
	if err := s.handleControl(t.Context(), frame); err == nil {
		t.Fatal("accepted outside authenticated stream")
	}
	if err := s.handleControl(context.WithValue(t.Context(), legacyArchivePeer{}, other), frame); err == nil {
		t.Fatal("accepted another node")
	}
	if err := New(Config{LegacyArchive: handler, AllowInsecure: true}).handleControl(ctx, frame); err == nil {
		t.Fatal("accepted insecure control stream")
	}
	if err := s.handleControl(ctx, frame); err != nil {
		t.Fatal(err)
	}
	select {
	case result := <-s.archiveResults:
		if result.session != ctx || !proto.Equal(result.receipt.GetIntent(), intent) || result.receipt.GetArchiveDigest() != digest {
			t.Fatal(result.receipt)
		}
	case <-ctx.Done():
		t.Fatal("missing verified archive evidence")
	}
	if len(calls) != 1 {
		t.Fatal("rejected inputs reached archive worker")
	}
}

func TestLegacyArchiveWireKeepsCopySeparateFromReset(t *testing.T) {
	intent := &nodev1.LegacyWorkspaceArchiveIntent{SchemaVersion: 1, OperationId: "operation", NodeId: "original-node", Source: &nodev1.SharedDshBinding{PhysicalInstanceId: "legacy", Epoch: 1}, StoppedGeneration: 9}
	request := &nodev1.SessionResponse{Body: &nodev1.SessionResponse_LegacyWorkspaceArchiveIntent{LegacyWorkspaceArchiveIntent: intent}}
	result := &nodev1.SessionRequest{Body: &nodev1.SessionRequest_LegacyWorkspaceArchiveReceipt{LegacyWorkspaceArchiveReceipt: &nodev1.LegacyWorkspaceArchiveReceipt{Intent: intent, ArchiveDigest: "sha256:fixture"}}}
	for _, tc := range []struct{ original, decoded proto.Message }{
		{request, &nodev1.SessionResponse{}}, {result, &nodev1.SessionRequest{}},
	} {
		wire, err := proto.Marshal(tc.original)
		if err != nil {
			t.Fatal(err)
		}
		if err := proto.Unmarshal(wire, tc.decoded); err != nil || !proto.Equal(tc.original, tc.decoded) {
			t.Fatal(tc.decoded, err)
		}
	}
	if request.GetSharedDshRuntimeIntent() != nil || result.GetSharedDshRuntimeReceipt() != nil {
		t.Fatal("copy evidence confused with shared runtime operation")
	}
}
