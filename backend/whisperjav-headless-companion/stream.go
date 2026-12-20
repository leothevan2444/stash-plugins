package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Keep one fixed filter across reconnects. Tags can change and several Stash
// instances may use the same service. Match identities against local jobs.
const events = "task.created task.started task.stage_changed task.updated task.paused task.resumed task.retried transcription.completed translation.completed task.succeeded task.failed task.canceled task.deleted task.progress"

type taskEvent struct {
	Event    string
	Task     string `json:"task_id"`
	Client   string `json:"client_id"`
	Attempt  int
	Stage    string
	Progress struct{ Percent *float64 }
}

type subscription struct {
	live        atomic.Bool
	cancel      context.CancelFunc
	done        chan struct{}
	idle        time.Time
	db          *sql.DB
	server, key string
	wake        chan struct{}
	cursor      string
	last        map[string]time.Time
}

func (s *subscription) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *subscription) cursorKey() string {
	return "cursor:" + digest([]byte(s.server+"\n"+events))
}

// consume is independent of the worker. It never downloads artifacts, starts
// native jobs or waits for a remote snapshot. The owner controls reconnection.
func (s *subscription) consume(parent context.Context, ready func(bool)) int {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	expiry := time.AfterFunc(12*time.Second, cancel)
	defer expiry.Stop()
	q := url.Values{"event": strings.Fields(events)}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.server+"/api/v1/events?"+q.Encode(), nil)
	if err != nil {
		return 0
	}
	req.Header.Set("Accept", "text/event-stream")
	if s.key != "" {
		req.Header.Set("Authorization", "Bearer "+s.key)
	}
	if s.cursor != "" {
		req.Header.Set("Last-Event-ID", s.cursor)
	}
	c := *client
	// REST's total timeout would close even a healthy stream.
	c.Timeout = 0
	res, err := c.Do(req)
	if err != nil {
		return 0
	}
	defer res.Body.Close()
	media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if res.StatusCode != http.StatusOK || media != "text/event-stream" {
		return res.StatusCode
	}
	defer ready(false)
	s.read(ctx, res.Body, func() { expiry.Reset(45 * time.Second) }, ready)
	return 0
}

func (s *subscription) read(ctx context.Context, r io.Reader, heartbeat func(), ready func(bool)) {
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 4096), 1<<20)
	var id, name, data string
	live := false
	for scan.Scan() {
		if ctx.Err() != nil {
			return
		}
		line := scan.Text()
		if live {
			heartbeat()
		}
		if line != "" {
			field, v, _ := strings.Cut(line, ":")
			v = strings.TrimPrefix(v, " ")
			switch field {
			case "event":
				name = v
			case "id":
				id = v
			case "data":
				data += v + "\n"
				if len(data) > 1<<20 {
					return
				}
			}
			continue
		}
		if data == "" {
			id, name = "", ""
			continue
		}
		var e taskEvent
		if json.Unmarshal([]byte(data), &e) != nil || e.Event != name {
			return
		}
		if name == "stream.reset" {
			live = false
			ready(false)
		} else if name == "task.progress" {
			if live {
				s.sample(ctx, e)
			}
		} else {
			seq, err := strconv.ParseInt(id, 10, 64)
			if err != nil || seq < 0 {
				return
			}
			previous, _ := strconv.ParseInt(s.cursor, 10, 64)
			// Replayed transitions are covered by one fresh snapshot per unfinished
			// job at ready. Do not apply historical states over newer REST results.
			if name == "stream.ready" || (live && seq > previous) {
				changed, err := s.mark(ctx, e, id)
				if err != nil {
					return
				}
				s.cursor = id
				if name == "stream.ready" {
					live = true
					heartbeat()
					ready(true)
				}
				if changed || name == "stream.ready" {
					s.signal()
				}
			}
		}
		id, name, data = "", "", ""
	}
}

// Atomically commit the cursor and the obligation to reconcile. A deletion
// carries only a remote ID. It must never delete an already saved subtitle.
func (s *subscription) mark(ctx context.Context, e taskEvent, id string) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	q := `UPDATE jobs SET due=-1 WHERE phase!='waiting' AND due IS NOT NULL
 AND json_extract(body,'$.Server')=? AND json_extract(body,'$.RemoteID')!=''
 AND json_extract(body,'$.Status') IN ('running','queued','canceling','retrying')`
	args := []any{s.server}
	if e.Event == "stream.ready" {
		q += " AND json_extract(body,'$.Failures')=0"
	} else {
		q += " AND json_extract(body,'$.RemoteID')=?"
		args = append(args, e.Task)
		if e.Event != "task.deleted" {
			q += " AND id=? AND json_extract(body,'$.Attempt')<=?"
			args = append(args, e.Client, e.Attempt)
		}
	}
	result, err := tx.ExecContext(ctx, q, args...)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, "INSERT OR REPLACE INTO kv VALUES(?,?)", s.cursorKey(), id); err != nil {
		return false, err
	}
	return n > 0, tx.Commit()
}

func (s *subscription) sample(ctx context.Context, e taskEvent) {
	if e.Task == "" || e.Client == "" || e.Progress.Percent != nil && (*e.Progress.Percent < 0 || *e.Progress.Percent > 100) {
		return
	}
	if time.Since(s.last[e.Task]) < time.Second {
		return
	}
	// A sample cannot advance a stage, revive a canceled job or change its due time.
	result, err := s.db.ExecContext(ctx, `UPDATE jobs SET body=json_set(body,'$.Percent',?)
 WHERE id=? AND due IS NOT NULL AND cancel=0 AND json_extract(body,'$.Server')=?
 AND json_extract(body,'$.RemoteID')=? AND json_extract(body,'$.Attempt')=?
 AND json_extract(body,'$.Status')='running' AND json_extract(body,'$.Stage')=?`, e.Progress.Percent, e.Client, s.server, e.Task, e.Attempt, e.Stage)
	if err == nil {
		if n, _ := result.RowsAffected(); n > 0 {
			if s.last == nil || len(s.last) >= 256 {
				s.last = make(map[string]time.Time)
			}
			s.last[e.Task] = time.Now()
		}
	}
}

// Only the singleton timer owns a connection. Join the reader before closing
// SQLite or switching endpoints so credentials and cursors cannot cross over.
func (a *App) stopStream() {
	if a.feed != nil {
		a.feed.cancel()
		<-a.feed.done
		a.feed = nil
	}
}

func (a *App) updateStream() {
	if a.wake == nil {
		return
	}
	if a.feed != nil && (a.feed.server != a.cfg.URL || a.feed.key != a.key) {
		a.stopStream()
	}
	if a.cfg.URL == "" {
		return
	}
	var active bool
	check(a.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE due IS NOT NULL AND phase!='waiting'
 AND json_extract(body,'$.Server')=? AND json_extract(body,'$.Status') IN ('pending','preparing','uploading','queued','running','retrying','canceling'))`, a.cfg.URL).Scan(&active), "storage")
	if !active {
		if a.feed != nil {
			if a.feed.idle.IsZero() {
				a.feed.idle = time.Now()
			} else if time.Since(a.feed.idle) >= time.Minute {
				a.stopStream()
			}
		}
		return
	}
	if a.feed != nil {
		a.feed.idle = time.Time{}
		return
	}
	s := &subscription{server: a.cfg.URL, key: a.key, db: a.db, wake: a.wake, done: make(chan struct{})}
	s.cursor = a.value(s.cursorKey())
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	a.feed = s
	go s.run(ctx)
}

func (a *App) streamLive() bool { return a.feed != nil && a.feed.live.Load() }

func (a *App) streamMode() string {
	if a.feed == nil || !a.feed.idle.IsZero() {
		return "idle"
	}
	if a.streamLive() {
		return "live"
	}
	return "polling"
}

func (s *subscription) run(ctx context.Context) {
	defer close(s.done)
	backoff := 3 * time.Second
	for ctx.Err() == nil {
		code := s.consume(ctx, func(live bool) {
			previous := s.live.Swap(live)
			if live {
				backoff = 3 * time.Second
			}
			if previous && !live && ctx.Err() == nil {
				s.signal()
			}
		})
		delay := backoff
		backoff = min(time.Minute, backoff*2)
		switch code {
		case 401, 403, 404, 405, 422:
			delay = 5 * time.Minute
		case 429, 503:
			delay = time.Minute
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}
