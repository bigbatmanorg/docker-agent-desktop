package main

// A minimal MCP server over stdio (newline-delimited JSON-RPC 2.0), standard library only, for
// Docker Agent's own MCP servers (`docker-agent-desktop-bridge agent-tools`, `web-search`, `instruction-tools`; roadmap 0.8).
// It answers initialize, ping, tools/list and tools/call; notifications are accepted and ignored.

import (
	"bufio"
	"encoding/json"
	"io"
	"sync"
)

// mcpTool is one tool the server offers. Call returns the text result, or an error whose text the
// model sees as a tool error (isError).
type mcpTool struct {
	Name        string
	Description string
	Schema      map[string]any
	ReadOnly    bool
	Call        func(args json.RawMessage) (string, error)
}

type mcpServer struct {
	name  string
	tools func() []mcpTool
	mu    sync.Mutex
	w     io.Writer
	wg    sync.WaitGroup
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

const mcpProtocol = "2025-06-18"

func (s *mcpServer) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.w.Write(append(b, '\n'))
}

func (s *mcpServer) reply(id json.RawMessage, result any) {
	s.send(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func (s *mcpServer) replyError(id json.RawMessage, code int, msg string) {
	s.send(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
}

// serve reads requests until r ends. Tool calls run concurrently; serve waits for them.
func (s *mcpServer) serve(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 16<<20)
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal(line, &req); err != nil {
			s.replyError(json.RawMessage("null"), -32700, "parse error")
			continue
		}
		if len(req.ID) == 0 { // a notification
			continue
		}
		s.handle(req)
	}
	s.wg.Wait()
}

func (s *mcpServer) handle(req rpcRequest) {
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		v := p.ProtocolVersion
		if v == "" {
			v = mcpProtocol
		}
		s.reply(req.ID, map[string]any{
			"protocolVersion": v,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": s.name, "version": version},
		})
	case "ping":
		s.reply(req.ID, map[string]any{})
	case "tools/list":
		list := []map[string]any{}
		for _, t := range s.tools() {
			entry := map[string]any{"name": t.Name, "description": t.Description, "inputSchema": t.Schema}
			if t.ReadOnly {
				entry["annotations"] = map[string]any{"readOnlyHint": true}
			}
			list = append(list, entry)
		}
		s.reply(req.ID, map[string]any{"tools": list})
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			s.replyError(req.ID, -32602, "invalid params")
			return
		}
		var tool *mcpTool
		for _, t := range s.tools() {
			if t.Name == p.Name {
				t := t
				tool = &t
				break
			}
		}
		if tool == nil {
			s.replyError(req.ID, -32602, "unknown tool "+p.Name)
			return
		}
		if len(p.Arguments) == 0 || string(p.Arguments) == "null" {
			p.Arguments = json.RawMessage("{}")
		}
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			text, err := tool.Call(p.Arguments)
			if err != nil {
				s.reply(req.ID, map[string]any{"content": []any{map[string]any{"type": "text", "text": err.Error()}}, "isError": true})
				return
			}
			s.reply(req.ID, map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}})
		}()
	default:
		s.replyError(req.ID, -32601, "method not found: "+req.Method)
	}
}

// schema builds a JSON Schema of type object: props maps a name to {type, description}; required
// lists the names that must be given.
func schema(props map[string][2]string, required ...string) map[string]any {
	p := map[string]any{}
	for name, td := range props {
		p[name] = map[string]any{"type": td[0], "description": td[1]}
	}
	s := map[string]any{"type": "object", "properties": p}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}
