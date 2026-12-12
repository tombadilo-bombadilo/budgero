package handler

import (
	"errors"
	"sync"

	"context"
	"fmt"
	"strings"
	"time"

	"budgero-server/internal/adapter/driven/lemonsqueezy"
	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/repository"

	clerk "github.com/clerk/clerk-sdk-go/v2"
	clerkuser "github.com/clerk/clerk-sdk-go/v2/user"
	"github.com/rs/zerolog/log"
)

// ClerkSyncResult captures the outcome of syncing users from Clerk to local DB.
type ClerkSyncResult struct {
	Synced   int `json:"synced"`
	Created  int `json:"created"`
	Migrated int `json:"migrated"`
	Updated  int `json:"updated"`
	Deleted  int `json:"deleted"`
}

// LemonSqueezySyncResult captures the outcome of syncing subscription state
// (users of every provider, despite the name).
type LemonSqueezySyncResult struct {
	Checked int `json:"checked"`
	Updated int `json:"updated"`
	Failed  int `json:"failed"`
}

func (h *Handlers) syncClerkUsers(ctx context.Context) (ClerkSyncResult, error) {
	var res ClerkSyncResult

	if h.cfg.Auth.ClerkSecretKey == "" {
		return res, fmt.Errorf("CLERK_SECRET_KEY not configured")
	}
	clerk.SetKey(h.cfg.Auth.ClerkSecretKey)

	page := int64(0)
	limit := int64(100)
	clerkIDs := make(map[string]struct{})

	for {
		params := &clerkuser.ListParams{}
		params.Limit = clerk.Int64(limit)
		params.Offset = clerk.Int64(page * limit)
		list, err := clerkuser.List(ctx, params)
		if err != nil {
			return res, fmt.Errorf("failed to list clerk users: %w", err)
		}
		if len(list.Users) == 0 {
			break
		}
		for _, cu := range list.Users {
			res.Synced++
			clerkIDs[cu.ID] = struct{}{}
			email := extractClerkEmail(cu)
			name := extractClerkName(cu)

			// Try by ID
			if existing, err := h.services.User.GetByID(ctx, cu.ID); err == nil && existing != nil {
				if strings.TrimSpace(existing.Email) != strings.TrimSpace(email) || strings.TrimSpace(existing.Name) != strings.TrimSpace(name) {
					if uerr := h.services.User.Update(ctx, cu.ID, name, email); uerr == nil {
						res.Updated++
					}
				}
				continue
			}
			// Try by email and migrate
			if byEmail, err := h.services.User.GetByEmail(ctx, email); err == nil && byEmail != nil {
				if byEmail.ID != cu.ID {
					if merr := h.services.Admin.MigrateUserID(ctx, byEmail.ID, cu.ID, name, email); merr == nil {
						res.Migrated++
						continue
					}
				}
			}
			// Create
			if _, cerr := h.services.User.Create(ctx, cu.ID, name, email); cerr == nil {
				res.Created++
			}
		}
		page++
	}

	// Purge local users that no longer exist in Clerk (orphan cleanup): their
	// data, mutation log and activity go with them. Only user_ prefixed IDs are
	// Clerk-managed; self-host or manual accounts are skipped.
	localUsers, err := h.services.Admin.ListUsers(ctx)
	switch {
	case err != nil:
		log.Warn().Err(err).Msg("Failed to list local users for orphan cleanup; skipping")
	case len(clerkIDs) == 0 && hasClerkManagedUser(localUsers):
		// An empty listing while we hold Clerk users means Clerk misbehaved,
		// not that everyone left. Purging here would be irreversible.
		log.Warn().Msg("Clerk returned no users; skipping orphan cleanup")
	default:
		for i := range localUsers {
			id := localUsers[i].ID
			if !strings.HasPrefix(id, "user_") {
				continue
			}
			if _, exists := clerkIDs[id]; exists {
				continue
			}
			// Confirm the deletion with Clerk directly before purging.
			if _, gerr := clerkuser.Get(ctx, id); !isClerkNotFound(gerr) {
				if gerr != nil {
					log.Warn().Err(gerr).Str("user_id", id).Msg("Could not confirm orphaned Clerk user; skipping")
				}
				continue
			}
			// Cancel first: the purge drops the subscription ID, and the user
			// would stay charged. On failure keep the user; the next run retries.
			if cerr := h.cancelForDeletedUser(ctx, id); cerr != nil {
				log.Error().Err(cerr).Str("user_id", id).Msg("Could not cancel the subscription of a deleted Clerk user; purge postponed")
				continue
			}
			if _, perr := h.purgeUser(ctx, id); perr != nil {
				log.Warn().Err(perr).Str("user_id", id).Msg("Failed to purge orphaned Clerk user")
				continue
			}
			res.Deleted++
			log.Warn().Str("user_id", id).Msg("Purged user deleted in Clerk")
		}
	}

	// Clear any dangling primary_space_id references left after orphan deletion.
	if err := h.services.User.RepairDanglingPrimarySpaceIDs(ctx); err != nil {
		log.Warn().Err(err).Msg("Failed to clear dangling primary_space_id references")
	}

	return res, nil
}

func (h *Handlers) cancelForDeletedUser(ctx context.Context, userID string) error {
	if h.subscriptionSvc == nil {
		return nil
	}
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return err
	}
	return h.subscriptionSvc.CancelForDeletedUser(ctx, user)
}

func (h *Handlers) syncLemonSqueezySubscriptions(ctx context.Context) (LemonSqueezySyncResult, error) {
	var res LemonSqueezySyncResult

	if !h.subscriptionSvc.IsEnabled() {
		return res, fmt.Errorf("subscriptions not configured")
	}

	ls := h.subscriptionSvc.Client()
	if !ls.Configured() {
		return res, lemonsqueezy.ErrNotConfigured
	}
	users, err := h.services.Admin.ListUsersWithSubscription(ctx)
	if err != nil {
		return res, fmt.Errorf("failed to query users: %w", err)
	}

	for _, u := range users {
		res.Checked++

		if movedOffLemonSqueezy(u.PaymentProvider) {
			if err := h.subscriptionSvc.SyncManagedUser(ctx, u.ID, u.PaymentProvider, u.SubscriptionID); err != nil {
				log.Warn().Err(err).Str("user_id", u.ID).Str("provider", u.PaymentProvider).Msg("Subscription sync failed")
				res.Failed++
				continue
			}
			res.Updated++
			continue
		}

		sd, err := ls.GetSubscription(u.SubscriptionID)
		if err != nil {
			res.Failed++
			continue
		}

		info := domain.SubscriptionInfo{
			Status:         lemonsqueezy.MapLemonSqueezyStatus(sd.Status),
			SubscriptionID: sd.ID,
			VariantID:      sd.VariantID,
		}

		info.EndsAt = parseRFC3339Time(sd.EndsAt)
		info.TrialEndsAt = parseRFC3339Time(sd.TrialEndsAt)
		info.CurrentPeriodEnd = parseRFC3339Time(sd.RenewsAt)

		if err := h.services.Entitlement.UpdateFromProvider(ctx, u.ID, info); err != nil {
			res.Failed++
			continue
		}
		res.Updated++
	}

	return res, nil
}

// providerSyncState is what the status endpoint reports about the hourly
// Clerk / Lemon Squeezy sync loop.
type providerSyncState struct {
	mu          sync.Mutex
	started     time.Time
	lastFinish  time.Time
	lastOK      bool
	lastSuccess time.Time
}

func (s *providerSyncState) start(at time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.started = at
}

func (s *providerSyncState) finish(at time.Time, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastFinish = at
	s.lastOK = ok
	if ok {
		s.lastSuccess = at
	}
}

func (s *providerSyncState) snapshot() (started, lastFinish, lastSuccess time.Time, lastOK bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.started, s.lastFinish, s.lastSuccess, s.lastOK
}

// StartProviderSyncLoop starts a background reconciliation loop for external providers.
// It is intended for SaaS deployments and keeps provider data fresh without blocking request paths.
func (h *Handlers) StartProviderSyncLoop(ctx context.Context, interval time.Duration) {
	if h.selfHostMode {
		return
	}
	if interval <= 0 {
		interval = time.Hour
	}

	log.Info().Dur("interval", interval).Msg("Starting background provider sync loop")
	h.providerSync.start(time.Now())
	h.startBillingLedgerLoop(ctx, time.Minute, interval)

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				log.Info().Msg("Stopping background provider sync loop")
				return
			case <-ticker.C:
				cycleStart := time.Now()
				cycleCtx, cancel := context.WithTimeout(ctx, 30*time.Minute)

				clerkRes, clerkErr := h.syncClerkUsers(cycleCtx)
				if clerkErr != nil {
					log.Warn().Err(clerkErr).Msg("Background Clerk sync failed")
				} else {
					log.Info().
						Int("synced", clerkRes.Synced).
						Int("created", clerkRes.Created).
						Int("migrated", clerkRes.Migrated).
						Int("updated", clerkRes.Updated).
						Int("deleted", clerkRes.Deleted).
						Msg("Background Clerk sync completed")
				}

				lsRes, lsErr := h.syncLemonSqueezySubscriptions(cycleCtx)
				if errors.Is(lsErr, lemonsqueezy.ErrNotConfigured) {
					log.Debug().Msg("Background LemonSqueezy sync skipped: not configured")
					lsErr = nil
				}
				if lsErr != nil {
					log.Warn().Err(lsErr).Msg("Background LemonSqueezy sync failed")
				} else if h.subscriptionSvc.Client().Configured() {
					log.Info().
						Int("checked", lsRes.Checked).
						Int("updated", lsRes.Updated).
						Int("failed", lsRes.Failed).
						Msg("Background LemonSqueezy sync completed")
				}

				cancel()
				h.providerSync.finish(time.Now(), clerkErr == nil && lsErr == nil)

				log.Info().
					Dur("duration", time.Since(cycleStart)).
					Msg("Background provider sync cycle finished")
			}
		}
	}()
}

func hasClerkManagedUser(users []repository.AdminUser) bool {
	for i := range users {
		if strings.HasPrefix(users[i].ID, "user_") {
			return true
		}
	}
	return false
}

// startBillingLedgerLoop pulls the providers' payment history into the
// billing ledger shortly after start, then every interval.
func (h *Handlers) startBillingLedgerLoop(ctx context.Context, firstDelay, interval time.Duration) {
	if h.services == nil || h.services.Admin == nil {
		return
	}
	go func() {
		timer := time.NewTimer(firstDelay)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			runCtx, cancel := context.WithTimeout(ctx, 20*time.Minute)
			res, err := h.services.Admin.SyncBillingLedger(runCtx)
			cancel()
			if err != nil {
				log.Warn().Err(err).Msg("Billing ledger sync skipped")
			} else {
				ok := true
				for _, p := range res.Providers {
					if p.Error != "" {
						ok = false
						log.Warn().Str("provider", p.Provider).Str("error", p.Error).Msg("Billing ledger sync failed")
						continue
					}
					log.Info().Str("provider", p.Provider).Int("payments", p.Payments).Int("subscriptions", p.Subscriptions).Msg("Billing ledger sync")
				}
				if ok {
					now := time.Now()
					h.ledgerLastSync.Store(&now)
				}
			}
			timer.Reset(interval)
		}
	}()
}
