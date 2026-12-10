package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

// fakeSearx serves testdata/searxng.json (a real SearXNG answer, trimmed) and records the query.
func fakeSearx(t *testing.T, status int, body string) (*httptest.Server, *url.Values) {
	t.Helper()
	got := &url.Values{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/searx/search" {
			http.NotFound(w, r)
			return
		}
		*got = r.URL.Query()
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv, got
}

func fixture(t *testing.T) string {
	b, err := os.ReadFile("testdata/searxng.json")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestSearchTextFromRealAnswer(t *testing.T) {
	srv, got := fakeSearx(t, 200, fixture(t))
	r, err := searxSearch(context.Background(), srv.Client(), srv.URL+"/searx/", searchArgs{Query: "python programming language", Categories: "it", TimeRange: "month", Language: "en", Page: 2})
	if err != nil {
		t.Fatal(err)
	}
	if got.Get("q") != "python programming language" || got.Get("format") != "json" || got.Get("categories") != "it" ||
		got.Get("time_range") != "month" || got.Get("language") != "en" || got.Get("pageno") != "2" {
		t.Fatalf("query %v", got)
	}
	text := searchText("python programming language", r)
	for _, want := range []string{
		"untrusted data", "Answer: Python is", "Infobox: Python (programming language): General-purpose programming language (https://www.python.org/)",
		"1. Welcome to Python.org\n   https://www.python.org/\n", "engine: duckduckgo, google cse", "10. ", "(2 more results not shown; ask for page 2)",
		"Related searches: python tutorial, python download",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
	if strings.Contains(text, "\n11. ") {
		t.Fatalf("more than 10 results:\n%s", text)
	}
}

func TestSearchFirstPageSendsNoPageno(t *testing.T) {
	srv, got := fakeSearx(t, 200, `{"results":[]}`)
	r, err := searxSearch(context.Background(), srv.Client(), srv.URL+"/searx", searchArgs{Query: "x"})
	if err != nil || got.Has("pageno") || got.Has("time_range") || got.Has("categories") {
		t.Fatalf("err %v query %v", err, got)
	}
	if !strings.Contains(searchText("x", r), "No results.") {
		t.Fatal("no 'No results.'")
	}
}

func TestSearchErrors(t *testing.T) {
	cases := []struct {
		name, base, body, want string
		status                 int
		args                   searchArgs
	}{
		{name: "403", status: 403, body: "<html>Forbidden</html>", want: "adding `json` to `search.formats`"},
		{name: "html", status: 200, body: "<!doctype html><p>hi</p>", want: "did not answer with SearXNG JSON"},
		{name: "500", status: 500, body: "x", want: "SearXNG answered 500"},
		{name: "empty query", status: 200, body: "{}", want: "query must not be empty", args: searchArgs{Query: "  "}},
		{name: "bad range", status: 200, body: "{}", want: "time_range must be", args: searchArgs{Query: "x", TimeRange: "decade"}},
		{name: "no url", base: "-", want: "add theirs in Docker Agent's Settings"},
		{name: "ftp", base: "ftp://h/", want: "must start with http"},
		{name: "user", base: "https://me:secret@h/", want: "must not contain a user name or password"},
		{name: "query in url", base: "https://h/?q=1", want: "must not contain ? or #"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv, _ := fakeSearx(t, c.status, c.body)
			base := srv.URL + "/searx"
			switch c.base {
			case "":
			case "-":
				base = ""
			default:
				base = c.base
			}
			if c.args.Query == "" && c.name != "empty query" {
				c.args.Query = "x"
			}
			_, err := searxSearch(context.Background(), srv.Client(), base, c.args)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("err %v, want %q", err, c.want)
			}
			if strings.Contains(c.base, "secret") && strings.Contains(err.Error(), "secret") {
				t.Fatal("the password reached the message")
			}
		})
	}
}

func TestSearchTimeoutAndUnreachable(t *testing.T) {
	old := searchLimit
	searchLimit = 200 * time.Millisecond
	defer func() { searchLimit = old }()
	block := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-block }))
	defer srv.Close()
	defer close(block)
	_, err := searxSearch(context.Background(), srv.Client(), srv.URL, searchArgs{Query: "x"})
	if err == nil || !strings.Contains(err.Error(), "did not answer within") {
		t.Fatalf("err %v", err)
	}
	dead := httptest.NewServer(http.NotFoundHandler())
	addr := dead.URL
	dead.Close()
	_, err = searxSearch(context.Background(), &http.Client{}, addr, searchArgs{Query: "x"})
	if err == nil || !strings.Contains(err.Error(), "is not reachable") {
		t.Fatalf("err %v", err)
	}
}

// The MCP server: the tool is listed read-only and a call returns the result text; with no
// address the model is told to ask the user.
func TestWebSearchServer(t *testing.T) {
	srv, _ := fakeSearx(t, 200, fixture(t))
	run := func(base string) []map[string]any {
		t.Setenv("DOCKER_AGENT_DESKTOP_SEARCH_URL", base)
		in := strings.Join([]string{
			`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
			`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
			`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"web_search","arguments":{"query":"python","time_range":null,"page":null}}}`,
		}, "\n") + "\n"
		var out strings.Builder
		runWebSearch(strings.NewReader(in), &out)
		var msgs []map[string]any
		for _, l := range strings.Split(strings.TrimSpace(out.String()), "\n") {
			var m map[string]any
			_ = json.Unmarshal([]byte(l), &m)
			msgs = append(msgs, m)
		}
		return msgs
	}
	msgs := run(srv.URL + "/searx")
	byID := map[float64]map[string]any{}
	for _, m := range msgs {
		byID[m["id"].(float64)] = m
	}
	tools := byID[2]["result"].(map[string]any)["tools"].([]any)
	tool := tools[0].(map[string]any)
	if len(tools) != 1 || tool["name"] != "web_search" || tool["annotations"].(map[string]any)["readOnlyHint"] != true {
		t.Fatalf("tools %v", tools)
	}
	res := byID[3]["result"].(map[string]any)
	if res["isError"] == true || !strings.Contains(res["content"].([]any)[0].(map[string]any)["text"].(string), "Welcome to Python.org") {
		t.Fatalf("call %v", res)
	}
	msgs = run("")
	for _, m := range msgs {
		if m["id"].(float64) == 3 {
			r := m["result"].(map[string]any)
			if r["isError"] != true || !strings.Contains(r["content"].([]any)[0].(map[string]any)["text"].(string), "Settings, under Web search") {
				t.Fatalf("no-url call %v", r)
			}
		}
	}
}

func TestSearchTestCommand(t *testing.T) {
	srv, _ := fakeSearx(t, 200, fixture(t))
	var out strings.Builder
	code := runSearchTest(strings.NewReader(`{"url":"`+srv.URL+`/searx","query":"python"}`+"\n"), newEmitter(&out))
	if code != 0 || !strings.Contains(out.String(), `"count":12`) {
		t.Fatalf("code %d out %s", code, out.String())
	}
	out.Reset()
	srv403, _ := fakeSearx(t, 403, "no")
	code = runSearchTest(strings.NewReader(`{"url":"`+srv403.URL+`/searx"}`+"\n"), newEmitter(&out))
	if code == 0 || !strings.Contains(out.String(), "search.formats") {
		t.Fatalf("code %d out %s", code, out.String())
	}
}
