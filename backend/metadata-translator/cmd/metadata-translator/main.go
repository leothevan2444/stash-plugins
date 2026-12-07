package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"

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
	if json.Unmarshal(input.Args, &request) != nil || input.Server.Dir == "" {
		write(translator.Reply(nil, &translator.Fault{Code: "invalid_request", Message: "Stash did not supply a valid server connection."}))
		return
	}
	app, err := translator.Open(filepath.Join(input.Server.Dir, "plugin-data", "metadata-translator"), &translator.Stash{Connection: input.Server})
	if err != nil {
		write(translator.Reply(nil, err))
		return
	}
	defer app.Close()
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
