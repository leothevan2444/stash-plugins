package main

import (
	"bytes"
	"os/exec"
	"testing"
)

func TestOutputPercent(t *testing.T) {
	for _, s := range []string{"out_time_us=-1", "out_time_us=N/A", "out_time_ms=42", "progress=end"} {
		if outputPercent(s, 20) != nil {
			t.Fatal(s)
		}
	}
	if outputPercent("out_time_us=12", 0) != nil {
		t.Fatal("unknown duration")
	}
	for s, want := range map[string]int{"out_time_us=0": 0, "out_time_us=12600000": 63, "out_time_us=21000000": 99} {
		if p := outputPercent(s, 20); p == nil || *p != want {
			t.Fatal(s, p)
		}
	}
}

func TestExtractionProgress(t *testing.T) {
	a := testApp(t)
	j := Job{ID: "sample", Status: "preparing", Active: true}
	a.exec("INSERT INTO jobs(id,scene,file,body,due) VALUES('sample','1','1',?,123)", encode(j))
	var out bytes.Buffer
	a.queue = newQueueProgress([]workItem{{job: j}}, &out)
	cmd := exec.Command("sh", "-c", "echo out_time_us=12600000; echo out_time_us=23000000; exit 1")
	if a.runExtraction(cmd, &j, 20) == nil || j.ExtractSeconds <= 0 || *j.ExtractPercent != 99 {
		t.Fatal(j)
	}
	if out.String() != "\x01p\x020.00\n\x01p\x020.56\n\x01p\x020.89\n" {
		t.Fatalf("unexpected extraction progress: %q", out.String())
	}
	sample := a.get(j.ID)
	if sample.ExtractPercent == nil || *sample.ExtractPercent != 63 || sample.ExtractSeconds <= 0 {
		t.Fatal(sample)
	}
	a.exec("UPDATE jobs SET cancel=1,due=0")
	j.ExtractPercent = nil
	out.Reset()
	a.queue = newQueueProgress([]workItem{{job: j}}, &out)
	if err := a.runExtraction(exec.Command("echo", "out_time_us=8000000"), &j, 20); err != nil || *j.ExtractPercent != 100 {
		t.Fatal(j, err)
	}
	if out.String() != "\x01p\x020.00\n\x01p\x020.36\n\x01p\x020.90\n" {
		t.Fatalf("unexpected extraction progress: %q", out.String())
	}
	var due int
	if err := a.db.QueryRow("SELECT due FROM jobs").Scan(&due); err != nil || due != 0 {
		t.Fatal(due, err)
	}
	sample = a.get(j.ID)
	if !sample.Cancel || *sample.ExtractPercent != 63 {
		t.Fatal(sample)
	}
}
