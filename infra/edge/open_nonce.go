package main

import (
	"regexp"
)

// randomID(12) is 16 unpadded base64url characters, independent of credentials.
var openFlowPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)

func validOpenFlow(flow string) bool { return openFlowPattern.MatchString(flow) }
