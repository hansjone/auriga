package main

import (
	"io"
	"mime"
	"net/http"
)

type entryPageBody struct {
	io.ReadCloser
	size     int64
	complete bool
}

func (b *entryPageBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	b.size += int64(n)
	b.complete = err == io.EOF
	return n, err
}

type entryPageWriter struct {
	http.ResponseWriter
	written int64
	failed  bool
}

func (w *entryPageWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *entryPageWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	w.written += int64(n)
	if err != nil || n != len(p) {
		w.failed = true
	}
	return n, err
}

// Record a delivery only after the proxy has finished transferring a nonempty HTML
// root response. Headers, a successful exchange or a partial body cannot confirm entry.
func proxySharedEntryPage(w http.ResponseWriter, r *http.Request, proxy *traceReverseProxy) bool {
	writer := entryPageWriter{ResponseWriter: w}
	var body *entryPageBody
	var length int64
	modify := proxy.ModifyResponse
	proxy.ModifyResponse = func(resp *http.Response) error {
		if err := modify(resp); err != nil {
			return err
		}
		kind, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
		if resp.StatusCode == http.StatusOK && err == nil && kind == "text/html" &&
			len(resp.Header.Values("Content-Type")) == 1 && resp.Header.Get("Content-Range") == "" &&
			resp.Header.Get("Content-Disposition") == "" {
			body = &entryPageBody{ReadCloser: resp.Body}
			length = resp.ContentLength
			resp.Body = body
		}
		return nil
	}
	proxy.ServeHTTP(&writer, r)
	return body != nil && body.complete && body.size > 0 && (length < 0 || length == body.size) &&
		!writer.failed && writer.written == body.size && http.NewResponseController(w).Flush() == nil
}
