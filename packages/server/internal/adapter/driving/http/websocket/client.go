package websocket

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"budgero-server/internal/port/driven/external"

	"github.com/gorilla/websocket"
	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
	sqlite "modernc.org/sqlite"
)

// Mutation nack codes (mutation_nack.code). A nack means the mutation was NOT
// appended; a re-sent mutation whose id is already in the log is acked, not
// nacked, so clients can always re-send after a reconnect.
const (
	// NackInvalid: the frame or mutation could not be parsed. A client bug;
	// re-sending the same bytes will fail again.
	NackInvalid = "invalid"
	// NackStorage: the mutation log could not be written (locked, I/O).
	// Transient; re-send after a short delay.
	NackStorage = "storage_error"
	// NackInternal: any other server failure. Re-send after a short delay.
	NackInternal = "internal"
	// NackForbidden: the connection may not write (a read-only access key).
	// Re-sending will fail again.
	NackForbidden = "forbidden"
)

// msgIncrementKeyVersion asks the server to bump the space's encryption key version.
const msgIncrementKeyVersion = "increment_encryption_key_version"

const (
	// Time allowed to write a message to the peer
	writeWait = 10 * time.Second

	// Time allowed to read the next pong message from the peer
	pongWait = 60 * time.Second

	// Send pings to peer with this period. Must be less than pongWait
	pingPeriod = (pongWait * 9) / 10

	// Maximum message size allowed from peer (increased for database blobs)
	maxMessageSize = 10 * 1024 * 1024 // 10MB
)

// Client is a middleman between the websocket connection and the hub
type Client struct {
	hub     *Hub
	conn    *websocket.Conn
	Send    chan *Message
	userID  string
	spaceID string
	// clientSession is the web client's random per-page-load id (the
	// client_session query parameter), "" when absent. Set before the client
	// is registered and never changed, so it needs no lock.
	clientSession string
	// accessKeyID is the access key this connection authenticated with, ""
	// for a normal login. readOnly is set for a read-only key: mutation
	// frames are refused. Both are set before registration and never change.
	accessKeyID string
	readOnly    bool

	// sendClosed marks the Send channel as closed. Guarded by hub.mu: it is
	// only set (and the channel only closed) via Hub.removeAndCloseClient
	// under the write lock, and checked by senders under the read lock.
	sendClosed bool
	// closeCode and closeReason are what WritePump sends in the close frame
	// once Send is closed. Set with sendClosed, under the same lock.
	closeCode   int
	closeReason string
}

// NewClient creates a new Client instance
func NewClient(hub *Hub, conn *websocket.Conn, userID, spaceID string) *Client {
	return &Client{
		hub:     hub,
		conn:    conn,
		Send:    make(chan *Message, 256),
		userID:  userID,
		spaceID: spaceID,
	}
}

// WithClientSession records the client's per-page-load session id (already
// validated by the caller) so this connection's log lines can be matched
// with the client's own error reports. Call it before registering the client.
func (c *Client) WithClientSession(id string) *Client {
	c.clientSession = id
	return c
}

// WithAccessKey records the access key this connection uses and whether it
// is read-only. Call it before registering the client.
func (c *Client) WithAccessKey(id string, readOnly bool) *Client {
	c.accessKeyID = id
	c.readOnly = readOnly
	return c
}

// AccessKeyID returns the connection's access key id, or "".
func (c *Client) AccessKeyID() string { return c.accessKeyID }

// ClientSession returns the client's per-page-load session id, or "".
func (c *Client) ClientSession() string { return c.clientSession }

// logger returns the global logger with this connection's user, space and
// client session attached. Used for lifecycle and failure lines only; per
// frame debug lines stay on the bare logger.
func (c *Client) logger() zerolog.Logger { return c.withLogFields(&log.Logger) }

func (c *Client) withLogFields(base *zerolog.Logger) zerolog.Logger {
	ctx := base.With().Str("user_id", c.userID).Str("space_id", c.spaceID)
	if c.clientSession != "" {
		ctx = ctx.Str("client_session", c.clientSession)
	}
	return ctx.Logger()
}

// ReadPump pumps messages from the websocket connection to the hub
func (c *Client) ReadPump() {
	defer func() {
		c.hub.Unregister <- c
		_ = c.conn.Close()
	}()

	// Set max message size for binary blobs (10MB should be enough for most databases)
	c.conn.SetReadLimit(maxMessageSize)

	_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	for {
		// Read messages from client (both text and binary)
		msgType, data, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				l := c.logger()
				l.Error().Err(err).Msg("WebSocket read error")
			}
			break
		}

		// Frame bodies are encrypted payloads: log their size and type only.
		log.Debug().
			Str("user_id", c.userID).
			Str("space_id", c.spaceID).
			Int("msg_type", msgType).
			Int("data_len", len(data)).
			Msg("Message received")

		// Handle text messages (mutations and other messages)
		if msgType == websocket.TextMessage {
			// Parse JSON message
			var msg map[string]interface{}
			if err := json.Unmarshal(data, &msg); err != nil {
				log.Debug().
					Err(err).
					Str("user_id", c.userID).
					Str("space_id", c.spaceID).
					Int("data_len", len(data)).
					Msg("Failed to parse text message")
				c.nack("", NackInvalid)
			} else {
				msgType, hasType := msg["type"].(string)

				switch {
				case hasType && msgType == "mutation" && c.readOnly:
					// A read-only access key never appends to the log.
					c.hub.telemetry.MutationReceived()
					c.hub.telemetry.MutationProcessed(external.MutationRejectedInvalid)
					id, _ := msg["id"].(string)
					c.nack(id, NackForbidden)
				case hasType && msgType == "mutation":
					// Handle incoming mutation
					c.hub.telemetry.MutationReceived()
					var mutation MutationMessage
					if err := json.Unmarshal(data, &mutation); err != nil {
						c.hub.telemetry.MutationProcessed(external.MutationRejectedInvalid)
						l := c.logger()
						l.Warn().
							Err(err).
							Msg("Failed to parse mutation message")
						id, _ := msg["id"].(string)
						c.nack(id, NackInvalid)
					} else if mutation.EncryptedPayload == "" {
						c.hub.telemetry.MutationProcessed(external.MutationRejectedInvalid)
						l := c.logger()
						l.Warn().
							Str("mutation_id", mutation.ID).
							Msg("Rejected mutation without encrypted payload")
						c.nack(mutation.ID, NackInvalid)
					} else {
						log.Info().
							Str("user_id", c.userID).
							Str("mutation_id", mutation.ID).
							Msg("Processing incoming mutation")

							// Handle the mutation
						mutation.SpaceID = c.spaceID
						if err := c.hub.HandleMutation(c.spaceID, c.userID, &mutation, c); err != nil {
							c.hub.telemetry.MutationProcessed(external.MutationRejectedError)
							code := nackCodeFor(err)
							l := c.logger()
							l.Error().
								Err(err).
								Str("mutation_id", mutation.ID).
								Str("nack_code", code).
								Msg("Failed to handle mutation")
							c.nack(mutation.ID, code)
						} else {
							c.hub.telemetry.MutationProcessed(external.MutationAppended)
						}
					}
				case hasType && msgType == "catch_up_request":
					c.hub.telemetry.CatchUpRequested()
					// Handle catch-up request
					if sinceVersion, ok := msg["sinceVersion"].(float64); ok {
						since := int64(sinceVersion)
						log.Info().
							Str("user_id", c.userID).
							Str("space_id", c.spaceID).
							Int64("since_version", since).
							Msg("Processing catch-up request")

						c.handleCatchUpRequest(since)
					}
				case hasType && c.readOnly &&
					(msgType == "master_password_changed" || msgType == msgIncrementKeyVersion):
					// Read-only keys may not change space state or signal other devices.
					if msgType == msgIncrementKeyVersion {
						response := map[string]interface{}{
							"type":     "encryption_key_version_ack",
							"space_id": c.spaceID,
							"success":  false,
							"error":    NackForbidden,
						}
						c.hub.TrySend(c, &Message{Type: "encryption_key_version_ack", SpaceID: c.spaceID, Raw: response})
					}
				case hasType && msgType == "master_password_changed":
					// User-scoped fan-out: the sender changed their master
					// password; notify the same user's other devices only.
					c.hub.NotifyUserPasswordChanged(c.userID, c)
				case hasType && msgType == msgIncrementKeyVersion:
					// Handle encryption key version increment request
					log.Info().
						Str("user_id", c.userID).
						Str("space_id", c.spaceID).
						Msg("Processing encryption key version increment request")

					ctx := context.Background()
					newVersion, err := c.hub.HandleEncryptionKeyVersionIncrement(ctx, c.spaceID, c.userID, c)

					// Send response back to sender
					response := map[string]interface{}{
						"type":     "encryption_key_version_ack",
						"space_id": c.spaceID,
						"success":  err == nil,
					}
					if err == nil {
						response["new_version"] = newVersion
					} else {
						response["error"] = err.Error()
					}

					// Route through the Send channel: WritePump is the sole
					// socket writer (gorilla/websocket forbids concurrent writes).
					if !c.hub.TrySend(c, &Message{Type: "encryption_key_version_ack", SpaceID: c.spaceID, Raw: response}) {
						l := c.logger()
						l.Error().
							Msg("Failed to queue encryption key version ack - channel full or closed")
					}
				default:
					log.Info().
						Str("user_id", c.userID).
						Str("space_id", c.spaceID).
						Str("type", msgType).
						Msg("Non-mutation text message")
				}
			}
		}

		// Note: Binary message handling removed - database blobs now handled via HTTP Layer 2 endpoints
	}
}

// nack tells the sender a mutation was rejected. Routed through the Send
// channel like every other frame (WritePump is the sole socket writer).
func (c *Client) nack(mutationID, code string) {
	frame := map[string]interface{}{
		"type":     "mutation_nack",
		"id":       mutationID,
		"code":     code,
		"space_id": c.spaceID,
	}
	if !c.hub.TrySend(c, &Message{Type: "mutation_nack", SpaceID: c.spaceID, Raw: frame}) {
		l := c.logger()
		l.Warn().
			Str("mutation_id", mutationID).
			Msg("Failed to queue mutation nack - channel full or closed")
	}
}

// nackCodeFor classifies a HandleMutation error: mutation log (SQLite) and
// database/sql failures are storage errors the client should retry later.
func nackCodeFor(err error) string {
	var se *sqlite.Error
	if errors.As(err, &se) || errors.Is(err, sql.ErrConnDone) || errors.Is(err, sql.ErrTxDone) || isRetryableMutationAppendError(err) {
		return NackStorage
	}
	return NackInternal
}

// closeFrame returns the close code and reason recorded when the hub closed
// this client, defaulting to a normal closure.
func (c *Client) closeFrame() (code int, reason string) {
	c.hub.mu.RLock()
	defer c.hub.mu.RUnlock()
	if c.closeCode == 0 {
		return websocket.CloseNormalClosure, ""
	}
	return c.closeCode, c.closeReason
}

func buildCatchUpResponse(spaceID string, sinceVersion int64, mutations []*MutationEntry, latestVersion int64) map[string]interface{} {
	if mutations == nil {
		mutations = make([]*MutationEntry, 0)
	}

	nextSinceVersion := sinceVersion
	if len(mutations) > 0 {
		nextSinceVersion = mutations[len(mutations)-1].Version
	}
	hasMore := latestVersion > nextSinceVersion

	return map[string]interface{}{
		"type":             "catch_up_response",
		"mutations":        mutations,
		"space_id":         spaceID,
		"hasMore":          hasMore,
		"latestVersion":    latestVersion,
		"nextSinceVersion": nextSinceVersion,
	}
}

const catchUpFetchMaxAttempts = 3

// handleCatchUpRequest fetches mutations since the given version and queues a
// catch_up_response on the Send channel (WritePump is the sole socket writer).
// A silently dropped or fabricated response would stall the client's sync for
// the whole session, so persistent failures close the connection instead: the
// client reconnects and re-requests catch-up.
func (c *Client) handleCatchUpRequest(since int64) {
	mutations, err := c.getMutationsSinceWithRetry(since)
	if err != nil {
		l := c.logger()
		l.Error().
			Err(err).
			Int64("since_version", since).
			Msg("Failed to get mutations for catch-up; closing connection so the client retries")
		c.hub.CloseClient(c, websocket.CloseInternalServerErr, CloseReasonCatchUpFailed)
		return
	}

	latestVersion, latestErr := c.hub.GetLatestMutationVersion(c.spaceID)
	if latestErr != nil {
		// One retry before giving up: answering with fabricated metadata
		// (e.g. hasMore=false while mutations remain) would strand the client.
		latestVersion, latestErr = c.hub.GetLatestMutationVersion(c.spaceID)
	}
	if latestErr != nil {
		l := c.logger()
		l.Error().
			Err(latestErr).
			Msg("Failed to fetch latest mutation version for catch-up; closing connection so the client retries")
		c.hub.CloseClient(c, websocket.CloseInternalServerErr, CloseReasonCatchUpFailed)
		return
	}

	response := buildCatchUpResponse(c.spaceID, since, mutations, latestVersion)
	if !c.hub.sendOrTimeout(c, &Message{Type: "catch_up_response", SpaceID: c.spaceID, Raw: response}) {
		l := c.logger()
		l.Error().
			Msg("Failed to queue catch-up response; closing connection so the client retries")
		c.hub.CloseClient(c, websocket.CloseInternalServerErr, CloseReasonCatchUpFailed)
		return
	}

	hasMore, _ := response["hasMore"].(bool)
	nextSinceVersion, _ := response["nextSinceVersion"].(int64)
	log.Info().
		Str("user_id", c.userID).
		Str("space_id", c.spaceID).
		Int("mutation_count", len(mutations)).
		Int64("latest_version", latestVersion).
		Int64("next_since_version", nextSinceVersion).
		Bool("has_more", hasMore).
		Msg("Queued catch-up response")
}

// getMutationsSinceWithRetry mirrors MutationLog.AppendMutation's retry loop
// for transient SQLite lock errors.
func (c *Client) getMutationsSinceWithRetry(since int64) ([]*MutationEntry, error) {
	var lastErr error
	for attempt := 1; attempt <= catchUpFetchMaxAttempts; attempt++ {
		mutations, err := c.hub.GetMutationsSince(c.spaceID, since)
		if err == nil {
			return mutations, nil
		}
		lastErr = err
		if !isRetryableMutationAppendError(err) || attempt == catchUpFetchMaxAttempts {
			break
		}
		time.Sleep(time.Duration(attempt) * 50 * time.Millisecond)
	}
	return nil, lastErr
}

// WritePump pumps messages from the hub to the websocket connection
func (c *Client) WritePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		_ = c.conn.Close()
	}()

	for {
		select {
		case message, ok := <-c.Send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				// The hub closed the channel: say why, so the client knows
				// whether to reconnect.
				code, reason := c.closeFrame()
				_ = c.conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(code, reason))
				return
			}

			// Pre-built payloads (catch-up responses, key-version acks) are
			// written verbatim; read-side handlers use this to route JSON
			// through the single-writer Send channel.
			if message.Raw != nil {
				if err := c.conn.WriteJSON(message.Raw); err != nil {
					l := c.logger()
					l.Error().
						Err(err).
						Str("type", message.Type).
						Msg("Failed to write raw payload to WebSocket")
					return
				}
				continue
			}

			// Handle mutation acknowledgments (simple pass-through)
			switch message.Type {
			case "mutation_ack":
				// Just send the ack as-is
				ackMsg := map[string]interface{}{
					"type":       "mutation_ack",
					"mutationId": message.Hash,
					"version":    message.Version,
					"space_id":   c.spaceID,
					"success":    true,
				}

				if err := c.conn.WriteJSON(ackMsg); err != nil {
					l := c.logger()
					l.Error().
						Err(err).
						Msg("Failed to write mutation ack to WebSocket")
					return
				}

				log.Debug().
					Str("user_id", c.userID).
					Str("mutation_id", message.Hash).
					Int64("version", message.Version).
					Msg("Sent mutation ack to client")
			case "mutation_applied":
				// For mutation_applied, we need to send the payload - get it from the hash field
				mutationID := message.Hash

				// The hub attaches the full mutation entry on broadcast; only
				// fall back to re-querying the log when it is missing.
				var payload interface{}
				if message.Payload != nil {
					payload = message.Payload
				} else if mutations, err := c.hub.GetMutationsSince(c.spaceID, message.Version-1); err == nil {
					// Find the matching mutation
					for _, mut := range mutations {
						if mut.ID == mutationID && mut.Version == message.Version {
							payload = mut
							break
						}
					}
				}

				// Send mutation applied message with payload
				appliedMsg := map[string]interface{}{
					"type":       "mutation_applied",
					"userId":     message.UserID,
					"version":    message.Version,
					"mutationId": mutationID,
					"payload":    payload,
				}

				if err := c.conn.WriteJSON(appliedMsg); err != nil {
					l := c.logger()
					l.Error().
						Err(err).
						Msg("Failed to write mutation applied to WebSocket")
					return
				}

				log.Debug().
					Str("user_id", c.userID).
					Str("mutation_id", mutationID).
					Int64("version", message.Version).
					Bool("has_payload", payload != nil).
					Msg("Sent mutation applied with payload")
			default:
				// Regular message
				if err := c.conn.WriteJSON(message); err != nil {
					l := c.logger()
					l.Error().
						Err(err).
						Msg("Failed to write message to WebSocket")
					return
				}
			}

		// Note: Binary send channel removed - database blobs now handled via HTTP Layer 2 endpoints

		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
