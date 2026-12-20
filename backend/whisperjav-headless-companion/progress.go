package main

import (
	"bufio"
	"io"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Count active work across upload retries and individual subtitle sync calls.
func measure(total *float64) func() {
	start := time.Now()
	return func() { *total += time.Since(start).Seconds() }
}

func outputPercent(line string, duration float64) *int {
	raw, ok := strings.CutPrefix(line, "out_time_us=")
	if !ok || duration <= 0 {
		return nil
	}
	us, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || us < 0 {
		return nil
	}
	// Container duration can differ from the selected audio stream.
	percent := int(min(99.0, float64(us)/1e4/duration))
	return &percent
}

func (a *App) runExtraction(cmd *exec.Cmd, j *Job, duration float64) error {
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	start := time.Now()
	defer func() { j.ExtractSeconds = time.Since(start).Seconds() }()
	if err := cmd.Start(); err != nil {
		return err
	}
	var last time.Time
	scanner := bufio.NewScanner(out)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "out_time_us=") {
			continue
		}
		if p := outputPercent(line, duration); p != nil && (j.ExtractPercent == nil || *p > *j.ExtractPercent) {
			j.ExtractPercent = p
			a.queue.update(j.ID, *p*extractionWeight/100)
		}
		if time.Since(last) < time.Second {
			continue
		}
		last = time.Now()
		// Telemetry must not reschedule the job or overwrite a concurrent cancellation.
		// A missed sample is harmless. The normal job save persists the final result.
		_, _ = a.db.Exec(`UPDATE jobs SET body=json_set(body,'$.ExtractSeconds',?,'$.ExtractPercent',?)
 WHERE id=? AND cancel=0 AND json_extract(body,'$.Status')='preparing'`, time.Since(start).Seconds(), j.ExtractPercent, j.ID)
	}
	if scanner.Err() != nil {
		_, _ = io.Copy(io.Discard, out)
	}
	if err := cmd.Wait(); err != nil {
		return err
	}
	done := 100
	j.ExtractPercent = &done
	a.queue.update(j.ID, extractionWeight)
	return nil
}
