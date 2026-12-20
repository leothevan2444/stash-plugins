package main

import (
	"bytes"
	"regexp"
	"strconv"
	"strings"
)

type Line struct {
	Start, End float64
	Text       string
	from, to   int
}
type Edit struct {
	Index int
	Text  string
}

var separator = regexp.MustCompile(`\r?\n(?:[ \t]*\r?\n)+`)
var timing = regexp.MustCompile(`^(?:([0-9]{2,}):)?([0-5]\d):([0-5]\d)[,.](\d{3})[ \t]+-->[ \t]+(?:([0-9]{2,}):)?([0-5]\d):([0-5]\d)[,.](\d{3})(?:[ \t].*)?$`)

func seconds(parts []string) float64 {
	result := 0.0
	for i, factor := range []float64{3600, 60, 1, .001} {
		if parts[i] == "" {
			continue
		}
		n, e := strconv.ParseUint(parts[i], 10, 32)
		check(e, "subtitle")
		result += float64(n) * factor
	}
	return result
}

// Keep byte ranges for cue bodies only. IDs, settings, comments and delimiters
// stay byte-for-byte intact when a different cue is edited.
func parseLines(data []byte) []Line {
	var lines []Line
	start := 0
	for start < len(data) {
		end, next := len(data), len(data)
		if loc := separator.FindIndex(data[start:]); loc != nil {
			end = start + loc[0]
			next = start + loc[1]
		}
		block := bytes.TrimRight(data[start:end], "\r\n")
		offset := start
		start = next
		for n := 0; n < 2; n++ {
			k := bytes.IndexByte(block, '\n')
			if k < 0 {
				break
			}
			head := strings.TrimPrefix(strings.TrimSpace(string(block[:k])), "\ufeff")
			if head == "WEBVTT" || strings.HasPrefix(head, "WEBVTT ") || head == "NOTE" || strings.HasPrefix(head, "NOTE ") || head == "STYLE" || head == "REGION" {
				break
			}
			block = block[k+1:]
			offset += k + 1
			match := timing.FindStringSubmatch(head)
			if match == nil {
				continue
			}
			from, to := seconds(match[1:5]), seconds(match[5:])
			if to <= from || (len(lines) > 0 && from < lines[len(lines)-1].Start) {
				fail("subtitle_order")
			}
			lines = append(lines, Line{from, to, strings.ReplaceAll(string(block), "\r\n", "\n"), offset, offset + len(block)})
			break
		}
	}
	if len(lines) == 0 {
		fail("subtitle")
	}
	return lines
}

func rewrite(data []byte, lines []Line, edits []Edit) []byte {
	if len(edits) == 0 {
		fail("input")
	}
	var out bytes.Buffer
	pos := 0
	for _, edit := range edits {
		if edit.Index < 0 || edit.Index >= len(lines) {
			fail("input")
		}
		line := lines[edit.Index]
		if line.from < pos || strings.ContainsAny(edit.Text, "\r\x00") || strings.Contains(edit.Text, "-->") {
			fail("cue_text")
		}
		for _, row := range strings.Split(edit.Text, "\n") {
			if strings.TrimSpace(row) == "" {
				fail("cue_text")
			}
		}
		out.Write(data[pos:line.from])
		text := edit.Text
		if line.from >= 2 && data[line.from-2] == '\r' {
			text = strings.ReplaceAll(text, "\n", "\r\n")
		}
		out.WriteString(text)
		pos = line.to
	}
	out.Write(data[pos:])
	if out.Len() > maxSub {
		fail("limit")
	}
	return out.Bytes()
}

func (a *App) subtitles(p Payload, save bool) any {
	if save {
		if p.File == "" {
			p.File = a.media(p.Scene, "", false).File.ID
		}
		defer a.lock(lockKey("file", p.File))()
	}
	m := a.media(p.Scene, p.File, false)
	c := m.sub(p.Source, p.Hash)
	path := m.path(c.Name)
	data := read(path)
	if digest(data) != p.Hash {
		fail("changed")
	}
	validate(data, c.Format)
	lines := parseLines(data)
	if !save {
		return M{"Lines": lines, "Stamp": m.Stamp}
	}
	if m.Stamp == "" || m.Stamp != p.Stamp {
		fail("changed")
	}
	updated := rewrite(data, lines, p.Edits)
	hash := digest(updated)
	if hash == p.Hash {
		return M{"Hash": hash}
	}
	publish(a, path, updated, &Artifact{Format: c.Format, Existing: c.Hash}, true)
	a.exec(`UPDATE subtitle_sources SET hash=?,role=CASE WHEN role IN ('original','translation') THEN role||'_edited' ELSE role END
 WHERE file=? AND language=? AND format=? AND hash=?`, hash, m.File.ID, c.Language, c.Format, c.Hash)
	return M{"Hash": hash, "Warning": a.afterEditScan(path)}
}

// The rename has committed. A failed scan must not prompt another write.
func (a *App) afterEditScan(path string) (warning string) {
	defer func() {
		if err := recover(); err != nil {
			warning = "edit_scan"
		}
	}()
	a.scan(path)
	return ""
}
