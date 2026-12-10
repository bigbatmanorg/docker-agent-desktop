package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

// Limits of `docker-agent-desktop-bridge list-models` (roadmap 0.5, milestone 1).
var (
	listModelsTimeout       = 10 * time.Second
	listModelsMaxBody int64 = 1 << 20
)

// runtimeGOOS lets tests take the Windows branch of the credentials check.
var runtimeGOOS = runtime.GOOS

var envVarName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// listReq is the one JSON line of `docker-agent-desktop-bridge list-models`.
type listReq struct {
	BaseURL string  `json:"baseUrl"`
	KeyVar  *string `json:"keyVar"`
	EnvFile string  `json:"envFile"`
	// A key typed but not saved yet ("Test" in the provider form); only on stdin.
	Key string `json:"key"`
	// The list API (milestone 23): "" or "openai" (GET <base>/models), "anthropic"
	// (GET <base>/v1/models), "google" (GET <base>/v1beta/models).
	API string `json:"api"`
	// A shorter timeout in milliseconds (local server discovery); 0 or more than 10 s means 10 s.
	TimeoutMs int `json:"timeoutMs"`
	// A model: send one request of at most one output token instead of listing ("Test with a
	// request"; it may cost money, so only on the user's click).
	Request string `json:"request"`
	// "aws" or "gcp": say whether the computer has that cloud login (no network, no secret read).
	Credentials string `json:"credentials"`
	Profile     string `json:"profile"`
}

// runListModels implements `docker-agent-desktop-bridge list-models`: one JSON line on stdin (listReq). It lists the
// endpoint's models and prints {"event":"models","ids":[...]}, or with "request" sends one short
// request and prints {"event":"answered"}, or with "credentials" prints
// {"event":"credentials","found":bool,"source":"..."}; an error event otherwise. With keyVar the key
// is read from envFile here and sent only to baseUrl's host; it never reaches stdout.
func runListModels(stdin io.Reader, out *emitter) int {
	var req listReq
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("list-models: %v", err)
	}
	if req.Credentials != "" {
		found, source, err := cloudCredentials(req.Credentials, req.Profile)
		if err != nil {
			return out.fail("%v", err)
		}
		out.emit(map[string]any{"event": "credentials", "found": found, "source": source})
		return 0
	}
	if req.Request != "" {
		if err := testRequest(req); err != nil {
			return out.fail("%v", err)
		}
		out.emit(map[string]any{"event": "answered", "model": req.Request})
		return 0
	}
	ids, err := listModelsAPI(req)
	if err != nil {
		return out.fail("%v", err)
	}
	out.emit(map[string]any{"event": "models", "ids": ids})
	return 0
}

// listModels is the OpenAI-compatible listing (kept for callers and tests from 0.5).
func listModels(baseURL string, keyVar *string, envFile, typedKey string) ([]string, error) {
	return listModelsAPI(listReq{BaseURL: baseURL, KeyVar: keyVar, EnvFile: envFile, Key: typedKey})
}

// endpointCall is one checked request to a provider: the base URL, the key and the timeout.
type endpointCall struct {
	base    *url.URL
	key     string
	api     string
	timeout time.Duration
}

func prepareCall(req listReq) (*endpointCall, error) {
	base, err := url.Parse(strings.TrimRight(strings.TrimSpace(req.BaseURL), "/"))
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Host == "" {
		return nil, errors.New("the endpoint URL must be an http or https address")
	}
	if base.User != nil {
		return nil, errors.New("the endpoint URL must not contain credentials")
	}
	switch req.API {
	case "", "openai", "anthropic", "google":
	default:
		return nil, fmt.Errorf("unknown list API %q", req.API)
	}
	key := req.Key
	if strings.ContainsAny(key, "\r\n") {
		return nil, errors.New("the key must be one line")
	}
	if key == "" && req.KeyVar != nil && *req.KeyVar != "" {
		if !envVarName.MatchString(*req.KeyVar) {
			return nil, errors.New("invalid key variable name")
		}
		if req.EnvFile != "" {
			key, err = readEnvValue(req.EnvFile, *req.KeyVar)
		} else {
			err = fmt.Errorf("no saved key %s", *req.KeyVar)
		}
		// docker-agent also takes a catalog key from the environment (Docker Agent's providers screen says
		// "key from environment"); the value stays in this process like a saved one.
		if err != nil {
			if v := os.Getenv(*req.KeyVar); v != "" && !strings.ContainsAny(v, "\r\n") {
				key, err = v, nil
			} else {
				return nil, err
			}
		}
	}
	timeout := listModelsTimeout
	if req.TimeoutMs > 0 && time.Duration(req.TimeoutMs)*time.Millisecond < timeout {
		timeout = time.Duration(req.TimeoutMs) * time.Millisecond
	}
	return &endpointCall{base: base, key: key, api: req.API, timeout: timeout}, nil
}

// do sends one request to path below the base URL with the key in the API's header.
func (c *endpointCall) do(method, path, query string, body []byte) (*url.URL, []byte, error) {
	target := *c.base
	target.Path = c.base.Path + path
	target.RawPath = ""
	target.RawQuery = query
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	reqHTTP, err := http.NewRequest(method, target.String(), rd)
	if err != nil {
		return &target, nil, err
	}
	reqHTTP.Header.Set("Accept", "application/json")
	if body != nil {
		reqHTTP.Header.Set("Content-Type", "application/json")
	}
	if c.key != "" {
		switch c.api {
		case "anthropic":
			reqHTTP.Header.Set("x-api-key", c.key)
		case "google":
			reqHTTP.Header.Set("x-goog-api-key", c.key)
		default:
			reqHTTP.Header.Set("Authorization", "Bearer "+c.key)
		}
	}
	if c.api == "anthropic" {
		reqHTTP.Header.Set("anthropic-version", "2023-06-01")
	}
	client := &http.Client{
		Timeout: c.timeout,
		// The key must only go to baseUrl: refuse a redirect to another scheme, host or port.
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if r.URL.Scheme != c.base.Scheme || !strings.EqualFold(r.URL.Host, c.base.Host) {
				return errors.New("the endpoint redirected to another host; refused")
			}
			if len(via) >= 5 {
				return errors.New("too many redirects")
			}
			return nil
		},
	}
	resp, err := client.Do(reqHTTP)
	if err != nil {
		return &target, nil, fmt.Errorf("could not reach %s: %s", target.Redacted(), c.describe(err))
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, listModelsMaxBody+1))
	if err != nil {
		return &target, nil, fmt.Errorf("reading the answer failed: %s", c.describe(err))
	}
	if resp.StatusCode != http.StatusOK {
		return &target, nil, fmt.Errorf("%s answered %s%s", target.Redacted(), resp.Status, statusHint(resp.StatusCode, c.scrub(providerMessage(data))))
	}
	if int64(len(data)) > listModelsMaxBody {
		return &target, nil, errors.New("the answer is larger than 1 MB")
	}
	return &target, data, nil
}

// describe is describeHTTPError with this call's timeout.
func (c *endpointCall) describe(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) && ue.Timeout() {
		if c.timeout%time.Second == 0 {
			return fmt.Sprintf("no answer within %d s", int(c.timeout/time.Second))
		}
		return fmt.Sprintf("no answer within %d ms", c.timeout.Milliseconds())
	}
	return describeHTTPError(err)
}

// scrub removes the key from text a provider sent back.
func (c *endpointCall) scrub(s string) string {
	if c.key == "" {
		return s
	}
	return strings.ReplaceAll(s, c.key, "[key]")
}

// providerMessage is the "message" of an error answer ({"error":{"message"}} or {"message"}), cut to 200 characters.
func providerMessage(data []byte) string {
	var e struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
	}
	if json.Unmarshal(data, &e) != nil {
		return ""
	}
	msg := e.Message
	var inner struct {
		Message string `json:"message"`
	}
	if len(e.Error) > 0 && json.Unmarshal(e.Error, &inner) == nil && inner.Message != "" {
		msg = inner.Message
	} else if len(e.Error) > 0 {
		var s string
		if json.Unmarshal(e.Error, &s) == nil && s != "" {
			msg = s
		}
	}
	msg = strings.Join(strings.Fields(msg), " ")
	if r := []rune(msg); len(r) > 200 {
		msg = string(r[:200]) + "…"
	}
	return msg
}

// statusHint says in words what a status usually means, with the provider's own message.
func statusHint(status int, msg string) string {
	hint := ""
	switch status {
	case http.StatusUnauthorized:
		hint = "the key was refused"
	case http.StatusForbidden:
		hint = "the key has no access to this"
	case http.StatusNotFound:
		hint = "not found at this address"
	case http.StatusTooManyRequests:
		hint = "rate limited or out of credit"
	}
	switch {
	case hint != "" && msg != "":
		return ": " + hint + " (" + msg + ")"
	case hint != "":
		return ": " + hint
	case msg != "":
		return ": " + msg
	}
	return ""
}

var testModelName = regexp.MustCompile(`^[\w.:@+/-]{1,200}$`)

func listModelsAPI(req listReq) ([]string, error) {
	c, err := prepareCall(req)
	if err != nil {
		return nil, err
	}
	var ids []string
	switch c.api {
	case "google":
		_, data, err := c.do(http.MethodGet, "/v1beta/models", "pageSize=1000", nil)
		if err != nil {
			return nil, err
		}
		var parsed struct {
			Models []struct {
				Name    string   `json:"name"`
				Methods []string `json:"supportedGenerationMethods"`
			} `json:"models"`
		}
		if json.Unmarshal(data, &parsed) != nil || parsed.Models == nil {
			return nil, errors.New("the answer is not a Gemini model list")
		}
		for _, m := range parsed.Models {
			for _, meth := range m.Methods {
				if meth == "generateContent" {
					ids = append(ids, strings.TrimPrefix(m.Name, "models/"))
					break
				}
			}
		}
	default:
		path, query := "/models", ""
		if c.api == "anthropic" {
			path, query = "/v1/models", "limit=1000"
		}
		_, data, err := c.do(http.MethodGet, path, query, nil)
		if err != nil {
			return nil, err
		}
		var parsed struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.Unmarshal(data, &parsed); err != nil || parsed.Data == nil {
			return nil, errors.New("the answer is not an OpenAI-compatible model list")
		}
		for _, m := range parsed.Data {
			ids = append(ids, m.ID)
		}
	}
	seen := map[string]bool{}
	out := []string{}
	for _, id := range ids {
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	sort.Strings(out)
	return out, nil
}

// testRequest sends one request for at most one output token to the model.
func testRequest(req listReq) error {
	if !testModelName.MatchString(req.Request) || strings.Contains(req.Request, "..") {
		return errors.New("enter a model name (letters, digits and . / : @ + - _ only)")
	}
	c, err := prepareCall(req)
	if err != nil {
		return err
	}
	const prompt = "Reply with OK."
	var path string
	var body any
	switch c.api {
	case "anthropic":
		path = "/v1/messages"
		body = map[string]any{"model": req.Request, "max_tokens": 1, "messages": []any{map[string]any{"role": "user", "content": prompt}}}
	case "google":
		if strings.Contains(req.Request, "/") {
			return errors.New("a Gemini model name has no \"/\"")
		}
		path = "/v1beta/models/" + url.PathEscape(req.Request) + ":generateContent"
		body = map[string]any{"contents": []any{map[string]any{"parts": []any{map[string]any{"text": prompt}}}}, "generationConfig": map[string]any{"maxOutputTokens": 1}}
	default:
		path = "/chat/completions"
		body = map[string]any{"model": req.Request, "max_tokens": 1, "messages": []any{map[string]any{"role": "user", "content": prompt}}}
	}
	data, _ := json.Marshal(body)
	_, _, err = c.do(http.MethodPost, path, "", data)
	return err
}

var awsSection = regexp.MustCompile(`^\s*\[\s*(?:profile\s+)?([^\]\s]+)\s*\]\s*$`)

// cloudCredentials says whether the computer has an AWS or Google Cloud login, and where it was
// found. It looks only at variable names and section names, never at values.
func cloudCredentials(kind, profile string) (bool, string, error) {
	home, _ := os.UserHomeDir()
	switch kind {
	case "aws":
		if profile != "" && !regexp.MustCompile(`^[\w.+@-]{1,64}$`).MatchString(profile) {
			return false, "", errors.New("invalid profile name")
		}
		if profile == "" {
			if os.Getenv("AWS_ACCESS_KEY_ID") != "" {
				return true, "AWS_ACCESS_KEY_ID in the environment", nil
			}
			profile = cmpOr(os.Getenv("AWS_PROFILE"), "default")
		}
		files := []string{
			cmpOr(os.Getenv("AWS_SHARED_CREDENTIALS_FILE"), filepath.Join(home, ".aws", "credentials")),
			cmpOr(os.Getenv("AWS_CONFIG_FILE"), filepath.Join(home, ".aws", "config")),
		}
		for _, f := range files {
			if hasAWSProfile(f, profile) {
				return true, fmt.Sprintf("the profile %s in %s", profile, f), nil
			}
		}
		return false, fmt.Sprintf("no profile %s in %s or %s", profile, files[0], files[1]), nil
	case "gcp":
		if p := os.Getenv("GOOGLE_APPLICATION_CREDENTIALS"); p != "" {
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return true, p, nil
			}
			return false, "GOOGLE_APPLICATION_CREDENTIALS names a file that does not exist", nil
		}
		dir := os.Getenv("CLOUDSDK_CONFIG")
		if dir == "" {
			if appdata := os.Getenv("APPDATA"); runtimeGOOS == "windows" && appdata != "" {
				dir = filepath.Join(appdata, "gcloud")
			} else {
				dir = filepath.Join(home, ".config", "gcloud")
			}
		}
		p := filepath.Join(dir, "application_default_credentials.json")
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return true, p, nil
		}
		return false, "no " + p + "; run gcloud auth application-default login", nil
	}
	return false, "", fmt.Errorf("unknown credentials kind %q", kind)
}

func hasAWSProfile(path, profile string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if m := awsSection.FindStringSubmatch(sc.Text()); m != nil && m[1] == profile {
			return true
		}
	}
	return false
}

func cmpOr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// describeHTTPError keeps the reason of a client error without repeating the request.
func describeHTTPError(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		if ue.Timeout() {
			return "no answer within 10 s"
		}
		err = ue.Err
	}
	return err.Error()
}

// readEnvValue returns the value of one variable from a KEY=value file (the format Docker Agent writes
// and docker-agent's --env-from-file reads). Optional "export " and surrounding quotes are removed.
func readEnvValue(path, name string) (string, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("no saved key %s", name)
	}
	if err != nil {
		return "", fmt.Errorf("the key file could not be read")
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		line = strings.TrimPrefix(line, "export ")
		eq := strings.IndexByte(line, '=')
		if eq <= 0 || strings.TrimSpace(line[:eq]) != name {
			continue
		}
		v := strings.TrimSpace(line[eq+1:])
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		if v == "" {
			break
		}
		if bytes.ContainsAny([]byte(v), "\r\n") {
			return "", errors.New("the saved key is not valid")
		}
		return v, nil
	}
	return "", fmt.Errorf("no saved key %s", name)
}
