package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	translator "stash-plugins/metadata-translator"
)

func main() {
	// SQLite sidecars and temporary credential files must never be world-readable.
	syscall.Umask(0077)
	var input translator.Input
	if json.NewDecoder(io.LimitReader(os.Stdin, 4<<20)).Decode(&input) != nil {
		write(translator.Reply(nil, &translator.Fault{Code: "invalid_request", Message: "Invalid Raw Plugin input."}))
		return
	}
	var request translator.Request
	if err := json.Unmarshal(input.Args, &request); err != nil {
		write(translator.Reply(nil, &translator.Fault{Code: "invalid_request", Message: "Invalid plugin arguments."}))
		return
	}
	if input.Server.Dir == "" {
		write(translator.Reply(nil, &translator.Fault{Code: "invalid_request", Message: "Stash did not supply a valid server connection."}))
		return
	}
	app, err := translator.Open(filepath.Join(input.Server.Dir, "plugin-data", "metadata-translator"), &translator.Stash{Connection: input.Server})
	if err != nil {
		write(translator.Reply(nil, err))
		return
	}
	defer app.Close()
	if request.Operation == "scene.created" || request.Operation == "tag.created" {
		err = app.OnCreate(request.HookContext.ID.String(), input.Server, request.Operation == "tag.created")
		write(translator.Reply(true, err))
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "wake" {
		time.Sleep(time.Second)
		syscall.Close(3)
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if enabled, e := app.Host.Enabled(ctx); e == nil && enabled {
			app.Kick(ctx)
		}
		return
	}
	app.Progress = func(value float64) { fmt.Fprintf(os.Stderr, "\x01p\x02%g\n", value) }
	data, err := app.Handle(context.Background(), request)
	write(translator.Reply(data, err))
}
func write(response translator.Response) {
	if response.Error != nil {
		fmt.Fprintln(os.Stderr, "Metadata Translator: "+response.Error.Code+": "+response.Error.Message)
	}
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"output": response})
}
