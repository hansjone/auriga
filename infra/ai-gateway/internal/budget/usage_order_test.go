package budget

import (
	"encoding/base64"
	"fmt"
	"testing"

	"github.com/hansjone/auriga/infra/ai-gateway/internal/testpg"
	"github.com/jackc/pgx/v5"
)

// Administrators read usage to see recent calls: pages run newest first and the
// cursor continues strictly older without gaps or duplicates.
func TestListUsageNewestFirst(t *testing.T) {
	s := testpg.Open(t)
	l := ledger(t, s, nil)
	snap := snapshot(t)
	want := []string{}
	for i := range 5 {
		r := admit(t, l, snap, fmt.Sprintf("order-%d", i))
		finish(t, l, dispatch(t, l, r), snap, 1, 1)
		want = append([]string{r.Admission.RequestId}, want...)
	}
	got := []string{}
	cursor := ""
	for range 4 {
		page, err := l.ListUsage(t.Context(), snap.Admission.TenantId, snap.Admission.AccountId, 2, cursor)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range page.Items {
			got = append(got, row.RequestId)
		}
		if page.NextCursor == nil {
			break
		}
		cursor = *page.NextCursor
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("usage order: got %v want %v", got, want)
	}
}

func TestTenantUsageRejectsInvalidScope(t *testing.T) {
	tenant, owner, request := id(t), id(t), id(t)
	l := &Ledger{}
	for _, raw := range []string{
		tenant + "|" + owner + "|2026-01-01T00:00:00Z|" + request,
		"tenant-usage|" + id(t) + "|2026-01-01T00:00:00Z|" + request + "|" + owner,
		"tenant-usage|" + tenant + "|invalid|" + request + "|" + owner,
		"tenant-usage|" + tenant + "|2026-01-01T00:00:00Z|" + request + "|bad",
	} {
		_, err := l.ListTenantUsage(t.Context(), tenant, 50, base64.RawURLEncoding.EncodeToString([]byte(raw)))
		wantCode(t, err, "common.validation_failed")
	}
}

func TestPostgresTenantUsageTies(t *testing.T) {
	db := testpg.Open(t)
	l := ledger(t, db, nil)
	s := snapshot(t)
	tenant, owner, another := s.Admission.TenantId, s.Admission.AccountId, id(t)
	finish(t, l, dispatch(t, l, admit(t, l, s, "tie")), s, 1, 1)
	// A second subject may legally have the same request ID and timestamp.
	err := db.Transaction(t.Context(), tenant, func(tx pgx.Tx) error {
		for _, query := range []string{
			"INSERT INTO ai.budget_subject(tenant_id,subject) VALUES ($1,$2)",
			`INSERT INTO ai.budget_request(tenant_id,subject,request_id,method,path,fingerprint,admission,price,state,created_at)
			 SELECT tenant_id,$2,request_id,method,path,fingerprint,admission,price,state,created_at FROM ai.budget_request WHERE tenant_id=$1`,
			`INSERT INTO ai.budget_usage(tenant_id,subject,request_id,document,recorded_at)
			 SELECT tenant_id,$2::uuid,request_id,document || jsonb_build_object('accountId',$2::uuid,'inputTokens',null,'outputTokens',null,'costMicros',null,'usageQuality','unknown'),recorded_at FROM ai.budget_usage WHERE tenant_id=$1`,
		} {
			if _, e := tx.Exec(t.Context(), query, tenant, another); e != nil {
				return e
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	first, err := l.ListTenantUsage(t.Context(), tenant, 1, "")
	if err != nil || len(first.Items) != 1 || first.Items[0].AccountId != max(owner, another) || first.NextCursor == nil {
		t.Fatalf("first: %+v %v", first, err)
	}
	second, err := l.ListTenantUsage(t.Context(), tenant, 1, *first.NextCursor)
	if err != nil || len(second.Items) != 1 || second.Items[0].AccountId != min(owner, another) || second.NextCursor != nil {
		t.Fatalf("second: %+v %v", second, err)
	}
	for _, row := range append(first.Items, second.Items...) {
		if row.AccountId == another && (row.InputTokens.Get() != nil || row.OutputTokens.Get() != nil || row.CostMicros.Get() != nil) {
			t.Fatal("missing measurements converted to zero")
		}
	}
	_, err = l.ListUsage(t.Context(), tenant, owner, 1, *first.NextCursor)
	wantCode(t, err, "common.validation_failed")
}
