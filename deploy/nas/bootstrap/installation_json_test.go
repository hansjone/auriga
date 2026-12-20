package main

import "testing"

func TestNASUniqueJSON(t *testing.T) {
	for _, valid := range []string{`{"a":{"a":1},"b":[{"a":2},{"a":3}]}`, `[]`} {
		if err := nasUniqueJSON([]byte(valid)); err != nil {
			t.Fatal(err)
		}
	}
	for _, invalid := range []string{`{"a":1,"a":2}`, `[{"a":1,"\u0061":2}]`, `{}[]`, `{"a":1`, `[]?`} {
		if err := nasUniqueJSON([]byte(invalid)); err == nil {
			t.Fatalf("accepted %s", invalid)
		}
	}
}
