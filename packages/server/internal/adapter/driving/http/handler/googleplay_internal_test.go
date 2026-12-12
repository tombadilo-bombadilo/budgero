package handler

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"budgero-server/internal/adapter/driven/google"
	"budgero-server/internal/adapter/driven/googleplay"
	"budgero-server/internal/domain"
	"budgero-server/internal/testkit"

	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
)

const (
	playPushAudience = "https://app.test/api/v1/webhooks/googleplay"
	playPushAccount  = "push@project.iam.gserviceaccount.com"
)

// fakePlay is Google's token endpoint, key set and Play Developer API.
type fakePlay struct {
	mu        sync.Mutex
	key       *rsa.PrivateKey
	url       string
	purchases map[string]string // token -> SubscriptionPurchaseV2
	gone      map[string]bool
	ackFails  bool
	acks      []string
	cancels   []string // "<token> <cancellationType>"
	logins    int
}

func (f *fakePlay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	const base = "/androidpublisher/v3/applications/app.budgero.mobile/purchases/"
	switch path := r.URL.Path; {
	case path == "/token":
		_ = r.ParseForm()
		_, err := jwt.Parse(r.PostForm.Get("assertion"), func(*jwt.Token) (any, error) { return &f.key.PublicKey, nil },
			jwt.WithAudience(f.url+"/token"), jwt.WithIssuer("server@project.iam.gserviceaccount.com"))
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		f.logins++
		_, _ = w.Write([]byte(`{"access_token":"at","expires_in":3600}`))
	case path == "/certs":
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kid": "k1", "kty": "RSA",
			"n": base64.RawURLEncoding.EncodeToString(f.key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(f.key.E)).Bytes()),
		}}})
	case r.Header.Get("Authorization") != "Bearer at":
		w.WriteHeader(http.StatusUnauthorized)
	case strings.HasPrefix(path, base+"subscriptions/budgero_cloud/tokens/") && strings.HasSuffix(path, ":acknowledge"):
		if f.ackFails {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		f.acks = append(f.acks, strings.TrimSuffix(strings.TrimPrefix(path, base+"subscriptions/budgero_cloud/tokens/"), ":acknowledge"))
	case strings.HasPrefix(path, base+"subscriptionsv2/tokens/"):
		token := strings.TrimPrefix(path, base+"subscriptionsv2/tokens/")
		if cancelled, ok := strings.CutSuffix(token, ":cancel"); ok {
			token = cancelled
			var body struct {
				CancellationContext struct {
					CancellationType string `json:"cancellationType"`
				} `json:"cancellationContext"`
			}
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &body)
			f.cancels = append(f.cancels, token+" "+body.CancellationContext.CancellationType)
			f.purchases[token] = strings.ReplaceAll(f.purchases[token], "STATE_ACTIVE", "STATE_CANCELED")
			_, _ = w.Write([]byte(`{}`))
			return
		}
		if f.gone[token] {
			w.WriteHeader(http.StatusGone)
			return
		}
		p, ok := f.purchases[token]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(p))
	default:
		w.WriteHeader(http.StatusTeapot)
	}
}

// playPurchase is Google's answer for a purchase of plan by userID.
func playPurchase(userID, state, plan string, expiry time.Time, extra string) string {
	ids := ""
	if userID != "" {
		ids = `"externalAccountIdentifiers":{"obfuscatedExternalAccountId":"` + userID + `"},`
	}
	return fmt.Sprintf(`{"subscriptionState":"SUBSCRIPTION_STATE_%s",%s
		"acknowledgementState":"ACKNOWLEDGEMENT_STATE_PENDING",
		"lineItems":[{"productId":"budgero_cloud","expiryTime":%q,"offerDetails":{"basePlanId":%q},
		  "autoRenewingPlan":{"autoRenewEnabled":true,"recurringPrice":{"currencyCode":"USD","units":"35"}}}]%s}`,
		state, ids, expiry.Format(time.RFC3339Nano), plan, extra)
}

type playFixture struct {
	h    *Handlers
	e    *echo.Echo
	db   *sql.DB
	fake *fakePlay
	user string
}

func setupPlay(t *testing.T) *playFixture {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	fake := &fakePlay{key: key, purchases: map[string]string{}, gone: map[string]bool{}}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	fake.url = srv.URL

	account, err := json.Marshal(map[string]string{
		"client_email": "server@project.iam.gserviceaccount.com",
		"private_key":  string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})),
		"token_uri":    srv.URL + "/token",
	})
	if err != nil {
		t.Fatal(err)
	}
	db, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.GooglePlay.ServiceAccountJSON = string(account)
	cfg.GooglePlay.PackageName = "app.budgero.mobile"
	cfg.GooglePlay.ProductID = "budgero_cloud"
	cfg.GooglePlay.APIBaseURL = srv.URL
	cfg.GooglePlay.PushAudience = playPushAudience
	cfg.GooglePlay.PushServiceAccount = playPushAccount
	h := NewHandlers(services, nil, Options{Config: cfg})
	h.subscriptionSvc.googlePushVerifier = google.NewIDTokenVerifier(playPushAudience).WithCertsURL(srv.URL + "/certs")
	return &playFixture{h: h, e: echo.New(), db: db, fake: fake, user: testkit.SeedUser(t, queries, "play@example.com")}
}

func statusOf(rec *httptest.ResponseRecorder, err error) int {
	var he *echo.HTTPError
	if errors.As(err, &he) {
		return he.Code
	}
	if err != nil {
		return -1
	}
	return rec.Code
}

func (f *playFixture) verify(userID, token string) int {
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"purchase_token":"`+token+`"}`))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	c := f.e.NewContext(req, rec)
	c.Set("user_id", userID)
	return statusOf(rec, f.h.VerifyGooglePlayPurchase(c))
}

func (f *playFixture) pushToken(t *testing.T, audience, email string) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": "https://accounts.google.com", "aud": audience, "sub": "1", "email": email, "email_verified": true,
		"exp": time.Now().Add(time.Hour).Unix(),
	})
	tok.Header["kid"] = "k1"
	s, err := tok.SignedString(f.fake.key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func (f *playFixture) push(bearer, notification string) int {
	body, _ := json.Marshal(map[string]any{"message": map[string]any{"messageId": "m1", "data": []byte(notification)}})
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(body)))
	if bearer != "" {
		req.Header.Set(echo.HeaderAuthorization, "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	return statusOf(rec, f.h.HandleGooglePlayWebhook(f.e.NewContext(req, rec)))
}

func playNotification(kind int, token string) string {
	return fmt.Sprintf(`{"packageName":"app.budgero.mobile","subscriptionNotification":{"notificationType":%d,"purchaseToken":%q}}`, kind, token)
}

type playRow struct {
	status, token, plan, provider string
	ends                          sql.NullTime
}

func (f *playFixture) row(t *testing.T) playRow {
	t.Helper()
	var r playRow
	var status, token, plan sql.NullString
	if err := f.db.QueryRowContext(context.Background(),
		`SELECT subscription_status, subscription_id, variant_id, payment_provider, subscription_ends_at FROM users WHERE id = ?`, f.user,
	).Scan(&status, &token, &plan, &r.provider, &r.ends); err != nil {
		t.Fatal(err)
	}
	r.status, r.token, r.plan = status.String, token.String, plan.String
	return r
}

func (f *playFixture) exec(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := f.db.ExecContext(context.Background(), query, args...); err != nil {
		t.Fatal(err)
	}
}

var (
	playNextYear = time.Now().UTC().AddDate(1, 0, 0)
	playPast     = time.Now().UTC().AddDate(0, 0, -2)
)

func TestGooglePlayVerifyActivatesAndAcknowledges(t *testing.T) {
	f := setupPlay(t)
	f.fake.purchases["tok1"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, "")

	if code := f.verify(f.user, "tok1"); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	got := f.row(t)
	if got.status != domain.SubscriptionActive || got.token != "tok1" || got.plan != googleplay.BasePlanYearly || got.provider != "googleplay" || !got.ends.Valid {
		t.Fatalf("row %+v", got)
	}
	if len(f.fake.acks) != 1 || f.fake.acks[0] != "tok1" || f.fake.logins != 1 {
		t.Fatalf("acks %v, logins %d", f.fake.acks, f.fake.logins)
	}
}

func TestGooglePlayVerifyRefusals(t *testing.T) {
	f := setupPlay(t)
	f.fake.purchases["other"] = playPurchase("user_other", "ACTIVE", "monthly", playNextYear, "")
	f.fake.purchases["unlinked"] = playPurchase("", "ACTIVE", "monthly", playNextYear, "")
	f.fake.purchases["pending"] = playPurchase(f.user, "PENDING", "monthly", playNextYear, "")
	f.fake.purchases["product"] = strings.ReplaceAll(playPurchase(f.user, "ACTIVE", "monthly", playNextYear, ""), "budgero_cloud", "coins")
	for token, want := range map[string]int{
		"other": http.StatusForbidden, "unlinked": http.StatusForbidden, "pending": http.StatusAccepted,
		"product": http.StatusBadRequest, "missing": http.StatusBadRequest, "": http.StatusBadRequest,
		strings.Repeat("x", 2000): http.StatusBadRequest,
	} {
		if code := f.verify(f.user, token); code != want {
			t.Errorf("%.10q: status %d, want %d", token, code, want)
		}
	}
	if code := f.verify("", "other"); code != http.StatusUnauthorized {
		t.Errorf("no user: %d", code)
	}
	if got := f.row(t); got.token != "" || len(f.fake.acks) != 0 {
		t.Fatalf("a refused purchase changed state: %+v, acks %v", got, f.fake.acks)
	}
}

// Someone who already pays on the web is not charged twice: the purchase is
// left unacknowledged and Google refunds it.
func TestGooglePlayPurchaseNextToLiveWebSubscription(t *testing.T) {
	f := setupPlay(t)
	f.exec(t, `UPDATE users SET subscription_id='sub_c', subscription_status='active', payment_provider='creem' WHERE id = ?`, f.user)
	f.fake.purchases["tok1"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, "")

	if code := f.verify(f.user, "tok1"); code != http.StatusConflict {
		t.Fatalf("verify status %d", code)
	}
	if code := f.push(f.pushToken(t, playPushAudience, playPushAccount), playNotification(4, "tok1")); code != http.StatusOK {
		t.Fatalf("push status %d", code)
	}
	if got := f.row(t); got.token != "sub_c" || got.provider != "creem" || len(f.fake.acks) != 0 {
		t.Fatalf("row %+v, acks %v", got, f.fake.acks)
	}
}

func TestGooglePlayWebhookAuth(t *testing.T) {
	f := setupPlay(t)
	f.fake.purchases["tok1"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, "")
	note := playNotification(4, "tok1")
	for name, bearer := range map[string]string{
		"none": "", "garbage": "abc",
		"other audience": f.pushToken(t, "https://evil.test", playPushAccount),
		"other account":  f.pushToken(t, playPushAudience, "someone@example.com"),
	} {
		if code := f.push(bearer, note); code != http.StatusUnauthorized {
			t.Errorf("%s: status %d", name, code)
		}
	}
	if got := f.row(t); got.token != "" {
		t.Fatalf("unauthenticated push changed the user: %+v", got)
	}
	ok := f.pushToken(t, playPushAudience, playPushAccount)
	for name, n := range map[string]string{
		"test": `{"packageName":"app.budgero.mobile","testNotification":{}}`, "other app": strings.ReplaceAll(note, "app.budgero", "com.evil"),
		"unknown purchase": playNotification(4, "nope"),
	} {
		if code := f.push(ok, n); code != http.StatusOK {
			t.Errorf("%s: status %d", name, code)
		}
	}
	if got := f.row(t); got.token != "" {
		t.Fatalf("ignored pushes changed the user: %+v", got)
	}
}

func TestGooglePlayWebhookLifecycle(t *testing.T) {
	f := setupPlay(t)
	bearer := f.pushToken(t, playPushAudience, playPushAccount)
	soon := time.Now().UTC().Add(48 * time.Hour)
	for _, step := range []struct {
		name, state string
		expiry      time.Time
		kind        int
		effective   string
	}{
		{"bought", "ACTIVE", soon, 4, domain.SubscriptionActive},
		{"renewed", "ACTIVE", playNextYear, 2, domain.SubscriptionActive},
		{"grace period keeps access", "IN_GRACE_PERIOD", soon, 6, domain.SubscriptionPastDue},
		{"on hold has no access", "ON_HOLD", playPast, 5, domain.SubscriptionExpired},
		{"recovered", "ACTIVE", playNextYear, 1, domain.SubscriptionActive},
		{"cancelled keeps the paid period", "CANCELED", soon, 3, domain.SubscriptionCancelled},
		{"resumed in the Play store", "ACTIVE", soon, 7, domain.SubscriptionActive},
		{"expired", "EXPIRED", playPast, 13, domain.SubscriptionExpired},
	} {
		f.fake.purchases["tok1"] = playPurchase(f.user, step.state, "monthly", step.expiry, "")
		if code := f.push(bearer, playNotification(step.kind, "tok1")); code != http.StatusOK {
			t.Fatalf("%s: status %d", step.name, code)
		}
		u, err := f.h.services.User.GetByID(context.Background(), f.user)
		if err != nil || u.EffectiveSubscriptionStatus() != step.effective {
			t.Fatalf("%s: %v %v, want %s", step.name, u.EffectiveSubscriptionStatus(), err, step.effective)
		}
	}
}

// A plan change is a new purchase; events of the replaced one must not end it.
func TestGooglePlayPlanChange(t *testing.T) {
	f := setupPlay(t)
	bearer := f.pushToken(t, playPushAudience, playPushAccount)
	f.fake.purchases["old"] = playPurchase(f.user, "ACTIVE", "monthly", playNextYear, "")
	f.verify(f.user, "old")
	f.fake.purchases["old"] = playPurchase(f.user, "CANCELED", "monthly", playNextYear, `,"canceledStateContext":{"replacementCancellation":{}}`)
	f.fake.purchases["new"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, `,"linkedPurchaseToken":"old"`)
	if code := f.verify(f.user, "new"); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if code := f.push(bearer, playNotification(13, "old")); code != http.StatusOK {
		t.Fatalf("push status %d", code)
	}
	if got := f.row(t); got.token != "new" || got.plan != googleplay.BasePlanYearly || got.status != domain.SubscriptionActive {
		t.Fatalf("row %+v", got)
	}
}

// Subscribing again from the Play store leaves the account on the old purchase.
func TestGooglePlayResubscribeOutsideTheApp(t *testing.T) {
	f := setupPlay(t)
	f.fake.purchases["tok2"] = playPurchase("", "ACTIVE", googleplay.BasePlanYearly, playNextYear,
		`,"outOfAppPurchaseContext":{"expiredExternalAccountIdentifiers":{"obfuscatedExternalAccountId":"`+f.user+`"}}`)
	if code := f.push(f.pushToken(t, playPushAudience, playPushAccount), playNotification(4, "tok2")); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if got := f.row(t); got.token != "tok2" || got.status != domain.SubscriptionActive {
		t.Fatalf("row %+v", got)
	}
}

func TestGooglePlayHourlySync(t *testing.T) {
	f := setupPlay(t)
	ctx := context.Background()
	f.fake.purchases["tok1"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, "")
	f.fake.ackFails = true
	if code := f.verify(f.user, "tok1"); code != http.StatusInternalServerError {
		t.Fatalf("failed acknowledge: status %d", code)
	}
	if got := f.row(t); got.status != domain.SubscriptionActive {
		t.Fatalf("access not stored before the acknowledge: %+v", got)
	}

	f.fake.ackFails = false
	if err := f.h.subscriptionSvc.SyncManagedUser(ctx, f.user, "googleplay", "tok1"); err != nil || len(f.fake.acks) != 1 {
		t.Fatalf("sync: %v, acks %v", err, f.fake.acks)
	}

	f.fake.gone["tok1"] = true
	if err := f.h.subscriptionSvc.SyncManagedUser(ctx, f.user, "googleplay", "tok1"); err != nil {
		t.Fatal(err)
	}
	if got := f.row(t); got.status != domain.SubscriptionExpired || got.plan != googleplay.BasePlanYearly || !got.ends.Valid {
		t.Fatalf("after Google dropped the purchase: %+v", got)
	}
}

func TestGooglePlayCancel(t *testing.T) {
	f := setupPlay(t)
	ctx := context.Background()
	f.fake.purchases["tok1"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, "")
	f.verify(f.user, "tok1")
	user, err := f.h.services.User.GetByID(ctx, f.user)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.h.subscriptionSvc.CancelForDeletedUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	f.fake.purchases["tok1"] = playPurchase(f.user, "ACTIVE", googleplay.BasePlanYearly, playNextYear, "")
	if err = f.h.subscriptionSvc.ManagedCancel(ctx, user); err != nil {
		t.Fatal(err)
	}
	if got := f.row(t); got.status != domain.SubscriptionCancelled {
		t.Fatalf("row %+v", got)
	}
	if want := "tok1 DEVELOPER_REQUESTED_STOP_PAYMENTS,tok1 USER_REQUESTED_STOP_RENEWALS"; strings.Join(f.fake.cancels, ",") != want {
		t.Fatalf("cancels %v", f.fake.cancels)
	}

	details, err := f.h.subscriptionSvc.GetSubscription(user)
	if err != nil || details.PriceFormatted != "$35.00" || details.VariantName != "Yearly" || details.EndsAt == nil {
		t.Fatalf("details %+v %v", details, err)
	}
}

func TestGooglePlayNeverTheWebCheckout(t *testing.T) {
	f := setupPlay(t)
	cfg := f.h.cfg
	for _, want := range []string{"", "googleplay"} {
		cfg.Billing.CheckoutProvider = want
		if got := pickCheckoutProvider(cfg, f.h.subscriptionSvc.managed); got != domain.PaymentProviderLemonSqueezy {
			t.Errorf("BILLING_CHECKOUT_PROVIDER=%q: %s", want, got)
		}
	}
}

func TestGooglePlayOff(t *testing.T) {
	_, _, services, cfg := testkit.NewTestServices(t, false)
	for name, key := range map[string]string{"unset": "", "broken key": `{"client_email":"x"}`} {
		cfg.GooglePlay.ServiceAccountJSON = key
		f := &playFixture{h: NewHandlers(services, nil, Options{Config: cfg}), e: echo.New()}
		rec := httptest.NewRecorder()
		c := f.e.NewContext(httptest.NewRequest(http.MethodGet, "/", http.NoBody), rec)
		c.Set("user_id", "u")
		if code := statusOf(rec, f.h.GetGooglePlayConfig(c)); code != http.StatusNotFound {
			t.Errorf("%s: config status %d", name, code)
		}
		if code := f.verify("u", "tok"); code != http.StatusNotFound {
			t.Errorf("%s: verify status %d", name, code)
		}
		if code := f.push("x", playNotification(4, "tok")); code != http.StatusNotFound {
			t.Errorf("%s: push status %d", name, code)
		}
	}
}
