package main

import (
	"bytes"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
)

func TestQueueProgress(t *testing.T) {
	var out bytes.Buffer
	q := newQueueProgress([]workItem{{job: Job{ID: "a"}}, {job: Job{ID: "b"}}}, &out)
	q.update("a", extractionWeight)
	q.update("a", 40)
	q.update("unknown", 100)
	input := q.uploadReader("a", strings.NewReader("abcd"), 4)
	io.CopyN(io.Discard, input, 2)
	io.Copy(io.Discard, input)
	q.update("a", 100)
	q.update("b", 100)
	want := "\x01p\x020.00\n\x01p\x020.45\n\x01p\x020.47\n\x01p\x020.49\n\x01p\x020.50\n\x01p\x021.00\n"
	if out.String() != want {
		t.Fatalf("%q", out.String())
	}
}

func TestUploadOnlyProgress(t *testing.T) {
	var out bytes.Buffer
	q := newQueueProgress([]workItem{{job: Job{ID: "a"}}}, &out)
	input := q.uploadReader("a", strings.NewReader("abcd"), 4)
	io.CopyN(io.Discard, input, 2)
	io.Copy(io.Discard, input)
	if out.String() != "\x01p\x020.00\n\x01p\x020.49\n\x01p\x020.99\n" {
		t.Fatalf("%q", out.String())
	}
}

func TestParallelQueueProgress(t *testing.T) {
	var out bytes.Buffer
	work := make([]workItem, 5)
	for i := range work {
		work[i].job.ID = fmt.Sprint(i)
	}
	q := newQueueProgress(work, &out)
	var wg sync.WaitGroup
	for _, item := range work {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i <= 100; i++ {
				q.update(item.job.ID, i)
			}
		}()
	}
	wg.Wait()
	for i := 0; i <= 100; i++ {
		if line, _ := out.ReadString('\n'); line != fmt.Sprintf("\x01p\x02%.2f\n", float64(i)/100) {
			t.Fatalf("step %d: %q", i, line)
		}
	}
	if out.Len() != 0 {
		t.Fatal("duplicate progress")
	}
}
