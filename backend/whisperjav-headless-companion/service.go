package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// The child receives the Stash session through stdin, never argv or the database.
type timerInput struct {
	Dir, Base string
	Cookie    *http.Cookie
}

func (a *App) timerLock() *os.File {
	f, err := os.OpenFile(filepath.Join(a.dir, "timer.lock"), os.O_CREATE|os.O_RDWR, 0600)
	check(err, "storage")
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if err == syscall.EWOULDBLOCK {
			return nil
		}
		fail("storage")
	}
	return f
}

// A broken timer must not block scene creation or other plugin actions.
func (a *App) tryTimer() (ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
	}()
	a.ensureTimer()
	return true
}

func (a *App) timerEnabled() bool {
	return a.value("timer_enabled") != "0"
}

// Only a cold hook needs this read. Do not wait on a writer or run migrations.
func (a *App) hookEnabled() bool {
	path := filepath.Join(a.dir, "companion.sqlite")
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return true
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=busy_timeout(0)"}
	db, err := sql.Open("sqlite", u.String())
	check(err, "storage")
	defer db.Close()
	var value string
	err = db.QueryRow("SELECT v FROM kv WHERE k='timer_enabled'").Scan(&value)
	return err == sql.ErrNoRows || (err == nil && value != "0")
}

func (a *App) ensureTimer() {
	if a.db == nil {
		check(os.MkdirAll(a.dir, 0700), "storage")
	} else if !a.timerEnabled() {
		return
	}
	lock := a.timerLock()
	if lock == nil {
		return
	}
	defer lock.Close()
	if a.db == nil && !a.hookEnabled() {
		return
	}
	exe, err := os.Executable()
	check(err, "timer")
	cmd := exec.Command(exe, "timer")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	reader, writer, err := os.Pipe()
	check(err, "timer")
	defer reader.Close()
	defer writer.Close()
	cmd.Stdin = reader
	cmd.ExtraFiles = []*os.File{lock}
	check(cmd.Start(), "timer")
	check(json.NewEncoder(writer).Encode(timerInput{a.dir, a.base, a.cookie}), "timer")
	check(cmd.Process.Release(), "timer")
}

func (a *App) timerStatus() M {
	lock := a.timerLock()
	running := lock == nil
	if lock != nil {
		lock.Close()
	}
	last, _ := strconv.ParseInt(a.value("timer_last"), 10, 64)
	return M{"Mode": a.value("stream_mode"), "ImportProblem": a.value("ingest_problem"), "Enabled": a.timerEnabled(), "Running": running, "Internal": last, "Healthy": running && last > 0 && now()-last <= 90}
}

func runTimer() {
	// File descriptor 3 is the inherited singleton lock.
	lock := os.NewFile(3, "timer.lock")
	if lock == nil {
		return
	}
	defer lock.Close()
	if syscall.Flock(3, syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return
	}
	syscall.CloseOnExec(3)
	var in timerInput
	if json.NewDecoder(os.Stdin).Decode(&in) != nil {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	self, err := os.Stat("/proc/self/exe")
	if err != nil {
		return
	}
	a := &App{wake: make(chan struct{}, 1), dir: in.Dir, base: in.Base, cookie: in.Cookie}
	a.open()
	defer a.db.Close()
	defer a.stopStream()
	a.set("timer_last", "0")
	a.set("stream_mode", "idle")
	a.refreshRemote()
	var next time.Time
	failures := 0
	for a.timerEnabled() {
		disk, err := os.Stat(exe)
		if err != nil || !os.SameFile(self, disk) {
			return
		}
		if time.Now().After(next) {
			keep, healthy := a.timerTick()
			if !keep {
				return
			}
			delay := 30 * time.Second
			if healthy {
				if a.hasWork() {
					delay = 5 * time.Second
				}
				failures = 0
			} else {
				// Keep the singleton lock during transient failures, including bulk imports.
				if failures >= 3 {
					return
				}
				delay = [...]time.Duration{5, 15, 30}[failures] * time.Second
				failures++
			}
			next = time.Now().Add(delay)
		}
		select {
		case <-a.wake:
			if failures == 0 {
				next = time.Now()
			}
		case <-time.After(time.Second):
		}
		if failures == 0 && time.Until(next) > 5*time.Second && a.hasWork() {
			next = time.Now()
		}
	}
}

func (a *App) timerTick() (keep, healthy bool) {
	defer func() {
		if e := recover(); e != nil {
			keep, healthy = true, false
		}
	}()
	var result struct {
		Plugins []struct {
			ID      string
			Enabled bool
		}
	}
	a.gql("{plugins{id enabled}}", nil, &result)
	for _, p := range result.Plugins {
		if p.ID == plugin && p.Enabled && a.timerEnabled() {
			// The service outlives individual settings edits and credential changes.
			a.loadSettings()
			a.updateStream()
			mode := a.streamMode()
			if mode == "polling" {
				a.refreshRemote()
			}
			if old := a.value("stream_mode"); old != mode {
				if old == "live" && mode == "idle" {
					a.refreshRemote()
				}
				a.set("stream_mode", mode)
			}
			a.syncProgress()
			a.importScenes()
			a.set("timer_last", strconv.FormatInt(now(), 10))
			return true, true
		}
	}
	return false, false
}

func (a *App) hasWork() bool {
	var work bool
	check(a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM jobs WHERE due IS NOT NULL) OR EXISTS(SELECT 1 FROM kv WHERE k GLOB 'ingest:*')").Scan(&work), "storage")
	return work
}
