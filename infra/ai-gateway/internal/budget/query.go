package budget

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"github.com/hansjone/auriga/infra/ai-gateway/internal/identifiers"
	api "github.com/hansjone/auriga/infra/gen/aiapi"
	ai "github.com/hansjone/auriga/infra/gen/auriga/ai/v1"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/proto"
)

// GetReservation lets a trusted supervisor inspect durable state after restart
// or an ambiguous commit. Reading dispatching never grants permission to submit.
func (l *Ledger) GetReservation(ctx context.Context, ref Ref) (*Reservation, error) {
	if !validRef(ref) {
		return nil, failure("common.validation_failed")
	}
	r := &Reservation{Admission: new(ai.BudgetAdmission)}
	err := l.store.Transaction(ctx, ref.TenantID, func(tx pgx.Tx) error {
		var raw []byte
		err := tx.QueryRow(ctx, `SELECT admission,state,revision FROM ai.budget_request WHERE tenant_id=$1 AND subject=$2 AND request_id=$3`, ref.TenantID, ref.AccountID, ref.RequestID).Scan(&raw, &r.State, &r.Revision)
		if err == pgx.ErrNoRows {
			return failure("common.not_found")
		}
		if err != nil {
			return err
		}
		return proto.Unmarshal(raw, r.Admission)
	})
	if err != nil {
		return nil, err
	}
	return r, nil
}

// ListUsage is an owner-scoped read port. Its caller must independently enforce
// usage permission and derive tenant/owner from verified identity, never params.
// Records are returned newest first; the cursor is a stable (recorded_at,request_id)
// key bound to tenant and owner, and the next page continues strictly older.
func (l *Ledger) ListUsage(ctx context.Context, tenant, owner string, limit int, cursor string) (*api.RelayUsagePage, error) {
	if !identifiers.ValidUUID(tenant) || !identifiers.ValidUUID(owner) || limit < 1 || limit > 200 || len(cursor) > 512 {
		return nil, failure("common.validation_failed")
	}
	var start time.Time
	id := ""
	if cursor != "" {
		raw, err := base64.RawURLEncoding.DecodeString(cursor)
		parts := strings.Split(string(raw), "|")
		if err != nil || len(parts) != 4 || parts[0] != tenant || parts[1] != owner || !identifiers.ValidUUID(parts[3]) {
			return nil, failure("common.validation_failed")
		}
		start, err = time.Parse(time.RFC3339Nano, parts[2])
		if err != nil {
			return nil, failure("common.validation_failed")
		}
		id = parts[3]
	}
	page := &api.RelayUsagePage{Items: []api.Usage{}}
	err := l.store.Transaction(ctx, tenant, func(tx pgx.Tx) error {
		// The count and page share a snapshot and the same tenant/owner predicate.
		// Keep the cursor out of the count, even when no rows remain on this page.
		query := `WITH matched AS NOT MATERIALIZED (
			SELECT document,recorded_at,request_id FROM ai.budget_usage WHERE tenant_id=$1 AND subject=$2
		), page AS (SELECT * FROM matched`
		args := []any{tenant, owner, limit + 1}
		if id != "" {
			query += " WHERE (recorded_at,request_id)<($4,$5::uuid)"
			args = append(args, start, id)
		}
		query += ` ORDER BY recorded_at DESC,request_id DESC LIMIT $3)
			SELECT document,recorded_at,request_id::text,n
			FROM (SELECT count(*) AS n FROM matched) counts LEFT JOIN page ON true
			ORDER BY recorded_at DESC,request_id DESC`
		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		var last string
		for rows.Next() {
			var raw []byte
			var at *time.Time
			var request *string
			if err = rows.Scan(&raw, &at, &request, &page.Total); err != nil {
				return err
			}
			if request == nil {
				continue
			}
			if len(page.Items) == limit {
				page.NextCursor = &last
				break
			}
			var usage api.Usage
			if err = json.Unmarshal(raw, &usage); err != nil {
				return err
			}
			page.Items = append(page.Items, usage)
			last = base64.RawURLEncoding.EncodeToString([]byte(tenant + "|" + owner + "|" + at.UTC().Format(time.RFC3339Nano) + "|" + *request))
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return page, nil
}
