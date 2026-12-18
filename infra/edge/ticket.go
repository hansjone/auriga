package main

import (
	"fmt"
	"sync"
	"time"
)

const maxOpenFlows = 8

var errTicketFlow = errString("ticket flow mismatch")

const ticketSweepEvery = 64 // purge expired entries every N mutations

// InstanceTarget is server-selected, never a browser-provided return URL.
type InstanceTarget struct {
	Origin string
	Mount  string
}

// Ticket binds a one-time open grant to a portal session and instance.
type Ticket struct {
	cloud            *cloudAccess
	FlowID           string   // non-authorizing, independently random per open
	EvictedFlows     []string // cookie cleanup for this issuance only
	issuedOrder      uint64
	Token            string
	SessionID        string
	SessionKey       string
	AccountID        string
	TenantID         string
	InstanceID       string
	NonceHash        string
	SessionExpiresAt time.Time
	ExpiresAt        time.Time
	Used             bool
	Target           InstanceTarget
}

// InstBinding is the server-side value behind __Host-auriga_inst.
type InstBinding struct {
	cloud     *cloudAccess
	Token     string
	SessionID string
	// SessionKey is the session-store key (hash of the portal cookie); the
	// NATS store can only look sessions up by it, not by SessionID.
	SessionKey string
	AccountID  string
	TenantID   string
	InstanceID string
	CookieRaw  string // opaque cookie value
	ExpiresAt  time.Time
	Target     InstanceTarget
}

// TicketStore issues one-time tickets and instance cookie bindings.
type TicketStore interface {
	Issue(sessionID, sessionKey, accountID, tenantID, instanceID, nonceHash string, ttl time.Duration, sessionExpiresAt time.Time, target ...InstanceTarget) (*Ticket, error)
	Redeem(token, flow string) (*Ticket, error)
	BindInstance(sessionID, sessionKey, accountID, tenantID, instanceID string, expiresAt time.Time, target ...InstanceTarget) (*InstBinding, error)
	LookupInstance(cookieRaw string) (*InstBinding, error)
}

type MemoryTicketStore struct {
	mu        sync.Mutex
	tickets   map[string]*Ticket
	bindings  map[string]*InstBinding
	now       func() time.Time
	ops       int
	flowOrder uint64
}

func NewMemoryTicketStore() *MemoryTicketStore {
	return &MemoryTicketStore{
		tickets:  map[string]*Ticket{},
		bindings: map[string]*InstBinding{},
		now:      time.Now,
	}
}

func (m *MemoryTicketStore) Issue(sessionID, sessionKey, accountID, tenantID, instanceID, nonceHash string, ttl time.Duration, sessionExpiresAt time.Time, target ...InstanceTarget) (*Ticket, error) {
	return m.issue(nil, sessionID, sessionKey, accountID, tenantID, instanceID, nonceHash, ttl, sessionExpiresAt, target...)
}

func (m *MemoryTicketStore) issue(cloud *cloudAccess, sessionID, sessionKey, accountID, tenantID, instanceID, nonceHash string, ttl time.Duration, sessionExpiresAt time.Time, target ...InstanceTarget) (*Ticket, error) {
	tok, err := randomID(24)
	if err != nil {
		return nil, err
	}
	flow, err := randomID(12)
	if err != nil {
		return nil, err
	}
	t := &Ticket{
		cloud:            cloud,
		FlowID:           flow,
		Token:            tok,
		SessionID:        sessionID,
		SessionKey:       sessionKey,
		AccountID:        accountID,
		TenantID:         tenantID,
		InstanceID:       instanceID,
		NonceHash:        nonceHash,
		SessionExpiresAt: sessionExpiresAt,
		ExpiresAt:        m.now().UTC().Add(ttl),
	}
	if len(target) == 1 {
		t.Target = target[0]
	}
	m.mu.Lock()
	m.flowOrder++
	t.issuedOrder = m.flowOrder
	// Serialize issuance and eviction so concurrent opens have one stable order.
	now := m.now().UTC()
	for {
		count := 0
		var oldest *Ticket
		for key, pending := range m.tickets {
			if !now.Before(pending.ExpiresAt) {
				delete(m.tickets, key)
				continue
			}
			if pending.SessionKey == sessionKey && pending.SessionID == sessionID && pending.InstanceID == instanceID {
				count++
				if oldest == nil || pending.issuedOrder < oldest.issuedOrder {
					oldest = pending
				}
			}
		}
		if count < maxOpenFlows {
			break
		}
		t.EvictedFlows = append(t.EvictedFlows, oldest.FlowID)
		delete(m.tickets, oldest.Token)
	}
	m.tickets[tok] = t
	m.maybeSweepLocked()
	m.mu.Unlock()
	cp := *t
	return &cp, nil
}

func (m *MemoryTicketStore) Redeem(token, flow string) (*Ticket, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.maybeSweepLocked()
	t, ok := m.tickets[token]
	if !ok || t == nil {
		return nil, fmt.Errorf("ticket not found")
	}
	if t.FlowID != flow {
		return nil, errTicketFlow
	}
	if t.Used {
		return nil, fmt.Errorf("ticket already used")
	}
	if !m.now().UTC().Before(t.ExpiresAt) {
		delete(m.tickets, token)
		return nil, fmt.Errorf("ticket expired")
	}
	t.Used = true
	delete(m.tickets, token) // one-time: drop after use
	cp := *t
	return &cp, nil
}

func (m *MemoryTicketStore) BindInstance(sessionID, sessionKey, accountID, tenantID, instanceID string, expiresAt time.Time, target ...InstanceTarget) (*InstBinding, error) {
	return m.bind(nil, sessionID, sessionKey, accountID, tenantID, instanceID, expiresAt, target...)
}

func (m *MemoryTicketStore) bind(cloud *cloudAccess, sessionID, sessionKey, accountID, tenantID, instanceID string, expiresAt time.Time, target ...InstanceTarget) (*InstBinding, error) {
	raw, err := randomID(24)
	if err != nil {
		return nil, err
	}
	if expiresAt.IsZero() {
		expiresAt = m.now().UTC().Add(12 * time.Hour)
	}
	b := &InstBinding{
		cloud:      cloud,
		Token:      raw,
		SessionID:  sessionID,
		SessionKey: sessionKey,
		AccountID:  accountID,
		TenantID:   tenantID,
		InstanceID: instanceID,
		CookieRaw:  raw,
		ExpiresAt:  expiresAt.UTC(),
	}
	if len(target) == 1 {
		b.Target = target[0]
	}
	m.mu.Lock()
	if cloud != nil && cloud.audience == "portal" {
		// Only a successful explicit exchange can change the session owning
		// this profile. Keep tabs of that session and all other profiles.
		for key, old := range m.bindings {
			if old.InstanceID == instanceID && old.SessionID != sessionID {
				delete(m.bindings, key)
			}
		}
		for key, pending := range m.tickets {
			if pending.InstanceID == instanceID && pending.SessionID != sessionID {
				delete(m.tickets, key)
			}
		}
	}
	m.bindings[raw] = b
	m.maybeSweepLocked()
	m.mu.Unlock()
	cp := *b
	return &cp, nil
}

// The lease is admitted before the browser cookie is minted and may serve
// multiple tabs. A background market request still requires a completed
// exchange for this exact session, profile and revision.
func (m *MemoryTicketStore) hasCloudSession(b *InstBinding) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now().UTC()
	for _, issued := range m.bindings {
		if issued.InstanceID == b.InstanceID && issued.SessionID == b.SessionID && issued.SessionKey == b.SessionKey &&
			issued.AccountID == b.AccountID && issued.TenantID == b.TenantID && issued.cloud != nil && issued.cloud.audience == "portal" &&
			issued.cloud.revision == b.cloud.revision && now.Before(issued.ExpiresAt) {
			return true
		}
	}
	return false
}

func (m *MemoryTicketStore) LookupInstance(cookieRaw string) (*InstBinding, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.maybeSweepLocked()
	b, ok := m.bindings[cookieRaw]
	if !ok || b == nil {
		return nil, fmt.Errorf("instance cookie not found")
	}
	if !b.ExpiresAt.IsZero() && !m.now().UTC().Before(b.ExpiresAt) {
		delete(m.bindings, cookieRaw)
		return nil, fmt.Errorf("instance cookie expired")
	}
	cp := *b
	return &cp, nil
}

func (m *MemoryTicketStore) maybeSweepLocked() {
	m.ops++
	if m.ops%ticketSweepEvery != 0 {
		return
	}
	now := m.now().UTC()
	for k, t := range m.tickets {
		if t == nil || t.Used || !now.Before(t.ExpiresAt) {
			delete(m.tickets, k)
		}
	}
	for k, b := range m.bindings {
		if b == nil || (!b.ExpiresAt.IsZero() && !now.Before(b.ExpiresAt)) {
			delete(m.bindings, k)
		}
	}
}
