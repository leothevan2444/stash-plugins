package translator

import (
	"context"
	"database/sql"
	"errors"
)

var errRecoveryPaused = errors.New("automatic worker recovery paused")

const recoveryPausedMessage = "Automatic recovery paused after repeated interrupted workers. Check Stash logs, then use Resume translation queue."

// Native Stash may report FINISHED even when a Raw Plugin process fails. A
// terminal native job with a remaining lease did not complete normal cleanup.
// Persist and fence this streak across processes and simultaneous browser reads.
func (a *App) recordInterruption(ctx context.Context, token string) error {
	return a.transaction(ctx, func(tx *sql.Tx) error {
		var active int
		if err := tx.QueryRow(`SELECT count(*) FROM worker WHERE token=?`, token).Scan(&active); err != nil {
			return err
		}
		if active == 0 {
			return nil
		}
		var previous string
		err := tx.QueryRow(`SELECT value FROM meta WHERE key='worker_interruption_token'`).Scan(&previous)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		if previous == token {
			return nil
		}
		if _, err = tx.Exec(`INSERT INTO meta VALUES('worker_interruptions','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1`); err != nil {
			return err
		}
		_, err = tx.Exec(`INSERT INTO meta VALUES('worker_interruption_token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, token)
		return err
	})
}
func (a *App) guardRecovery(tx *sql.Tx) error {
	var failures int
	err := tx.QueryRow(`SELECT CAST(value AS INTEGER) FROM meta WHERE key='worker_interruptions'`).Scan(&failures)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if failures > 3 {
		return errRecoveryPaused
	}
	return nil
}
func (a *App) resetRecovery() error {
	// Keep the last-token fence so the already-observed interruption is not counted again.
	_, err := a.DB.Exec(`DELETE FROM meta WHERE key='worker_interruptions'`)
	return err
}
