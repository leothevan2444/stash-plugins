package main

import (
	"fmt"
	"io"
	"sync"
)

const extractionWeight = 90

// Each input has equal weight in one native worker. Remote processing outlives
// this worker and has its own progress in the plugin's task list.
type queueProgress struct {
	mu    sync.Mutex
	out   io.Writer
	items map[string]int
	last  int
}

func newQueueProgress(work []workItem, out io.Writer) *queueProgress {
	q := &queueProgress{items: make(map[string]int), out: out, last: -1}
	for _, item := range work {
		q.items[item.job.ID] = 0
	}
	if len(work) > 0 {
		q.update(work[0].job.ID, 0)
	}
	return q
}

func (q *queueProgress) update(id string, percent int) {
	if q == nil {
		return
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if prev, ok := q.items[id]; !ok || percent < prev {
		return
	}
	q.items[id] = percent
	total := 0
	for _, p := range q.items {
		total += p
	}
	// Emit only whole percentage changes to bound Stash queue notifications.
	if avg := total / len(q.items); avg > q.last {
		q.last = avg
		fmt.Fprintf(q.out, "\x01p\x02%.2f\n", float64(avg)/100)
	}
}

// Track bytes read by the HTTP transport without buffering the file. Leave
// the final percent for the response and local bookkeeping.
type uploadReader struct {
	io.Reader
	queue      *queueProgress
	id         string
	size, sent int64
	start      int
}

func (r *uploadReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	if n > 0 && r.size > 0 {
		r.sent += int64(n)
		r.queue.update(r.id, r.start+int(min(r.sent, r.size)*int64(99-r.start)/r.size))
	}
	return n, err
}

// Translation and upload retries start at zero because they skip FFmpeg.
func (q *queueProgress) uploadReader(id string, file io.Reader, size int64) io.Reader {
	if q == nil {
		return file
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	return &uploadReader{Reader: file, queue: q, id: id, size: size, start: q.items[id]}
}
