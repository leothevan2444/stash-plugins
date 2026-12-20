package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var langCode = regexp.MustCompile("^[a-z]{2,3}$")

func (a *App) cache(job, artifact string) string {
	return filepath.Join(a.dir, "artifacts", job+"-"+artifact)
}
func (a *App) syncOne(j *Job, x *Artifact, replace bool) bool {
	release := a.tryLock(lockKey("file", j.File))
	if release == nil {
		return false
	}
	defer release()
	a.deliverArtifact(j, x, replace)
	return true
}

func (a *App) deliverArtifact(j *Job, x *Artifact, replace bool) {
	defer measure(&j.SyncSeconds)()
	defer func() {
		if e := recover(); e != nil {
			x.State = "error"
			x.Problem = safe(e)
		}
	}()
	x.Problem = ""
	cache := a.cache(j.ID, x.ID)
	var data []byte
	if x.Hash == "" {
		data = a.request("GET", "/api/v1/tasks/"+j.RemoteID+"/artifacts/"+x.ID, nil, "", "", 0, maxSub)
		if int64(len(data)) != x.Size {
			fail("response")
		}
		validate(data, x.Format)
		check(os.WriteFile(cache, data, 0600), "storage")
		x.Hash = digest(data)
	} else {
		data = read(cache)
		if digest(data) != x.Hash {
			fail("changed")
		}
	}
	m := a.media(j.Scene, j.File, false)
	if m.Stamp != j.Stamp {
		fail("changed")
	}
	name := stem(filepath.Base(m.File.Path)) + "." + x.Language + "." + x.Format
	target := m.path(name)
	if a.get(j.ID).Cancel {
		fail("canceled")
	}
	exists := false
	for _, c := range m.Subs {
		if c.Language != x.Language {
			continue
		}
		if c.Name == name && c.Hash == x.Hash {
			exists = true
			continue
		}
		if !replace || x.Existing != c.Hash || c.Name != name || c.Hash == "" {
			x.State = "conflict"
			x.Existing = c.Hash
			x.Replaceable = c.Name == name && c.Hash != ""
			return
		}
	}
	if !exists {
		if x.State == "scanning" {
			fail("changed")
		}
		publish(a, target, data, x, replace)
	}
	// Do not attribute an identical pre-existing external file to a new task.
	if !exists || x.State == "scanning" {
		a.recordSource(j.File, *x)
	}
	if !m.Primary {
		x.State = "written"
		return
	}
	if exists && a.playable(m, *x) {
		x.State = "synced"
		return
	}
	if x.State == "scanning" && x.Scan != "" {
		var out struct{ FindJob *struct{ Status string } }
		a.gql(`query($input:FindJobInput!){findJob(input:$input){status}}`, M{"input": M{"id": x.Scan}}, &out)
		if out.FindJob != nil && strings.Contains("|RUNNING|READY|QUEUED|STOPPING|", "|"+out.FindJob.Status+"|") {
			return
		}
		if now()-x.Scanned < 20 {
			return
		}
		fail("scan")
	}
	x.Scan = a.scan(target)
	x.Scanned = now()
	x.State = "scanning"
}

// Link publishes a complete file without ever replacing an existing path.
func publish(a *App, target string, data []byte, x *Artifact, replace bool) {
	f, e := os.CreateTemp(filepath.Dir(target), ".wj-*")
	check(e, "readonly")
	tmp := f.Name()
	defer os.Remove(tmp)
	defer f.Close()
	_, e = f.Write(data)
	check(e, "readonly")
	check(f.Sync(), "readonly")
	check(f.Close(), "readonly")
	if replace {
		b := read(target)
		if digest(b) != x.Existing {
			fail("changed")
		}
		a.backup(b, Caption{Hash: x.Existing, Format: x.Format})
		if digest(read(target)) != x.Existing {
			fail("changed")
		}
		check(os.Rename(tmp, target), "readonly")
	} else {
		check(os.Link(tmp, target), "readonly")
	}
}
