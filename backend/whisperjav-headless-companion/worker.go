package main

type workItem struct {
	job  Job
	plan Plan
}

func (j Job) needsExtraction() bool {
	return !j.Cancel && j.RemoteID == "" && j.Status != "uploading" && (j.Mode == "generate" || j.Mode == "both")
}

// Select a bounded group under the process-wide worker lock. Admit in order so
// each choice sees the latest batch turn and remaining capacity. Never bypass
// a higher-priority cancellation, upload retry or subtitle-only operation.
func (a *App) claimWork() []workItem {
	var work []workItem
	var selected []string
	for len(work) < a.cfg.ExtractionConcurrency {
		id := a.nextJob(selected...)
		if id == "" {
			break
		}
		j := a.get(id)
		audio := j.needsExtraction()
		if len(work) > 0 && !audio {
			break
		}
		var plan Plan
		if j.Batch != "" {
			var ok bool
			plan, ok = a.admit(j)
			if !ok {
				break
			}
		}
		work = append(work, workItem{j, plan})
		if !audio {
			break
		}
		selected = append(selected, id)
	}
	return work
}

func (a *App) runWork(work []workItem) bool {
	if len(work) == 0 {
		return false
	}
	run := func(item workItem) bool {
		worked := a.process(item.job.ID, item.plan, false)
		a.queue.update(item.job.ID, 100)
		return worked
	}
	if len(work) == 1 {
		return run(work[0])
	}
	// Job failures are recorded by process. Propagate unexpected storage errors
	// to the native caller only after all siblings have released their resources.
	done := make(chan any, len(work))
	for _, item := range work {
		go func() {
			defer func() { done <- recover() }()
			run(item)
		}()
	}
	var first any
	for range work {
		if err := <-done; err != nil && first == nil {
			first = err
		}
	}
	if first != nil {
		panic(first)
	}
	return true
}
